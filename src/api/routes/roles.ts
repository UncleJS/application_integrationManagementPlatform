// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { addMember } from "../../repo/users.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { effectiveProjectRoleSql, managesAnything } from "../../repo/rbac.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { CLIENT_ROLE, PRINCIPAL_TYPE, PROJECT_ROLE } from "../../shared/enums.ts";
import {
  authPlugin, isAdmin, isClientAdminOfProject, requireClientAdmin, requireClientRead, requireProjectManage,
  requireProjectRead,
} from "../auth.ts";
import { literalUnion, numericParams, pageClause, parsePagination, projectIdParams } from "../pagination.ts";

// Role assignments: a role granted to a user or a group at client or project
// scope. Who may grant:
//   client scope  -> platform admin or client_admin of that client
//   project scope -> integration_manager of the project or higher; only
//                    admin / client_admin may grant or change
//                    integration_manager (exactly one per project, a user).

type Q = Queryable;

export const ROLE_SELECT = `SELECT ra.id, ra.principal_type, ra.user_id, u.email, u.display_name,
                                   ra.group_id, g.name AS group_name, ra.scope_type, ra.client_id, ra.project_id,
                                   ra.role, ra.granted_by_user_id, ra.created_at_UTC, ra.updated_at_UTC, ra.archived_at_UTC
                              FROM role_assignment ra
                              LEFT JOIN app_user u ON u.id = ra.user_id
                              LEFT JOIN user_group g ON g.id = ra.group_id`;

export async function loadAssignment(conn: Q, id: number): Promise<Row | undefined> {
  const rows = await conn.query(`${ROLE_SELECT} WHERE ra.id = ?`, [id]);
  return rows[0] ? withInherited(rows[0], false) : undefined;
}

function withInherited(r: Row, inherited: boolean): Row {
  return { ...r, inherited };
}

export interface GrantInput {
  principalType: "user" | "group";
  userId?: number | null;
  groupId?: number | null;
  scopeType: "client" | "project";
  clientId?: number | null;
  projectId?: number | null;
  role: string;
}

// Semantic checks shared by create and update (the DB CHECKs back these up).
function assertRoleFitsScope(scopeType: string, principalType: string, role: string): void {
  if (scopeType === "client" && !(CLIENT_ROLE as readonly string[]).includes(role)) {
    throw new ValidationError(`role '${role}' cannot be granted at client scope`, { field: "role" });
  }
  if (scopeType === "project" && !(PROJECT_ROLE as readonly string[]).includes(role)) {
    throw new ValidationError(`role '${role}' cannot be granted at project scope`, { field: "role" });
  }
  if (role === "integration_manager" && principalType !== "user") {
    throw new ValidationError("the integration manager must be a user, not a group", { field: "principalType" });
  }
}

async function assertScopeWritable(conn: Q, scopeType: string, scopeId: number): Promise<void> {
  // Access management stays possible on a locked project.
  if (scopeType === "project") { await assertProjectWritable(conn, scopeId, { allowLocked: true }); return; }
  const rows = await conn.query("SELECT archived_at_UTC FROM client WHERE id = ?", [scopeId]);
  if (!rows[0]) throw new NotFoundError(`client #${scopeId} not found`);
  if (rows[0].archived_at_UTC != null) throw new ConflictError("client is archived");
}

