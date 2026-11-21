// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import {
  MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, generateTempPassword, hashPassword,
} from "../../auth/passwords.ts";
import { revokeUserSessions } from "../../auth/sessions.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { userAccessSummary } from "../../repo/rbac.ts";
import { ConflictError, NotFoundError } from "../../shared/errors.ts";
import { GLOBAL_ROLE } from "../../shared/enums.ts";
import { authPlugin, requireAdmin } from "../auth.ts";
import { literalUnion, numericParams, pageClause, parsePagination } from "../pagination.ts";

// Platform user management (admin only). Users are onboarded with a
// temporary password and must change it at first login.

const USER_COLS = `u.id, u.email, u.display_name, u.role, u.must_change_password, u.password_changed_at_UTC,
                   u.last_login_at_UTC, u.archived_at_UTC, u.created_at_UTC, u.updated_at_UTC`;

type Q = Pick<PoolConnection, "query">;

async function loadUser(conn: Q, id: number): Promise<RowDataPacket | undefined> {
  const [rows] = await conn.query<RowDataPacket[]>(`SELECT ${USER_COLS} FROM app_user u WHERE u.id = ?`, [id]);
  return rows[0];
}

async function mustLoadUser(conn: Q, id: number): Promise<RowDataPacket> {
  const u = await loadUser(conn, id);
  if (!u) throw new NotFoundError(`user #${id} not found`);
  return u;
}

// The last active admin can't be demoted or archived. Locks the admin rows so
// two concurrent demotions can't both pass.
async function assertNotLastAdmin(conn: Q, userId: number): Promise<void> {
  const [rows] = await conn.query<RowDataPacket[]>(
    "SELECT id FROM app_user WHERE role = 'admin' AND archived_at_UTC IS NULL FOR UPDATE",
  );
  if (rows.length <= 1 && rows.some((r) => Number(r.id) === userId)) {
    throw new ConflictError("the last active admin cannot be demoted or archived");
  }
}

const normEmail = (e: string) => e.trim().toLowerCase();

const userParams = numericParams("userId");
const passwordField = t.String({ minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH });

