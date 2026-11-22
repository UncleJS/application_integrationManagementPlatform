// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia } from "elysia";
import type { RowDataPacket } from "mysql2";
import { SESSION_COOKIE, loadActor } from "../auth/sessions.ts";
import { rawPool } from "../db/client.ts";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "../shared/errors.ts";
import type { Actor } from "../repo/context.ts";
import { type ScopedTable, lookupScope } from "../repo/scope.ts";
import {
  canExportPdf, clientRoleFromRank, effectiveClientRank, effectiveClientRoleSql, effectiveProjectRank, effectiveProjectRoleSql,
  projectRoleFromRank, rankRole,
} from "../repo/rbac.ts";

// Plugin that decorates every downstream route with an `actor` derived from
// the session cookie. Routes that don't need auth (login, webhooks) are
// mounted BEFORE this plugin.
//   `as: 'global'` so the derive propagates to sibling .use() plugins inside
//   the same group.

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,36}$/;

// audit_entry.request_id is CHAR(36). Accept only a safe charset; anything
// else is dropped rather than stored.
export function sanitizeRequestId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim().slice(0, 36);
  return REQUEST_ID.test(v) ? v : null;
}

// Routes reachable while a temporary password has not been replaced. They are
// mounted before this plugin and load the actor themselves; the list is a
// second line of defence.
const PASSWORD_CHANGE_ALLOWED = ["/auth/me", "/auth/password", "/auth/logout"];

export function authPlugin() {
  return new Elysia({ name: "auth" })
    .derive({ as: "global" }, async ({ cookie, request }) => {
      const sid = cookie?.[SESSION_COOKIE]?.value as string | undefined;
      const actor = await loadActor(sid);
      if (!actor) throw new UnauthorizedError();
      if (actor.kind === "user" && actor.mustChangePassword) {
        const path = new URL(request.url).pathname;
        if (!PASSWORD_CHANGE_ALLOWED.some((p) => path.endsWith(p))) throw new ForbiddenError("password_change_required");
      }
      return { actor, requestId: sanitizeRequestId(request.headers.get("x-request-id")) };
    });
}

export type GlobalRole = "admin" | "editor" | "viewer";
// Effective role on one project. Rank: viewer < editor < integration_manager.
export type ProjectRole = "integration_manager" | "editor" | "viewer";
export type ClientRole = "client_admin" | "editor" | "viewer";

export function requireRole(actor: Actor, ...allowed: GlobalRole[]): void {
  if (actor.kind !== "user") throw new ForbiddenError();
  if (!allowed.includes(actor.role)) throw new ForbiddenError(`role '${actor.role}' is not permitted here`);
}

export function isAdmin(actor: Actor): boolean {
  return actor.kind === "user" && actor.role === "admin";
}

// Platform admin (system actors are not admins: they never call admin routes).
export function requireAdmin(actor: Actor): void {
  if (!isAdmin(actor)) throw new ForbiddenError("platform admin role required");
}

// Effective project role, or null when the actor cannot see the project.
// Platform admin and system actors count as integration_manager. Otherwise
// the highest of the user's direct and group grants at project scope and at
// the project's client scope (client_admin -> integration_manager).
// Non-existent projects are null for everyone, so callers turn both cases
// into the same 404.
export async function projectRoleOf(actor: Actor, projectId: number): Promise<ProjectRole | null> {
  const [p] = await rawPool.query<RowDataPacket[]>("SELECT id FROM project WHERE id = ?", [projectId]);
  if (!p[0]) return null;
  if (actor.kind === "system" || actor.role === "admin") return "integration_manager";
  return projectRoleFromRank(await effectiveProjectRank(actor.userId, projectId));
}

// No visibility (or missing project) -> 404; visible but below every one of
// `roles` -> 403. Roles are a minimum: the lowest rank listed is required.
// With no roles given, any role is enough (read access).
export async function requireProjectRole(actor: Actor, projectId: number, ...roles: ProjectRole[]): Promise<ProjectRole> {
  const role = await projectRoleOf(actor, projectId);
  if (!role) throw new NotFoundError(`project #${projectId} not found`);
  const min = roles.length > 0 ? Math.min(...roles.map(rankRole)) : 1;
  if (rankRole(role) < min) throw new ForbiddenError(`project role '${role}' is not permitted here`);
  return role;
}

export const requireProjectRead = (actor: Actor, projectId: number) => requireProjectRole(actor, projectId, "viewer");
export const requireProjectWrite = (actor: Actor, projectId: number) => requireProjectRole(actor, projectId, "editor");
// Managing project access (members, project-scope grants).
export const requireProjectManage = (actor: Actor, projectId: number) =>
  requireProjectRole(actor, projectId, "integration_manager");