// Inserts a grant after validating the principal (an active user or group) and
// that it has no active grant at this scope yet. Returns the new id.
export async function insertGrant(conn: Q, actor: Actor, g: GrantInput): Promise<number> {
  assertRoleFitsScope(g.scopeType, g.principalType, g.role);
  const scopeId = Number(g.scopeType === "client" ? g.clientId : g.projectId);
  await assertScopeWritable(conn, g.scopeType, scopeId);
  const principalId = g.principalType === "user" ? g.userId : g.groupId;
  const field = g.principalType === "user" ? "userId" : "groupId";
  if (principalId == null) throw new ValidationError(`${field} is required for principalType '${g.principalType}'`, { field });
  const p = await conn.query(
    `SELECT id FROM ${g.principalType === "user" ? "app_user" : "user_group"} WHERE id = ? AND archived_at_UTC IS NULL`,
    [principalId],
  );
  if (!p[0]) throw new ValidationError(`${field} must reference an active ${g.principalType}`, { field });
  const existing = await conn.query(
    `SELECT id FROM role_assignment
      WHERE principal_type = ? AND ${g.principalType === "user" ? "user_id" : "group_id"} = ?
        AND scope_type = ? AND ${g.scopeType === "client" ? "client_id" : "project_id"} = ?
        AND archived_at_UTC IS NULL FOR UPDATE`,
    [g.principalType, principalId, g.scopeType, scopeId],
  );
  if (existing[0]) throw new ConflictError(`this ${g.principalType} already has a role at this ${g.scopeType}`);
  if (g.role === "integration_manager") {
    const im = await conn.query(
      `SELECT id FROM role_assignment
        WHERE project_id = ? AND role = 'integration_manager' AND archived_at_UTC IS NULL FOR UPDATE`,
      [scopeId],
    );
    if (im[0]) throw new ConflictError("this project already has an integration manager");
  }
  return conn.insertReturningId(
    `INSERT INTO role_assignment (principal_type, user_id, group_id, scope_type, client_id, project_id, role,
                                  granted_by_user_id, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
    [
      g.principalType,
      g.principalType === "user" ? principalId : null,
      g.principalType === "group" ? principalId : null,
      g.scopeType,
      g.scopeType === "client" ? scopeId : null,
      g.scopeType === "project" ? scopeId : null,
      g.role,
      actor.kind === "user" ? actor.userId : null,
    ],
  );
}

// May the actor change / archive / restore this grant (optionally into
// `targetRole`)? Invisible scope -> 404, insufficient role -> 403.
export async function authorizeGrantChange(actor: Actor, row: Row, targetRole?: string): Promise<void> {
  if (row.scope_type === "client") {
    await requireClientAdmin(actor, Number(row.client_id));
    return;
  }
  const projectId = Number(row.project_id);
  await requireProjectManage(actor, projectId);
  if ((row.role === "integration_manager" || targetRole === "integration_manager")
      && !(await isClientAdminOfProject(actor, projectId))) {
    throw new ForbiddenError("only a platform admin or client_admin may change the integration manager");
  }
}

// Shared mutation for PATCH /roles/:id and the members PATCH.
export async function updateGrantRole(conn: Q, row: Row, role: string): Promise<void> {
  assertRoleFitsScope(String(row.scope_type), String(row.principal_type), role);
  if (row.archived_at_UTC != null) throw new ConflictError(`role assignment #${row.id} is archived`);
  await assertScopeWritable(conn, String(row.scope_type), Number(row.client_id ?? row.project_id));
  if (role === "integration_manager" && row.role !== "integration_manager") {
    const im = await conn.query(
      `SELECT id FROM role_assignment WHERE project_id = ? AND role = 'integration_manager' AND archived_at_UTC IS NULL FOR UPDATE`, [row.project_id],
    );
    if (im[0]) throw new ConflictError("this project already has an integration manager");
  }
  await conn.exec("UPDATE role_assignment SET role = ?, updated_at_UTC = now() WHERE id = ?", [role, row.id]);
}

export async function setGrantArchived(conn: Q, row: Row, archived: boolean): Promise<void> {
  if (archived && row.archived_at_UTC != null) throw new ConflictError(`role assignment #${row.id} is already archived`);
  if (!archived && row.archived_at_UTC == null) throw new ConflictError(`role assignment #${row.id} is not archived`);
  await assertScopeWritable(conn, String(row.scope_type), Number(row.client_id ?? row.project_id));
  // Restoring next to another active grant of the same principal/scope (or a
  // second integration manager) trips an active-unique key -> 409.
  await conn.exec(
    `UPDATE role_assignment SET archived_at_UTC = ${archived ? "now()" : "NULL"},
            updated_at_UTC = now() WHERE id = ?`,
    [row.id],
  );
}

// ── Integration manager ──────────────────────────────────────────────────────

export async function loadIntegrationManager(conn: Q, projectId: number): Promise<Row | null> {
  const rows = await conn.query(
    `SELECT ra.user_id, u.email, u.display_name, u.login_enabled, u.role AS global_role
       FROM role_assignment ra JOIN app_user u ON u.id = ra.user_id
      WHERE ra.project_id = ? AND ra.role = 'integration_manager' AND ra.archived_at_UTC IS NULL`,
    [projectId],
  );
  return rows[0] ?? null;
}

// In one transaction: archive the old IM grant, make `userId` the IM (by
// upgrading their direct project grant or creating one) and add them to the
// project's People list. Returns the new grant id.
export async function appointIntegrationManager(conn: Queryable, actor: Actor, projectId: number, userId: number): Promise<number> {
  await assertProjectWritable(conn, projectId, { allowLocked: true });
  const u = await conn.query("SELECT id FROM app_user WHERE id = ? AND archived_at_UTC IS NULL", [userId]);
  if (!u[0]) throw new ValidationError("userId must reference an active user", { field: "userId" });
  const cur = await conn.query(
    `SELECT id, user_id FROM role_assignment WHERE project_id = ? AND role = 'integration_manager' AND archived_at_UTC IS NULL FOR UPDATE`, [projectId],
  );
  let grantId: number;
  if (cur[0] && Number(cur[0].user_id) === userId) {
    grantId = Number(cur[0].id);
  } else {
    if (cur[0]) {
      await conn.exec(
        "UPDATE role_assignment SET archived_at_UTC = now(), updated_at_UTC = now() WHERE id = ?",
        [cur[0].id],
      );
    }
    const direct = await conn.query(
      `SELECT id FROM role_assignment WHERE principal_type = 'user' AND user_id = ? AND scope_type = 'project'
          AND project_id = ? AND archived_at_UTC IS NULL FOR UPDATE`,
      [userId, projectId],
    );
    if (direct[0]) {
      grantId = Number(direct[0].id);
      await conn.exec(
        `UPDATE role_assignment SET role = 'integration_manager', granted_by_user_id = ?, updated_at_UTC = now()
          WHERE id = ?`,
        [actor.kind === "user" ? actor.userId : null, grantId],
      );
    } else {
      grantId = await insertGrant(conn, actor, {
        principalType: "user", userId, scopeType: "project", projectId, role: "integration_manager",
      });
    }
  }
  await addMember(conn, projectId, userId, { actor });
  return grantId;
}

// Elysia sends `null` as an empty body; send JSON null explicitly.
function jsonOrNull(v: unknown): unknown {
  return v ?? new Response("null", { headers: { "content-type": "application/json" } });
}

const clientIdParams = numericParams("clientId");
const roleIdParams = numericParams("roleId");
const listQuery = t.Object({ includeArchived: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) });
const grantBody = (roles: readonly string[]) => t.Object({
  principalType: literalUnion(PRINCIPAL_TYPE),
  userId: t.Optional(t.Integer({ minimum: 1 })),
  groupId: t.Optional(t.Integer({ minimum: 1 })),
  role: literalUnion(roles),
});