export const adminUserRoutes = new Elysia({ name: "admin-users" })
  .use(authPlugin())
  .get("/admin/users", async ({ query, actor }) => {
    requireAdmin(actor);
    const where: string[] = [];
    const args: unknown[] = [];
    if (query.includeArchived !== "true") where.push("u.archived_at_UTC IS NULL");
    if (query.q) {
      where.push("(u.email LIKE ? OR u.display_name LIKE ?)");
      const like = `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      args.push(like, like);
    }
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT ${USER_COLS} FROM app_user u${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
        ORDER BY u.email ASC, u.id DESC${pageClause(parsePagination(query))}`,
      args,
    );
    return rows;
  }, {
    query: t.Object({
      q: t.Optional(t.String({ maxLength: 255 })),
      includeArchived: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["admin"], summary: "List users (admin)" },
  })
  .post("/admin/users", async ({ body, actor, requestId }) => {
    requireAdmin(actor);
    const tempPassword = body.tempPassword ?? generateTempPassword();
    const hash = await hashPassword(tempPassword);
    const user = await withAudit({
      actor, entityType: "app_user", action: "create", table: "app_user", requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO app_user (email, display_name, password_hash, role, must_change_password, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, 1, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [normEmail(body.email), body.displayName.trim(), hash, body.role],
        );
        return mustLoadUser(conn, res.insertId);
      },
    });
    // The temporary password is returned once and never stored in clear.
    return { user, tempPassword };
  }, {
    body: t.Object({
      email: t.String({ format: "email", maxLength: 255 }),
      displayName: t.String({ minLength: 1, maxLength: 255 }),
      role: literalUnion(GLOBAL_ROLE),
      tempPassword: t.Optional(passwordField),
    }),
    detail: { tags: ["admin"], summary: "Create a user with a temporary password (admin)" },
  })
  .get("/admin/users/:userId", async ({ params, actor }) => {
    requireAdmin(actor);
    return mustLoadUser(rawPool, params.userId);
  }, { params: userParams, detail: { tags: ["admin"], summary: "Get a user (admin)" } })
  .patch("/admin/users/:userId", async ({ params, body, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    return withAudit({
      actor, entityType: "app_user", entityId: id, action: "update", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        if (body.role !== undefined && body.role !== cur.role && cur.role === "admin") {
          if (actor.kind === "user" && actor.userId === id) throw new ConflictError("you cannot remove your own admin role");
          if (cur.archived_at_UTC == null) await assertNotLastAdmin(conn, id);
        }
        const set: string[] = [];
        const args: unknown[] = [];
        if (body.email !== undefined) { set.push("email = ?"); args.push(normEmail(body.email)); }
        if (body.displayName !== undefined) { set.push("display_name = ?"); args.push(body.displayName.trim()); }
        if (body.role !== undefined) { set.push("role = ?"); args.push(body.role); }
        if (set.length) {
          await conn.query(`UPDATE app_user SET ${set.join(", ")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...args, id]);
        }
        return mustLoadUser(conn, id);
      },
    });
  }, {
    params: userParams,
    body: t.Object({
      email: t.Optional(t.String({ format: "email", maxLength: 255 })),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
      role: t.Optional(literalUnion(GLOBAL_ROLE)),
    }),
    detail: { tags: ["admin"], summary: "Update a user's email, name or platform role (admin)" },
  })
  .post("/admin/users/:userId/reset-password", async ({ params, body, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    const tempPassword = body?.tempPassword ?? generateTempPassword();
    const hash = await hashPassword(tempPassword);
    await withAudit({
      actor, entityType: "app_user", entityId: id, action: "password_reset", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        if (cur.archived_at_UTC != null) throw new ConflictError(`user #${id} is archived`);
        await conn.query(
          `UPDATE app_user SET password_hash = ?, must_change_password = 1, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
          [hash, id],
        );
        await revokeUserSessions(conn, id);
      },
    });
    return { tempPassword };
  }, {
    params: userParams,
    body: t.Optional(t.Object({ tempPassword: t.Optional(passwordField) })),
    detail: { tags: ["admin"], summary: "Reset a user's password to a new temporary one (admin)" },
  })
  .post("/admin/users/:userId/archive", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    return withAudit({
      actor, entityType: "app_user", entityId: id, action: "archive", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        if (cur.archived_at_UTC != null) throw new ConflictError(`user #${id} is already archived`);
        if (actor.kind === "user" && actor.userId === id) throw new ConflictError("you cannot archive yourself");
        if (cur.role === "admin") await assertNotLastAdmin(conn, id);
        await conn.query(
          "UPDATE app_user SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id],
        );
        await revokeUserSessions(conn, id);
        return mustLoadUser(conn, id);
      },
    });
  }, { params: userParams, detail: { tags: ["admin"], summary: "Deactivate (archive) a user and end their sessions (admin)" } })
  .post("/admin/users/:userId/restore", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    return withAudit({
      actor, entityType: "app_user", entityId: id, action: "restore", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        if (cur.archived_at_UTC == null) throw new ConflictError(`user #${id} is not archived`);
        // Another active user with the same email trips uk_app_user_email_active -> 409.
        await conn.query("UPDATE app_user SET archived_at_UTC = NULL, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        return mustLoadUser(conn, id);
      },
    });
  }, { params: userParams, detail: { tags: ["admin"], summary: "Restore an archived user (admin)" } })
  .get("/admin/users/:userId/access", async ({ params, actor }) => {
    requireAdmin(actor);
    await mustLoadUser(rawPool, params.userId);
    return userAccessSummary(params.userId);
  }, { params: userParams, detail: { tags: ["admin"], summary: "Every grant that applies to a user, with its source (admin)" } });
