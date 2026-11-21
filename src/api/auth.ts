// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia } from "elysia";
import type { RowDataPacket } from "mysql2";
import { SESSION_COOKIE, loadActor } from "../auth/sessions.ts";
import { rawPool } from "../db/client.ts";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "../shared/errors.ts";
import type { Actor } from "../repo/context.ts";
import { type ScopedTable, lookupScope } from "../repo/scope.ts";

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

export function authPlugin() {
  return new Elysia({ name: "auth" })
    .derive({ as: "global" }, async ({ cookie, request }) => {
      const sid = cookie?.[SESSION_COOKIE]?.value as string | undefined;
      const actor = await loadActor(sid);
      if (!actor) throw new UnauthorizedError();
      return { actor, requestId: sanitizeRequestId(request.headers.get("x-request-id")) };
    });
}

export type GlobalRole = "admin" | "editor" | "viewer";
export type ProjectRole = "editor" | "viewer";

export function requireRole(actor: Actor, ...allowed: GlobalRole[]): void {
  if (actor.kind !== "user") throw new ForbiddenError();
  if (!allowed.includes(actor.role)) throw new ForbiddenError(`role '${actor.role}' is not permitted here`);
}

export function isAdmin(actor: Actor): boolean {
  return actor.kind === "user" && actor.role === "admin";
}

interface MemberRow extends RowDataPacket {
  role: ProjectRole;
}

// Effective project role, or null when the actor cannot see the project.
// Admin bypasses membership (treated as editor). Non-existent projects are
// null for everyone, so callers turn both cases into the same 404.
export async function projectRoleOf(actor: Actor, projectId: number): Promise<ProjectRole | null> {
  const [p] = await rawPool.query<RowDataPacket[]>("SELECT id FROM project WHERE id = ?", [projectId]);
  if (!p[0]) return null;
  if (actor.kind === "system") return "editor";
  if (actor.role === "admin") return "editor";
  const [rows] = await rawPool.query<MemberRow[]>(
    `SELECT role FROM project_member
      WHERE project_id = ? AND user_id = ? AND archived_at_UTC IS NULL
      ORDER BY id DESC LIMIT 1`,
    [projectId, actor.userId],
  );
  return rows[0]?.role ?? null;
}

// Non-member (or missing project) -> 404; member without one of `roles` -> 403.
// With no roles given, any active membership is enough (read access).
export async function requireProjectRole(actor: Actor, projectId: number, ...roles: ProjectRole[]): Promise<ProjectRole> {
  const role = await projectRoleOf(actor, projectId);
  if (!role) throw new NotFoundError(`project #${projectId} not found`);
  const allowed = roles.length > 0 ? roles : (["editor", "viewer"] as ProjectRole[]);
  if (!allowed.includes(role)) throw new ForbiddenError(`project role '${role}' is not permitted here`);
  return role;
}

export const requireProjectRead = (actor: Actor, projectId: number) => requireProjectRole(actor, projectId, "editor", "viewer");
export const requireProjectWrite = (actor: Actor, projectId: number) => requireProjectRole(actor, projectId, "editor");

// Owning project of a project-scoped row; 404 if the row doesn't exist.
export async function projectIdFor(table: ScopedTable, id: number): Promise<number> {
  const s = await lookupScope(rawPool, table, id);
  if (!s) throw new NotFoundError(`${table} #${id} not found`);
  return s.projectId;
}

// projectIdFor + requireProjectRole. A row in a project the actor can't see
// is reported as "<table> not found" (404), never 403.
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
  if (mode === "write" && role !== "editor") throw new ForbiddenError(`project role '${role}' is not permitted here`);
  return s.projectId;
}

// SQL fragment restricting `project` rows (aliased by `col`) to the ones the
// actor may see.
export function visibleProjectsFilter(actor: Actor, col = "id"): { sql: string; params: unknown[] } {
  if (actor.kind === "system" || actor.role === "admin") return { sql: "1=1", params: [] };
  return {
    sql: `${col} IN (SELECT project_id FROM project_member WHERE user_id = ? AND archived_at_UTC IS NULL)`,
    params: [actor.userId],
  };
}
