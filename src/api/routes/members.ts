// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { ConflictError, NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { authPlugin, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { literalUnion, numericParams, pageClause, parsePagination, projectIdParams } from "../pagination.ts";

// Project membership (authorization). Admins bypass membership; everyone
// else sees only the projects they are an active member of.

const PROJECT_MEMBER_ROLE = ["editor", "viewer"] as const;

const MEMBER_SELECT = `SELECT m.id, m.project_id, m.user_id, u.email, u.display_name, m.role,
                              m.created_at_UTC, m.updated_at_UTC, m.archived_at_UTC
                         FROM project_member m JOIN app_user u ON u.id = m.user_id`;

type Q = { query: typeof rawPool.query };

async function loadMember(conn: Q, id: number, projectId: number): Promise<RowDataPacket | undefined> {
  const [rows] = await conn.query<RowDataPacket[]>(`${MEMBER_SELECT} WHERE m.id = ? AND m.project_id = ?`, [id, projectId]);
  return rows[0];
}

const memberParams = numericParams("projectId", "id");

export const memberRoutes = new Elysia({ name: "members" })
  .use(authPlugin())
  .get("/projects/:projectId/members", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const includeArchived = query.archived === "true";
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `${MEMBER_SELECT} WHERE m.project_id = ?${includeArchived ? "" : " AND m.archived_at_UTC IS NULL"}
       ORDER BY m.created_at_UTC DESC, m.id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, {
    params: projectIdParams,
    query: t.Object({ archived: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["members"], summary: "List project members" },
  })
  .post("/projects/:projectId/members", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const [users] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM app_user WHERE email = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [body.email],
    );
    const userId = users[0]?.id as number | undefined;
    if (userId == null) throw new NotFoundError("no user with that email");
    return withAudit({
      actor, entityType: "project_member", action: "create", table: "project_member", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        const [existing] = await conn.query<RowDataPacket[]>(
          "SELECT id FROM project_member WHERE project_id = ? AND user_id = ? AND archived_at_UTC IS NULL FOR UPDATE",
          [projectId, userId],
        );
        if (existing[0]) throw new ConflictError("user is already a member of this project");
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO project_member (project_id, user_id, role, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, userId, body.role],
        );
        return (await loadMember(conn, res.insertId, projectId)) as RowDataPacket;
      },
    });
  }, {
    params: projectIdParams,
    body: t.Object({ email: t.String({ minLength: 3, maxLength: 255 }), role: literalUnion(PROJECT_MEMBER_ROLE) }),
    detail: { tags: ["members"], summary: "Add a project member by email" },
  })
  .patch("/projects/:projectId/members/:id", async ({ params, body, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectWrite(actor, projectId);
    return withAudit({
      actor, entityType: "project_member", entityId: id, action: "update", table: "project_member", projectId, requestId,
      run: async (conn) => {
        const cur = await loadMember(conn, id, projectId);
        if (!cur) throw new NotFoundError(`project_member #${id} not found`);
        await assertProjectWritable(conn, projectId);
        await conn.query(
          "UPDATE project_member SET role = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND project_id = ?",
          [body.role, id, projectId],
        );
        return (await loadMember(conn, id, projectId)) as RowDataPacket;
      },
    });
  }, {
    params: memberParams,
    body: t.Object({ role: literalUnion(PROJECT_MEMBER_ROLE) }),
    detail: { tags: ["members"], summary: "Change a member's project role" },
  })
  .post("/projects/:projectId/members/:id/archive", async ({ params, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectWrite(actor, projectId);
    return withAudit({
      actor, entityType: "project_member", entityId: id, action: "archive", table: "project_member", projectId, requestId,
      run: async (conn) => {
        const cur = await loadMember(conn, id, projectId);
        if (!cur) throw new NotFoundError(`project_member #${id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError(`project_member #${id} is already archived`);
        await assertProjectWritable(conn, projectId);
        await conn.query(
          `UPDATE project_member SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6)
            WHERE id = ? AND project_id = ? AND archived_at_UTC IS NULL`,
          [id, projectId],
        );
        return (await loadMember(conn, id, projectId)) as RowDataPacket;
      },
    });
  }, { params: memberParams, detail: { tags: ["members"], summary: "Remove (archive) a project member" } })
  .post("/projects/:projectId/members/:id/restore", async ({ params, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectWrite(actor, projectId);
    return withAudit({
      actor, entityType: "project_member", entityId: id, action: "restore", table: "project_member", projectId, requestId,
      run: async (conn) => {
        const cur = await loadMember(conn, id, projectId);
        if (!cur) throw new NotFoundError(`project_member #${id} not found`);
        if (cur.archived_at_UTC == null) throw new ConflictError(`project_member #${id} is not archived`);
        await assertProjectWritable(conn, projectId);
        // Restoring while another active membership exists for the same user
        // trips the active-unique key → 409 via withAudit.
        await conn.query(
          `UPDATE project_member SET archived_at_UTC = NULL, updated_at_UTC = UTC_TIMESTAMP(6)
            WHERE id = ? AND project_id = ? AND archived_at_UTC IS NOT NULL`,
          [id, projectId],
        );
        return (await loadMember(conn, id, projectId)) as RowDataPacket;
      },
    });
  }, { params: memberParams, detail: { tags: ["members"], summary: "Restore a project member" } });
