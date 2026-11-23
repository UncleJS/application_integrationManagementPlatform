// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, generateTempPassword, hashPassword } from "../../auth/passwords.ts";
import { revokeUserSessions } from "../../auth/sessions.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { userAccessSummary } from "../../repo/rbac.ts";
import {
  CONTACT_COLS, USER_COLS, createUser, loadUser, normEmail, setChannels, withChannels, type ChannelInput,
} from "../../repo/users.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { CHANNEL_TYPE, GLOBAL_ROLE } from "../../shared/enums.ts";
import { authPlugin, requireAdmin } from "../auth.ts";
import { pickCols, safeCol } from "../crud.ts";
import { literalUnion, numericParams, pageClause, parsePagination } from "../pagination.ts";

// User management (admin only). One list of every user. Users differ only in
// access: the global role ("none" = project access only, through grants) and
// whether they may sign in (loginEnabled, off by default). Every user has a
// password: an entered one, or a generated random 50-character one that is
// returned once. Users must change it at first sign-in.

type Q = Pick<Queryable, "query">;

async function mustLoadUser(conn: Q, id: number): Promise<Row> {
  const u = await loadUser(conn, id);
  if (!u) throw new NotFoundError(`user #${id} not found`);
  return u;
}

// At least one active admin who can sign in must remain after `userId` is
// demoted, archived or has login turned off. Locks every active admin row, so
// concurrent demotions / login changes serialize and can't all pass.
async function assertAdminRemains(conn: Q, userId: number, what: string): Promise<void> {
  const rows = await conn.query(
    "SELECT id, login_enabled FROM app_user WHERE role = 'admin' AND archived_at_UTC IS NULL ORDER BY id FOR UPDATE",
  );
  if (!rows.some((r) => Number(r.id) !== userId && r.login_enabled)) {
    throw new ConflictError(`the last admin who can sign in cannot be ${what}`);
  }
}

const userParams = numericParams("userId");
const passwordField = t.String({ minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH });

export const channelsField = t.Array(t.Object({
  type: literalUnion(CHANNEL_TYPE),
  handle: t.String({ minLength: 1, maxLength: 255 }),
  primary: t.Optional(t.Boolean()),
}), { maxItems: 20 });

// Contact fields shared by the admin and the project People routes.
export const contactFields = {
  phone: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
  org: t.Optional(t.Union([t.String({ maxLength: 255 }), t.Null()])),
  department: t.Optional(t.Union([t.String({ maxLength: 255 }), t.Null()])),
  notes: t.Optional(t.Union([t.String(), t.Null()])),
  channels: t.Optional(channelsField),
};

