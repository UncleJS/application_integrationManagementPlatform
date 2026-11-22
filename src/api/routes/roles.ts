// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { auditSideEffect, withAudit } from "../../repo/withAudit.ts";
import { activeMembershipId, findOrCreateGlobalPersonForUser, insertMembership } from "../../repo/people.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { managesAnything } from "../../repo/rbac.ts";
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

type Q = Pick<PoolConnection, "query">;

export const ROLE_SELECT = `SELECT ra.id, ra.principal_type, ra.user_id, u.email, u.display_name,
                                   ra.group_id, g.name AS group_name, ra.scope_type, ra.client_id, ra.project_id,
                                   ra.role, ra.granted_by_user_id, ra.created_at_UTC, ra.updated_at_UTC, ra.archived_at_UTC
                              FROM role_assignment ra
                              LEFT JOIN app_user u ON u.id = ra.user_id
                              LEFT JOIN user_group g ON g.id = ra.group_id`;

export async function loadAssignment(conn: Q, id: number): Promise<RowDataPacket | undefined> {
  const [rows] = await conn.query<RowDataPacket[]>(`${ROLE_SELECT} WHERE ra.id = ?`, [id]);
  return rows[0] ? withInherited(rows[0], false) : undefined;
}

function withInherited(r: RowDataPacket, inherited: boolean): RowDataPacket {
  return { ...r, inherited } as RowDataPacket;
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
  const [rows] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ?", [scopeId]);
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
  const [p] = await conn.query<RowDataPacket[]>(
    `SELECT id FROM ${g.principalType === "user" ? "app_user" : "user_group"} WHERE id = ? AND archived_at_UTC IS NULL`,
    [principalId],
  );
  if (!p[0]) throw new ValidationError(`${field} must reference an active ${g.principalType}`, { field });
  const [existing] = await conn.query<RowDataPacket[]>(
    `SELECT id FROM role_assignment
      WHERE principal_type = ? AND ${g.principalType === "user" ? "user_id" : "group_id"} = ?
        AND scope_type = ? AND ${g.scopeType === "client" ? "client_id" : "project_id"} = ?
        AND archived_at_UTC IS NULL FOR UPDATE`,
    [g.principalType, principalId, g.scopeType, scopeId],
  );
  if (existing[0]) throw new ConflictError(`this ${g.principalType} already has a role at this ${g.scopeType}`);
  if (g.role === "integration_manager") {
    const [im] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM role_assignment WHERE im_project_active = ? FOR UPDATE", [scopeId],
    );
    if (im[0]) throw new ConflictError("this project already has an integration manager");
  }
  const [res] = await conn.query<ResultSetHeader>(
    `INSERT INTO role_assignment (principal_type, user_id, group_id, scope_type, client_id, project_id, role,
                                  granted_by_user_id, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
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
  return res.insertId;
}

// May the actor change / archive / restore this grant (optionally into
// `targetRole`)? Invisible scope -> 404, insufficient role -> 403.
export async function authorizeGrantChange(actor: Actor, row: RowDataPacket, targetRole?: string): Promise<void> {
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
export async function updateGrantRole(conn: Q, row: RowDataPacket, role: string): Promise<void> {
  assertRoleFitsScope(String(row.scope_type), String(row.principal_type), role);
  if (row.archived_at_UTC != null) throw new ConflictError(`role assignment #${row.id} is archived`);
  await assertScopeWritable(conn, String(row.scope_type), Number(row.client_id ?? row.project_id));
  if (role === "integration_manager" && row.role !== "integration_manager") {
    const [im] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM role_assignment WHERE im_project_active = ? FOR UPDATE", [row.project_id],
    );
    if (im[0]) throw new ConflictError("this project already has an integration manager");
  }
  await conn.query("UPDATE role_assignment SET role = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [role, row.id]);
}