export const roleRoutes = new Elysia({ name: "roles" })
  .use(authPlugin())
  .get("/clients/:clientId/roles", async ({ params, query, actor }) => {
    await requireClientAccessViewer(actor, params.clientId);
    const rows = await db.query(
      `${ROLE_SELECT} WHERE ra.scope_type = 'client' AND ra.client_id = ?
        ${query.includeArchived === "true" ? "" : "AND ra.archived_at_UTC IS NULL"}
        ORDER BY ra.created_at_UTC DESC, ra.id DESC${pageClause(parsePagination(query))}`,
      [params.clientId],
    );
    return rows.map((r) => withInherited(r, false));
  }, { params: clientIdParams, query: listQuery, detail: { tags: ["roles"], summary: "List role grants at client scope" } })
  .post("/clients/:clientId/roles", async ({ params, body, actor, requestId }) => {
    const clientId = params.clientId;
    await requireClientAdmin(actor, clientId);
    const id = await withAudit({
      actor, entityType: "role_assignment", action: "create", table: "role_assignment", requestId,
      run: async (conn) => ({
        id: await insertGrant(conn, actor, { ...body, scopeType: "client", clientId }),
      }),
    });
    return (await loadAssignment(db, id.id))!;
  }, {
    params: clientIdParams, body: grantBody(CLIENT_ROLE),
    detail: { tags: ["roles"], summary: "Grant a client role to a user or group (admin / client_admin)" },
  })
  .get("/projects/:projectId/roles", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    const archived = query.includeArchived === "true" ? "" : "AND ra.archived_at_UTC IS NULL";
    const direct = await db.query(
      `${ROLE_SELECT} WHERE ra.scope_type = 'project' AND ra.project_id = ? ${archived}
        ORDER BY ra.created_at_UTC DESC, ra.id DESC`,
      [projectId],
    );
    // Grants on the project's client apply here too; listed read-only.
    const inherited = await db.query(
      `${ROLE_SELECT} JOIN project p ON p.client_id = ra.client_id
        WHERE ra.scope_type = 'client' AND p.id = ? ${archived}
        ORDER BY ra.created_at_UTC DESC, ra.id DESC`,
      [projectId],
    );
    const all = [...direct.map((r) => withInherited(r, false)), ...inherited.map((r) => withInherited(r, true))];
    const page = parsePagination(query);
    return all.slice(page.offset, page.offset + page.limit);
  }, { params: projectIdParams, query: listQuery, detail: { tags: ["roles"], summary: "List role grants on a project (client grants marked inherited)" } })
  .post("/projects/:projectId/roles", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectManage(actor, projectId);
    if (body.role === "integration_manager" && !(await isClientAdminOfProject(actor, projectId))) {
      throw new ForbiddenError("only a platform admin or client_admin may appoint the integration manager");
    }
    const id = await withAudit({
      actor, entityType: "role_assignment", action: "create", table: "role_assignment", projectId, requestId,
      run: async (conn) => ({
        id: await insertGrant(conn, actor, { ...body, scopeType: "project", projectId }),
      }),
    });
    return (await loadAssignment(db, id.id))!;
  }, {
    params: projectIdParams, body: grantBody(PROJECT_ROLE),
    detail: { tags: ["roles"], summary: "Grant a project role to a user or group (integration manager or higher)" },
  })
  .patch("/roles/:roleId", async ({ params, body, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(db, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur, body.role);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "update", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => {
        // Re-authorised against the row as locked by withAudit (the grant may
        // have changed since the early check above).
        const row = await loadAssignment(conn, id);
        if (!row) throw new NotFoundError(`role assignment #${id} not found`);
        await authorizeGrantChange(actor, row, body.role);
        await updateGrantRole(conn, row, body.role);
      },
    });
    return (await loadAssignment(db, id))!;
  }, {
    params: roleIdParams,
    body: t.Object({ role: literalUnion(["client_admin", "integration_manager", "editor", "viewer"] as const) }),
    detail: { tags: ["roles"], summary: "Change the role of a grant" },
  })
  .post("/roles/:roleId/archive", async ({ params, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(db, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "archive", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => setGrantArchived(conn, await reauthorized(conn, actor, id), true),
    });
    return (await loadAssignment(db, id))!;
  }, { params: roleIdParams, detail: { tags: ["roles"], summary: "Revoke (archive) a grant" } })
  .post("/roles/:roleId/restore", async ({ params, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(db, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "restore", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => setGrantArchived(conn, await reauthorized(conn, actor, id), false),
    });
    return (await loadAssignment(db, id))!;
  }, { params: roleIdParams, detail: { tags: ["roles"], summary: "Restore an archived grant" } })
  .get("/projects/:projectId/integration-manager", async ({ params, actor }) => {
    await requireProjectRead(actor, params.projectId);
    return jsonOrNull(await loadIntegrationManager(db, params.projectId));
  }, { params: projectIdParams, detail: { tags: ["roles"], summary: "The project's integration manager (or null)" } })
  .put("/projects/:projectId/integration-manager", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    if (!(await isClientAdminOfProject(actor, projectId))) {
      throw new ForbiddenError("only a platform admin or client_admin may appoint the integration manager");
    }
    await withAudit({
      actor, entityType: "role_assignment", action: "update", table: "role_assignment", projectId, requestId,
      run: async (conn) => ({ id: await appointIntegrationManager(conn, actor, projectId, body.userId) }),
    });
    return (await loadIntegrationManager(db, projectId))!;
  }, {
    params: projectIdParams,
    body: t.Object({ userId: t.Integer({ minimum: 1 }) }),
    detail: { tags: ["roles"], summary: "Appoint or replace the integration manager (admin / client_admin)" },
  })
  // ── Lightweight pickers for people who manage access ─────────────────────
  .get("/directory/users", async ({ query, actor }) => {
    await requireDirectoryAccess(actor);
    const args: unknown[] = [];
    let where = "archived_at_UTC IS NULL AND redacted_at_UTC IS NULL";
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where += " AND (email ILIKE ? OR display_name ILIKE ? OR COALESCE(org, '') ILIKE ?)";
      args.push(like, like, like);
    }
    // has_login: whether the user can sign in now (login on); role "none" = project access only.
    const rows = await db.query(
      `SELECT id, email, display_name, org, role, login_enabled AS has_login FROM app_user WHERE ${where}
        ORDER BY email ASC, id DESC${pageClause(parsePagination(query, { default: 50, max: 200 }))}`,
      args,
    );
    return rows;
  }, {
    query: t.Object({ q: t.Optional(t.String({ maxLength: 255 })), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["roles"], summary: "Pick a user (admins, client admins, integration managers)" },
  })
  .get("/directory/groups", async ({ query, actor }) => {
    await requireDirectoryAccess(actor);
    const args: unknown[] = [];
    let where = "archived_at_UTC IS NULL";
    if (query.q) { where += " AND name ILIKE ?"; args.push(`%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`); }
    const rows = await db.query(
      `SELECT id, name FROM user_group WHERE ${where}
        ORDER BY name ASC, id DESC${pageClause(parsePagination(query, { default: 50, max: 200 }))}`,
      args,
    );
    return rows;
  }, {
    query: t.Object({ q: t.Optional(t.String({ maxLength: 255 })), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["roles"], summary: "Pick a group (admins, client admins, integration managers)" },
  });

// The grant as read inside the write transaction (withAudit has locked it),
// authorised again so a change between the early check and the write can't
// slip through.
async function reauthorized(conn: Q, actor: Actor, id: number): Promise<Row> {
  const row = await loadAssignment(conn, id);
  if (!row) throw new NotFoundError(`role assignment #${id} not found`);
  await authorizeGrantChange(actor, row);
  return row;
}

// Who may list a client's grants (who has access there): platform admin,
// client_admin of the client, or the integration manager of one of its
// projects. Invisible client -> 404, visible but none of these -> 403.
async function requireClientAccessViewer(actor: Actor, clientId: number): Promise<void> {
  const role = await requireClientRead(actor, clientId);
  if (role === "client_admin") return;
  if (actor.kind !== "user") throw new ForbiddenError();
  const e = effectiveProjectRoleSql(actor.userId);
  const rows = await db.query(
    `SELECT 1 FROM project p JOIN (${e.sql}) e ON e.project_id = p.id
      WHERE p.client_id = ? AND e.rnk >= 3 LIMIT 1`,
    [...e.params, clientId],
  );
  if (!rows[0]) {
    throw new ForbiddenError("listing a client's grants needs client_admin, or the integration manager role on one of its projects");
  }
}

async function requireDirectoryAccess(actor: Actor): Promise<void> {
  if (isAdmin(actor)) return;
  if (actor.kind === "user" && (await managesAnything(actor.userId))) return;
  throw new ForbiddenError("only people who manage access may browse the directory");
}