// Design PDF export (issue 9): project read access (else 404), then a
// Product owner / Project manager / Integration developer person role on the
// project, or platform admin (else 403).
export async function requireProjectExport(actor: Actor, projectId: number): Promise<void> {
  await requireProjectRead(actor, projectId);
  if (!(await canExportPdf(actor, projectId))) {
    throw new ForbiddenError("PDF export needs the Product owner, Project manager or Integration developer role on this project");
  }
}

// Owning project of a project-scoped row; 404 if the row doesn't exist.
export async function projectIdFor(table: ScopedTable, id: number): Promise<number> {
  const s = await lookupScope(rawPool, table, id);
  if (!s) throw new NotFoundError(`${table} #${id} not found`);
  return s.projectId;
}

// projectIdFor + requireProjectRole. A row in a project the actor can't see
// is reported as "<table> not found" (404), never 403. Write needs editor or
// higher. A central person (global / client contact) has no owning project,
// so lookupScope returns null and this is 404 too: by-id access to central
// people goes through a project route (personOnProject) or the directory.
export async function authorizeRow(
  actor: Actor,
  table: ScopedTable,
  id: number,
  mode: "read" | "write",
): Promise<number> {
  const s = await lookupScope(rawPool, table, id);
  if (!s) throw new NotFoundError(`${table} #${id} not found`);
  const role = await projectRoleOf(actor, s.projectId);
  if (!role) throw new NotFoundError(`${table} #${id} not found`);
  if (mode === "write" && rankRole(role) < rankRole("editor")) {
    throw new ForbiddenError(`project role '${role}' is not permitted here`);
  }
  return s.projectId;
}

// SQL fragment restricting `project` rows (aliased by `col`) to the ones the
// actor may see (direct, group and client-inherited grants).
export function visibleProjectsFilter(actor: Actor, col = "id"): { sql: string; params: unknown[] } {
  if (actor.kind === "system" || actor.role === "admin") return { sql: "1=1", params: [] };
  const e = effectiveProjectRoleSql(actor.userId);
  return { sql: `${col} IN (SELECT e.project_id FROM (${e.sql}) e)`, params: e.params };
}

// ── Client scope ─────────────────────────────────────────────────────────────

// The actor's role on a client: client_admin / editor / viewer from a
// client-scope grant, "member" when it has no client grant but can see one of
// the client's projects, null when the client is invisible (or missing).
// Admin and system actors are client_admin everywhere.
export async function clientRoleOf(actor: Actor, clientId: number): Promise<ClientRole | "member" | null> {
  const [c] = await rawPool.query<RowDataPacket[]>("SELECT id FROM client WHERE id = ?", [clientId]);
  if (!c[0]) return null;
  if (actor.kind === "system" || actor.role === "admin") return "client_admin";
  const role = clientRoleFromRank(await effectiveClientRank(actor.userId, clientId));
  if (role) return role;
  const e = effectiveProjectRoleSql(actor.userId);
  const [rows] = await rawPool.query<RowDataPacket[]>(
    `SELECT 1 FROM project p JOIN (${e.sql}) e ON e.project_id = p.id WHERE p.client_id = ? LIMIT 1`,
    [...e.params, clientId],
  );
  return rows[0] ? "member" : null;
}

// Invisible client -> 404.
export async function requireClientRead(actor: Actor, clientId: number): Promise<ClientRole | "member"> {
  const role = await clientRoleOf(actor, clientId);
  if (!role) throw new NotFoundError(`client #${clientId} not found`);
  return role;
}

// Invisible client -> 404; visible but not client_admin -> 403.
export async function requireClientAdmin(actor: Actor, clientId: number): Promise<void> {
  const role = await requireClientRead(actor, clientId);
  if (role !== "client_admin") throw new ForbiddenError("client_admin role required");
}

// True when the actor is platform admin or client_admin of the project's
// client (the people who may appoint integration managers).
export async function isClientAdminOfProject(actor: Actor, projectId: number): Promise<boolean> {
  if (actor.kind === "system" || actor.role === "admin") return true;
  const [rows] = await rawPool.query<RowDataPacket[]>("SELECT client_id FROM project WHERE id = ?", [projectId]);
  const clientId = rows[0]?.client_id;
  if (clientId == null) return false;
  return (await effectiveClientRank(actor.userId, Number(clientId))) >= 3;
}

// SQL fragment restricting `client` rows (aliased by `col`) to the visible
// ones: a client-scope grant, or a visible project inside the client.
export function visibleClientsFilter(actor: Actor, col = "id"): { sql: string; params: unknown[] } {
  if (actor.kind === "system" || actor.role === "admin") return { sql: "1=1", params: [] };
  const c = effectiveClientRoleSql(actor.userId);
  const e = effectiveProjectRoleSql(actor.userId);
  return {
    sql: `(${col} IN (SELECT c.client_id FROM (${c.sql}) c)
           OR ${col} IN (SELECT p.client_id FROM project p JOIN (${e.sql}) e ON e.project_id = p.id
                          WHERE p.client_id IS NOT NULL))`,
    params: [...c.params, ...e.params],
  };
}