export async function setGrantArchived(conn: Q, row: RowDataPacket, archived: boolean): Promise<void> {
  if (archived && row.archived_at_UTC != null) throw new ConflictError(`role assignment #${row.id} is already archived`);
  if (!archived && row.archived_at_UTC == null) throw new ConflictError(`role assignment #${row.id} is not archived`);
  await assertScopeWritable(conn, String(row.scope_type), Number(row.client_id ?? row.project_id));
  // Restoring next to another active grant of the same principal/scope (or a
  // second integration manager) trips an active-unique key -> 409.
  await conn.query(
    `UPDATE role_assignment SET archived_at_UTC = ${archived ? "UTC_TIMESTAMP(6)" : "NULL"},
            updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
    [row.id],
  );
}

// ── Integration manager ──────────────────────────────────────────────────────

export async function loadIntegrationManager(conn: Q, projectId: number): Promise<RowDataPacket | null> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT ra.user_id, u.email, u.display_name,
            COALESCE(
              (SELECT pe.id FROM person pe WHERE pe.scope_type = 'project' AND pe.project_id = ra.project_id
                  AND pe.user_id = ra.user_id AND pe.archived_at_UTC IS NULL ORDER BY pe.id DESC LIMIT 1),
              (SELECT pe.id FROM person pe JOIN project_person_member m
                   ON m.person_id = pe.id AND m.project_id = ra.project_id AND m.archived_at_UTC IS NULL
                WHERE pe.user_id = ra.user_id AND pe.archived_at_UTC IS NULL
                ORDER BY pe.scope_type = 'global' DESC, pe.id DESC LIMIT 1)) AS person_id
       FROM role_assignment ra JOIN app_user u ON u.id = ra.user_id
      WHERE ra.im_project_active = ?`,
    [projectId],
  );
  return rows[0] ?? null;
}

