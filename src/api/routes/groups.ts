// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { authPlugin, requireAdmin } from "../auth.ts";
import { numericParams, pageClause, parsePagination } from "../pagination.ts";

// User groups (admin only). A role granted to a group applies to each of its
// active members.

type Q = Pick<PoolConnection, "query">;

const GROUP_SELECT = `SELECT g.id, g.name, g.description, g.created_at_UTC, g.updated_at_UTC, g.archived_at_UTC,
                             (SELECT COUNT(*) FROM user_group_member m
                               WHERE m.group_id = g.id AND m.archived_at_UTC IS NULL) AS member_count
                        FROM user_group g`;

const MEMBER_SELECT = `SELECT m.id, m.group_id, m.user_id, u.email, u.display_name,
                              m.created_at_UTC, m.updated_at_UTC, m.archived_at_UTC
                         FROM user_group_member m JOIN app_user u ON u.id = m.user_id`;

async function loadGroup(conn: Q, id: number): Promise<RowDataPacket> {
  const [rows] = await conn.query<RowDataPacket[]>(`${GROUP_SELECT} WHERE g.id = ?`, [id]);
  if (!rows[0]) throw new NotFoundError(`group #${id} not found`);
  return { ...rows[0], member_count: Number(rows[0].member_count) } as RowDataPacket;
}

async function loadMember(conn: Q, id: number, groupId: number): Promise<RowDataPacket> {
  const [rows] = await conn.query<RowDataPacket[]>(`${MEMBER_SELECT} WHERE m.id = ? AND m.group_id = ?`, [id, groupId]);
  if (!rows[0]) throw new NotFoundError(`group member #${id} not found`);
  return rows[0];
}

const groupParams = numericParams("groupId");
const memberParams = numericParams("groupId", "memberId");

