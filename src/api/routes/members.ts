// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { authPlugin, isClientAdminOfProject, requireProjectManage, requireProjectRead } from "../auth.ts";
import { literalUnion, numericParams, pageClause, parsePagination, projectIdParams } from "../pagination.ts";
import { insertGrant, setGrantArchived, updateGrantRole } from "./roles.ts";

// Project members: the direct user grants at project scope (role_assignment).
// The URL and row shape are kept from the older project_member table. Group
// and client grants are managed under /projects/:id/roles. Managing members
// needs the integration manager role or higher.

const PROJECT_MEMBER_ROLE = ["editor", "viewer"] as const;

const MEMBER_SELECT = `SELECT m.id, m.project_id, m.user_id, u.email, u.display_name, m.role,
                              m.created_at_UTC, m.updated_at_UTC, m.archived_at_UTC
                         FROM role_assignment m JOIN app_user u ON u.id = m.user_id`;
const MEMBER_WHERE = "m.principal_type = 'user' AND m.scope_type = 'project'";

type Q = Pick<Queryable, "query">;

async function loadMember(conn: Q, id: number, projectId: number): Promise<Row | undefined> {
  const rows = await conn.query(
    `${MEMBER_SELECT} WHERE ${MEMBER_WHERE} AND m.id = ? AND m.project_id = ?`, [id, projectId],
  );
  return rows[0];
}

// Full role_assignment row, as the shared grant helpers expect.
async function loadGrant(conn: Q, id: number, projectId: number): Promise<Row> {
  const rows = await conn.query(
    `SELECT * FROM role_assignment m WHERE ${MEMBER_WHERE} AND m.id = ? AND m.project_id = ? FOR UPDATE`, [id, projectId],
  );
  if (!rows[0]) throw new NotFoundError(`project member #${id} not found`);
  return rows[0];
}

// Archiving / restoring the integration manager needs admin or client_admin.
async function assertMayTouchIm(actor: Actor, projectId: number, row: Row): Promise<void> {
  if (row.role === "integration_manager" && !(await isClientAdminOfProject(actor, projectId))) {
    throw new ForbiddenError("only a platform admin or client_admin may change the integration manager");
  }
}

const memberParams = numericParams("projectId", "id");

export const memberRoutes = new Elysia({ name: "members" })
  .use(authPlugin())
  .get("/projects/:projectId/members", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const includeArchived = query.archived === "true";
    const rows = await db.query(
      `${MEMBER_SELECT} WHERE ${MEMBER_WHERE} AND m.project_id = ?${includeArchived ? "" : " AND m.archived_at_UTC IS NULL"}
       ORDER BY m.created_at_UTC DESC, m.id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, {
    params: projectIdParams,
    query: t.Object({ archived: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["members"], summary: "List project members (direct user grants)" },
  })
  .post("/projects/:projectId/members", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectManage(actor, projectId);
    const users = await db.query(
      "SELECT id FROM app_user WHERE lower(email) = lower(?) AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [body.email],
    );
    const userId = users[0]?.id as number | undefined;
    if (userId == null) throw new NotFoundError("no user with that email");
    const created = await withAudit({
      actor, entityType: "role_assignment", action: "create", table: "role_assignment", projectId, requestId,
      run: async (conn) => ({
        id: await insertGrant(conn, actor, { principalType: "user", userId, scopeType: "project", projectId, role: body.role }),
      }),
    });
    return (await loadMember(db, created.id, projectId))!;
  }, {
    params: projectIdParams,
    body: t.Object({ email: t.String({ minLength: 3, maxLength: 255 }), role: literalUnion(PROJECT_MEMBER_ROLE) }),
    detail: { tags: ["members"], summary: "Add a project member by email (integration manager or higher)" },
  })
  .patch("/projects/:projectId/members/:id", async ({ params, body, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectManage(actor, projectId);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "update", table: "role_assignment", projectId, requestId,
      run: async (conn) => {
        const row = await loadGrant(conn, id, projectId);
        if (row.role === "integration_manager") {
          throw new ConflictError("the integration manager is changed via PUT /projects/:projectId/integration-manager");
        }
        await updateGrantRole(conn, row, body.role);
      },
    });
    return (await loadMember(db, id, projectId))!;
  }, {
    params: memberParams,
    body: t.Object({ role: literalUnion(PROJECT_MEMBER_ROLE) }),
    detail: { tags: ["members"], summary: "Change a member's project role" },
  })
  .post("/projects/:projectId/members/:id/archive", async ({ params, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectManage(actor, projectId);
    await assertMayTouchIm(actor, projectId, await loadGrant(db, id, projectId));
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "archive", table: "role_assignment", projectId, requestId,
      run: async (conn) => {
        // Re-checked against the row locked inside the transaction.
        const row = await loadGrant(conn, id, projectId);
        await assertMayTouchIm(actor, projectId, row);
        await setGrantArchived(conn, row, true);
      },
    });
    return (await loadMember(db, id, projectId))!;
  }, { params: memberParams, detail: { tags: ["members"], summary: "Remove (archive) a project member" } })
  .post("/projects/:projectId/members/:id/restore", async ({ params, actor, requestId }) => {
    const { projectId, id } = params;
    await requireProjectManage(actor, projectId);
    await assertMayTouchIm(actor, projectId, await loadGrant(db, id, projectId));
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "restore", table: "role_assignment", projectId, requestId,
      run: async (conn) => {
        // Re-checked against the row locked inside the transaction.
        const row = await loadGrant(conn, id, projectId);
        await assertMayTouchIm(actor, projectId, row);
        await setGrantArchived(conn, row, false);
      },
    });
    return (await loadMember(db, id, projectId))!;
  }, { params: memberParams, detail: { tags: ["members"], summary: "Restore a project member" } });