// The user's People contact for the project: an own person already linked to
// the user, else an own unlinked person with the user's email (now linked),
// else the user's global person (found or created) with an active membership
// on the project. No new per-project person is created.
async function linkPerson(conn: PoolConnection, actor: Actor, projectId: number, userId: number): Promise<number> {
  const [linked] = await conn.query<RowDataPacket[]>(
    `SELECT id FROM person WHERE scope_type = 'project' AND project_id = ? AND user_id = ? AND archived_at_UTC IS NULL
      LIMIT 1`, [projectId, userId],
  );
  if (linked[0]) return Number(linked[0].id);
  const [u] = await conn.query<RowDataPacket[]>("SELECT email, display_name FROM app_user WHERE id = ?", [userId]);
  const user = u[0]!;
  const [byEmail] = await conn.query<RowDataPacket[]>(
    `SELECT * FROM person WHERE scope_type = 'project' AND project_id = ? AND user_id IS NULL AND archived_at_UTC IS NULL
        AND LOWER(email) = LOWER(?) ORDER BY id ASC LIMIT 1 FOR UPDATE`,
    [projectId, user.email],
  );
  if (byEmail[0]) {
    const id = Number(byEmail[0].id);
    await conn.query("UPDATE person SET user_id = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [userId, id]);
    await auditSideEffect(conn, {
      actor, entityType: "person", table: "person", entityId: id, action: "update", projectId, before: byEmail[0],
    });
    return id;
  }
  const { personId } = await findOrCreateGlobalPersonForUser(conn, userId, { actor, projectId });
  if ((await activeMembershipId(conn, projectId, personId, true)) == null) {
    await insertMembership(conn, projectId, personId, { actor });
  }
  return personId;
}

// In one transaction: archive the old IM grant, make `userId` the IM (by
// upgrading their direct project grant or creating one) and link their
// People contact. Returns the new grant id.
export async function appointIntegrationManager(conn: PoolConnection, actor: Actor, projectId: number, userId: number): Promise<number> {
  await assertProjectWritable(conn, projectId, { allowLocked: true });
  const [u] = await conn.query<RowDataPacket[]>("SELECT id FROM app_user WHERE id = ? AND archived_at_UTC IS NULL", [userId]);
  if (!u[0]) throw new ValidationError("userId must reference an active user", { field: "userId" });
  const [cur] = await conn.query<RowDataPacket[]>(
    "SELECT id, user_id FROM role_assignment WHERE im_project_active = ? FOR UPDATE", [projectId],
  );
  let grantId: number;
  if (cur[0] && Number(cur[0].user_id) === userId) {
    grantId = Number(cur[0].id);
  } else {
    if (cur[0]) {
      await conn.query(
        "UPDATE role_assignment SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?",
        [cur[0].id],
      );
    }
    const [direct] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM role_assignment WHERE principal_type = 'user' AND user_id = ? AND scope_type = 'project'
          AND project_id = ? AND archived_at_UTC IS NULL FOR UPDATE`,
      [userId, projectId],
    );
    if (direct[0]) {
      grantId = Number(direct[0].id);
      await conn.query(
        `UPDATE role_assignment SET role = 'integration_manager', granted_by_user_id = ?, updated_at_UTC = UTC_TIMESTAMP(6)
          WHERE id = ?`,
        [actor.kind === "user" ? actor.userId : null, grantId],
      );
    } else {
      grantId = await insertGrant(conn, actor, {
        principalType: "user", userId, scopeType: "project", projectId, role: "integration_manager",
      });
    }
  }
  await linkPerson(conn, actor, projectId, userId);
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
    await requireClientRead(actor, params.clientId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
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
    return (await loadAssignment(rawPool, id.id))!;
  }, {
    params: clientIdParams, body: grantBody(CLIENT_ROLE),
    detail: { tags: ["roles"], summary: "Grant a client role to a user or group (admin / client_admin)" },
  })
  .get("/projects/:projectId/roles", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    const archived = query.includeArchived === "true" ? "" : "AND ra.archived_at_UTC IS NULL";
    const [direct] = await rawPool.query<RowDataPacket[]>(
      `${ROLE_SELECT} WHERE ra.scope_type = 'project' AND ra.project_id = ? ${archived}
        ORDER BY ra.created_at_UTC DESC, ra.id DESC`,
      [projectId],
    );
    // Grants on the project's client apply here too; listed read-only.
    const [inherited] = await rawPool.query<RowDataPacket[]>(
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
    return (await loadAssignment(rawPool, id.id))!;
  }, {
    params: projectIdParams, body: grantBody(PROJECT_ROLE),
    detail: { tags: ["roles"], summary: "Grant a project role to a user or group (integration manager or higher)" },
  })
  .patch("/roles/:roleId", async ({ params, body, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(rawPool, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur, body.role);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "update", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => {
        const row = await loadAssignment(conn, id);
        await updateGrantRole(conn, row!, body.role);
      },
    });
    return (await loadAssignment(rawPool, id))!;
  }, {
    params: roleIdParams,
    body: t.Object({ role: literalUnion(["client_admin", "integration_manager", "editor", "viewer"] as const) }),
    detail: { tags: ["roles"], summary: "Change the role of a grant" },
  })
  .post("/roles/:roleId/archive", async ({ params, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(rawPool, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "archive", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => setGrantArchived(conn, (await loadAssignment(conn, id))!, true),
    });
    return (await loadAssignment(rawPool, id))!;
  }, { params: roleIdParams, detail: { tags: ["roles"], summary: "Revoke (archive) a grant" } })
  .post("/roles/:roleId/restore", async ({ params, actor, requestId }) => {
    const id = params.roleId;
    const cur = await loadAssignment(rawPool, id);
    if (!cur) throw new NotFoundError(`role assignment #${id} not found`);
    await authorizeGrantChange(actor, cur);
    await withAudit({
      actor, entityType: "role_assignment", entityId: id, action: "restore", table: "role_assignment",
      projectId: cur.project_id ?? null, requestId,
      run: async (conn) => setGrantArchived(conn, (await loadAssignment(conn, id))!, false),
    });
    return (await loadAssignment(rawPool, id))!;
  }, { params: roleIdParams, detail: { tags: ["roles"], summary: "Restore an archived grant" } })
  .get("/projects/:projectId/integration-manager", async ({ params, actor }) => {
    await requireProjectRead(actor, params.projectId);
    return jsonOrNull(await loadIntegrationManager(rawPool, params.projectId));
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
    return (await loadIntegrationManager(rawPool, projectId))!;
  }, {
    params: projectIdParams,
    body: t.Object({ userId: t.Integer({ minimum: 1 }) }),
    detail: { tags: ["roles"], summary: "Appoint or replace the integration manager (admin / client_admin)" },
  })
  // ── Lightweight pickers for people who manage access ─────────────────────
  .get("/directory/users", async ({ query, actor }) => {
    await requireDirectoryAccess(actor);
    const args: unknown[] = [];
    let where = "archived_at_UTC IS NULL";
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where += " AND (email LIKE ? OR display_name LIKE ?)";
      args.push(like, like);
    }
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, email, display_name FROM app_user WHERE ${where}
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
    if (query.q) { where += " AND name LIKE ?"; args.push(`%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`); }
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, name FROM user_group WHERE ${where}
        ORDER BY name ASC, id DESC${pageClause(parsePagination(query, { default: 50, max: 200 }))}`,
      args,
    );
    return rows;
  }, {
    query: t.Object({ q: t.Optional(t.String({ maxLength: 255 })), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["roles"], summary: "Pick a group (admins, client admins, integration managers)" },
  });

async function requireDirectoryAccess(actor: Actor): Promise<void> {
  if (isAdmin(actor)) return;
  if (actor.kind === "user" && (await managesAnything(actor.userId))) return;
  throw new ForbiddenError("only people who manage access may browse the directory");
}