export const groupRoutes = new Elysia({ name: "groups" })
  .use(authPlugin())
  .get("/admin/groups", async ({ query, actor }) => {
    requireAdmin(actor);
    const where: string[] = [];
    const args: unknown[] = [];
    if (query.includeArchived !== "true") where.push("g.archived_at_UTC IS NULL");
    if (query.q) { where.push("g.name LIKE ?"); args.push(`%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`); }
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `${GROUP_SELECT}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
        ORDER BY g.name ASC, g.id DESC${pageClause(parsePagination(query))}`,
      args,
    );
    return rows.map((r) => ({ ...r, member_count: Number(r.member_count) }));
  }, {
    query: t.Object({
      q: t.Optional(t.String({ maxLength: 255 })),
      includeArchived: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["groups"], summary: "List groups (admin)" },
  })
  .post("/admin/groups", async ({ body, actor, requestId }) => {
    requireAdmin(actor);
    return withAudit({
      actor, entityType: "user_group", action: "create", table: "user_group", requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO user_group (name, description, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [body.name.trim(), body.description ?? null],
        );
        return loadGroup(conn, res.insertId);
      },
    });
  }, {
    body: t.Object({
      name: t.String({ minLength: 1, maxLength: 255 }),
      description: t.Optional(t.Union([t.String(), t.Null()])),
    }),
    detail: { tags: ["groups"], summary: "Create a group (admin)" },
  })
  .get("/admin/groups/:groupId", async ({ params, actor }) => {
    requireAdmin(actor);
    return loadGroup(rawPool, params.groupId);
  }, { params: groupParams, detail: { tags: ["groups"], summary: "Get a group (admin)" } })
  .patch("/admin/groups/:groupId", async ({ params, body, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.groupId;
    return withAudit({
      actor, entityType: "user_group", entityId: id, action: "update", table: "user_group", requestId,
      run: async (conn) => {
        await loadGroup(conn, id);
        const set: string[] = [];
        const args: unknown[] = [];
        if (body.name !== undefined) { set.push("name = ?"); args.push(body.name.trim()); }
        if (body.description !== undefined) { set.push("description = ?"); args.push(body.description); }
        if (set.length) {
          await conn.query(`UPDATE user_group SET ${set.join(", ")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...args, id]);
        }
        return loadGroup(conn, id);
      },
    });
  }, {
    params: groupParams,
    body: t.Object({
      name: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
      description: t.Optional(t.Union([t.String(), t.Null()])),
    }),
    detail: { tags: ["groups"], summary: "Update a group (admin)" },
  })
  .post("/admin/groups/:groupId/archive", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.groupId;
    return withAudit({
      actor, entityType: "user_group", entityId: id, action: "archive", table: "user_group", requestId,
      run: async (conn) => {
        const cur = await loadGroup(conn, id);
        if (cur.archived_at_UTC != null) throw new ConflictError(`group #${id} is already archived`);
        // Grants of an archived group stop applying (see src/repo/rbac.ts).
        await conn.query("UPDATE user_group SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        return loadGroup(conn, id);
      },
    });
  }, { params: groupParams, detail: { tags: ["groups"], summary: "Archive a group (admin)" } })
  .post("/admin/groups/:groupId/restore", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.groupId;
    return withAudit({
      actor, entityType: "user_group", entityId: id, action: "restore", table: "user_group", requestId,
      run: async (conn) => {
        const cur = await loadGroup(conn, id);
        if (cur.archived_at_UTC == null) throw new ConflictError(`group #${id} is not archived`);
        await conn.query("UPDATE user_group SET archived_at_UTC = NULL, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        return loadGroup(conn, id);
      },
    });
  }, { params: groupParams, detail: { tags: ["groups"], summary: "Restore a group (admin)" } })
  .get("/admin/groups/:groupId/members", async ({ params, query, actor }) => {
    requireAdmin(actor);
    await loadGroup(rawPool, params.groupId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `${MEMBER_SELECT} WHERE m.group_id = ?${query.includeArchived === "true" ? "" : " AND m.archived_at_UTC IS NULL"}
        ORDER BY u.email ASC, m.id DESC${pageClause(parsePagination(query))}`,
      [params.groupId],
    );
    return rows;
  }, {
    params: groupParams,
    query: t.Object({ includeArchived: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["groups"], summary: "List a group's members (admin)" },
  })
  .post("/admin/groups/:groupId/members", async ({ params, body, actor, requestId }) => {
    requireAdmin(actor);
    const groupId = params.groupId;
    return withAudit({
      actor, entityType: "user_group_member", action: "create", table: "user_group_member", requestId,
      run: async (conn) => {
        const g = await loadGroup(conn, groupId);
        if (g.archived_at_UTC != null) throw new ConflictError("group is archived");
        const [u] = await conn.query<RowDataPacket[]>(
          "SELECT id FROM app_user WHERE id = ? AND archived_at_UTC IS NULL", [body.userId],
        );
        if (!u[0]) throw new ValidationError("userId must reference an active user", { field: "userId" });
        const [existing] = await conn.query<RowDataPacket[]>(
          "SELECT id FROM user_group_member WHERE group_id = ? AND user_id = ? AND archived_at_UTC IS NULL FOR UPDATE",
          [groupId, body.userId],
        );
        if (existing[0]) throw new ConflictError("user is already a member of this group");
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO user_group_member (group_id, user_id, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [groupId, body.userId],
        );
        return loadMember(conn, res.insertId, groupId);
      },
    });
  }, {
    params: groupParams,
    body: t.Object({ userId: t.Integer({ minimum: 1 }) }),
    detail: { tags: ["groups"], summary: "Add a user to a group (admin)" },
  })
  .post("/admin/groups/:groupId/members/:memberId/archive", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const { groupId, memberId } = params;
    return withAudit({
      actor, entityType: "user_group_member", entityId: memberId, action: "archive", table: "user_group_member", requestId,
      run: async (conn) => {
        const cur = await loadMember(conn, memberId, groupId);
        if (cur.archived_at_UTC != null) throw new ConflictError(`group member #${memberId} is already archived`);
        await conn.query(
          "UPDATE user_group_member SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?",
          [memberId],
        );
        return loadMember(conn, memberId, groupId);
      },
    });
  }, { params: memberParams, detail: { tags: ["groups"], summary: "Remove (archive) a user from a group (admin)" } });