export const adminUserRoutes = new Elysia({ name: "admin-users" })
  .use(authPlugin())
  .get("/admin/users", async ({ query, actor }) => {
    requireAdmin(actor);
    const where: string[] = [];
    const args: unknown[] = [];
    if (query.includeArchived !== "true") where.push("u.archived_at_UTC IS NULL");
    if (query.q) {
      where.push("(u.email ILIKE ? OR u.display_name ILIKE ? OR COALESCE(u.org, '') ILIKE ?)");
      const like = `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      args.push(like, like, like);
    }
    if (query.role) { where.push("u.role = ?"); args.push(query.role); }
    if (query.login === "on") where.push("u.login_enabled");
    if (query.login === "off") where.push("NOT u.login_enabled");
    const rows = await db.query(
      `SELECT ${USER_COLS},
              (SELECT COUNT(*)::int FROM project_member m WHERE m.user_id = u.id AND m.archived_at_UTC IS NULL) AS project_count
         FROM app_user u${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
        ORDER BY u.display_name ASC, u.id DESC${pageClause(parsePagination(query))}`,
      args,
    );
    return withChannels(db, rows);
  }, {
    query: t.Object({
      q: t.Optional(t.String({ maxLength: 255 })),
      role: t.Optional(literalUnion(GLOBAL_ROLE)),
      login: t.Optional(t.Union([t.Literal("on"), t.Literal("off")])),
      includeArchived: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["admin"], summary: "List users (admin); filter by text, role and login" },
  })
  .post("/admin/users", async ({ body, actor, requestId, set }) => {
    requireAdmin(actor);
    let password = "";
    const user = await withAudit({
      actor, entityType: "app_user", action: "create", table: "app_user", requestId,
      run: async (conn) => {
        const res = await createUser(conn, {
          email: body.email, displayName: body.displayName, role: body.role ?? "none",
          loginEnabled: body.loginEnabled ?? false, password: body.password,
          phone: body.phone, org: body.org, department: body.department, notes: body.notes,
          channels: body.channels as ChannelInput[] | undefined,
        }, { actor, requestId });
        password = res.password;
        return mustLoadUser(conn, res.id);
      },
    });
    set.status = 200;
    // A generated password is returned once and never stored in clear.
    return { user, tempPassword: body.password ? null : password };
  }, {
    body: t.Object({
      email: t.String({ format: "email", maxLength: 255 }),
      displayName: t.String({ minLength: 1, maxLength: 255 }),
      role: t.Optional(literalUnion(GLOBAL_ROLE)),
      loginEnabled: t.Optional(t.Boolean()),
      password: t.Optional(passwordField),
      ...contactFields,
    }),
    detail: { tags: ["admin"], summary: "Create a user (admin); without a password a 50-character one is generated" },
  })
  .get("/admin/users/:userId", async ({ params, actor }) => {
    requireAdmin(actor);
    return mustLoadUser(db, params.userId);
  }, { params: userParams, detail: { tags: ["admin"], summary: "Get a user (admin)" } })
  .patch("/admin/users/:userId", async ({ params, body, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    return withAudit({
      actor, entityType: "app_user", entityId: id, action: "update", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        const self = actor.kind === "user" && actor.userId === id;
        if (body.role !== undefined && body.role !== cur.role && cur.role === "admin") {
          if (self) throw new ConflictError("you cannot remove your own admin role");
          if (cur.archived_at_UTC == null) await assertAdminRemains(conn, id, "demoted");
        }
        if (body.loginEnabled === false && self) throw new ConflictError("you cannot turn off your own login");
        if (body.loginEnabled === false && cur.role === "admin" && cur.archived_at_UTC == null) {
          await assertAdminRemains(conn, id, "have login turned off");
        }
        const cols: Record<string, unknown> = pickCols(body as Record<string, unknown>, CONTACT_COLS);
        if (typeof cols.email === "string") cols.email = normEmail(cols.email);
        if (typeof cols.display_name === "string") {
          cols.display_name = cols.display_name.trim();
          if (cols.display_name === "") throw new ValidationError("displayName is required", { field: "displayName" });
        }
        if (body.role !== undefined) cols.role = body.role;
        if (body.loginEnabled !== undefined) cols.login_enabled = body.loginEnabled;
        const keys = Object.keys(cols);
        if (keys.length) {
          await conn.exec(
            `UPDATE app_user SET ${keys.map((k) => `${safeCol(k)} = ?`).join(", ")}, updated_at_UTC = now() WHERE id = ?`,
            [...keys.map((k) => cols[k]), id],
          );
        }
        if (body.channels !== undefined) await setChannels(conn, id, body.channels as ChannelInput[], { actor, requestId });
        // Turning login off ends every active session at once.
        if (body.loginEnabled === false && cur.login_enabled) await revokeUserSessions(conn, id);
        return mustLoadUser(conn, id);
      },
    });
  }, {
    params: userParams,
    body: t.Object({
      email: t.Optional(t.String({ format: "email", maxLength: 255 })),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
      role: t.Optional(literalUnion(GLOBAL_ROLE)),
      loginEnabled: t.Optional(t.Boolean()),
      ...contactFields,
    }),
    detail: { tags: ["admin"], summary: "Update a user's contact fields, channels, role or login (admin)" },
  })
  .post("/admin/users/:userId/reset-password", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.userId;
    const tempPassword = generateTempPassword();
    const hash = await hashPassword(tempPassword);
    await withAudit({
      actor, entityType: "app_user", entityId: id, action: "password_reset", table: "app_user", requestId,
      run: async (conn) => {
        const cur = await mustLoadUser(conn, id);
        if (cur.archived_at_UTC != null) throw new ConflictError(`user #${id} is archived`);
        await conn.exec(
          `UPDATE app_user SET password_hash = ?, must_change_password = true, updated_at_UTC = now() WHERE id = ?`,
          [hash, id],
        );
        await revokeUserSessions(conn, id);
      },
    });
    return { tempPassword };
  }, {
    params: userParams,
    detail: { tags: ["admin"], summary: "Reset a user's password to a new generated 50-character one (admin)" },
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
        if (cur.role === "admin") await assertAdminRemains(conn, id, "archived");
        await conn.exec(
          "UPDATE app_user SET archived_at_UTC = now(), updated_at_UTC = now() WHERE id = ?", [id],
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
        await conn.exec("UPDATE app_user SET archived_at_UTC = NULL, updated_at_UTC = now() WHERE id = ?", [id]);
        return mustLoadUser(conn, id);
      },
    });
  }, { params: userParams, detail: { tags: ["admin"], summary: "Restore an archived user (admin)" } })
  .get("/admin/users/:userId/access", async ({ params, actor }) => {
    requireAdmin(actor);
    await mustLoadUser(db, params.userId);
    return userAccessSummary(params.userId);
  }, { params: userParams, detail: { tags: ["admin"], summary: "Every grant that applies to a user, with its source (admin)" } })
  .get("/admin/users/:userId/projects", async ({ params, actor }) => {
    requireAdmin(actor);
    await mustLoadUser(db, params.userId);
    return db.query(
      `SELECT m.id AS membership_id, p.id AS project_id, p.stable_id, p.name, p.archived_at_UTC AS project_archived_at_UTC,
              c.id AS client_id, c.name AS client_name, m.created_at_UTC
         FROM project_member m JOIN project p ON p.id = m.project_id LEFT JOIN client c ON c.id = p.client_id
        WHERE m.user_id = ? AND m.archived_at_UTC IS NULL
        ORDER BY c.name NULLS LAST, p.name, p.id`,
      [params.userId],
    );
  }, { params: userParams, detail: { tags: ["admin"], summary: "Projects whose People list includes the user (admin)" } });
