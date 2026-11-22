// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { db, type Queryable as Db, type Row } from "../db/client.ts";
import { EXPORT_ROLES } from "../shared/enums.ts";
import type { Actor } from "./context.ts";

// Shared role-based access SQL. src/api/auth.ts, /auth/me and the admin
// "access" view all go through these, so there is exactly one definition of
// "which grants apply to a user" and "what is a user's effective role".
//
// A grant applies to a user when it is active and either names the user
// directly or names an active group the user is an active member of.
// Effective project role = highest of the applying grants at project scope
// and at the project's client scope (client_admin counts as
// integration_manager). Grants at the scope of an archived client are ignored.

type Queryable = Pick<Db, "query">;

export type EffectiveProjectRole = "integration_manager" | "editor" | "viewer";
export type EffectiveClientRole = "client_admin" | "editor" | "viewer";

const RANK: Record<string, number> = {
  viewer: 1, editor: 2, integration_manager: 3, client_admin: 3,
};

export function rankRole(role: string | null | undefined): number {
  return role ? RANK[role] ?? 0 : 0;
}

export function projectRoleFromRank(rank: number): EffectiveProjectRole | null {
  if (rank >= 3) return "integration_manager";
  if (rank === 2) return "editor";
  if (rank === 1) return "viewer";
  return null;
}

export function clientRoleFromRank(rank: number): EffectiveClientRole | null {
  if (rank >= 3) return "client_admin";
  if (rank === 2) return "editor";
  if (rank === 1) return "viewer";
  return null;
}

const RANK_SQL = (col: string) =>
  `(CASE ${col} WHEN 'viewer' THEN 1 WHEN 'editor' THEN 2 WHEN 'integration_manager' THEN 3 WHEN 'client_admin' THEN 3 ELSE 0 END)`;

// Every active grant that applies to user `?`. Columns: id, principal_type,
// group_id, scope_type, client_id, project_id, role. Two placeholders (both
// the user id); use userGrantsSql() to get the params too.
const USER_GRANTS = `
  SELECT ra.id, ra.principal_type, ra.group_id, ra.scope_type, ra.client_id, ra.project_id, ra.role
    FROM role_assignment ra
    LEFT JOIN user_group_member gm
           ON ra.principal_type = 'group' AND gm.group_id = ra.group_id
          AND gm.user_id = ? AND gm.archived_at_UTC IS NULL
    LEFT JOIN user_group ug ON ug.id = gm.group_id AND ug.archived_at_UTC IS NULL
    LEFT JOIN client gc ON gc.id = ra.client_id
   WHERE ra.archived_at_UTC IS NULL
     AND ((ra.principal_type = 'user' AND ra.user_id = ?) OR (ra.principal_type = 'group' AND ug.id IS NOT NULL))
     AND (ra.scope_type = 'project' OR gc.archived_at_UTC IS NULL)`;

export function userGrantsSql(userId: number): { sql: string; params: unknown[] } {
  return { sql: USER_GRANTS, params: [userId, userId] };
}

// (project_id, rnk) for every project user `userId` has any role on.
export function effectiveProjectRoleSql(userId: number): { sql: string; params: unknown[] } {
  const g = userGrantsSql(userId);
  return {
    sql: `SELECT x.project_id, MAX(x.rnk) AS rnk FROM (
            SELECT g.project_id, ${RANK_SQL("g.role")} AS rnk
              FROM (${g.sql}) g WHERE g.scope_type = 'project'
            UNION ALL
            SELECT p.id AS project_id, ${RANK_SQL("g.role")} AS rnk
              FROM project p JOIN (${g.sql}) g ON g.scope_type = 'client' AND g.client_id = p.client_id
          ) x GROUP BY x.project_id`,
    params: [...g.params, ...g.params],
  };
}

// (client_id, rnk) of the user's client-scope grants.
export function effectiveClientRoleSql(userId: number): { sql: string; params: unknown[] } {
  const g = userGrantsSql(userId);
  return {
    sql: `SELECT g.client_id, MAX(${RANK_SQL("g.role")}) AS rnk
            FROM (${g.sql}) g WHERE g.scope_type = 'client' GROUP BY g.client_id`,
    params: g.params,
  };
}

export async function effectiveProjectRank(userId: number, projectId: number, q: Queryable = db): Promise<number> {
  const e = effectiveProjectRoleSql(userId);
  const rows = await q.query(
    `SELECT e.rnk FROM (${e.sql}) e WHERE e.project_id = ?`, [...e.params, projectId],
  );
  return Number(rows[0]?.rnk ?? 0);
}

export async function effectiveClientRank(userId: number, clientId: number, q: Queryable = db): Promise<number> {
  const e = effectiveClientRoleSql(userId);
  const rows = await q.query(
    `SELECT e.rnk FROM (${e.sql}) e WHERE e.client_id = ?`, [...e.params, clientId],
  );
  return Number(rows[0]?.rnk ?? 0);
}

// True when the user manages something: client_admin of any client or
// integration manager (or higher) of any project.
export async function managesAnything(userId: number): Promise<boolean> {
  const e = effectiveProjectRoleSql(userId);
  const c = effectiveClientRoleSql(userId);
  const rows = await db.query(
    `SELECT (EXISTS (SELECT 1 FROM (${e.sql}) e WHERE e.rnk >= 3)
          OR EXISTS (SELECT 1 FROM (${c.sql}) c WHERE c.rnk >= 3)) AS ok`,
    [...e.params, ...c.params],
  );
  return Boolean(rows[0]?.ok);
}

// Every active grant that applies to a user, with where it comes from
// (direct, or through a group). Used by GET /admin/users/:id/access.
export async function userAccessSummary(userId: number): Promise<Row[]> {
  const g = userGrantsSql(userId);
  const rows = await db.query(
    `SELECT g.id AS assignment_id,
            CASE g.principal_type WHEN 'group' THEN 'group' ELSE 'direct' END AS source,
            g.group_id, ug.name AS group_name, g.scope_type,
            COALESCE(g.client_id, p.client_id) AS client_id, c.name AS client_name,
            g.project_id, p.name AS project_name, g.role
       FROM (${g.sql}) g
       LEFT JOIN user_group ug ON ug.id = g.group_id
       LEFT JOIN project p ON p.id = g.project_id
       LEFT JOIN client c ON c.id = COALESCE(g.client_id, p.client_id)
      ORDER BY g.scope_type, c.name, p.name, g.id`,
    g.params,
  );
  return rows;
}

// Design export (PDF/JSON/YAML, issue 9): true when user `?` is linked (person.user_id) to an
// active, non-redacted person that holds one of EXPORT_ROLES on the
// project in an active project_person row. The person is the project's own
// row, or a central person with an active membership on the project.
// `projectCol` is the SQL expression for the project id (a column or `?`).
export function canExportSql(userId: number, projectCol: string): { sql: string; params: unknown[] } {
  const roles = EXPORT_ROLES.map(() => "?").join(", ");
  return {
    sql: `EXISTS (SELECT 1 FROM project_person pp JOIN person pe ON pe.id = pp.person_id
                   WHERE pp.project_id = ${projectCol} AND pp.archived_at_UTC IS NULL AND pp.role IN (${roles})
                     AND pe.user_id = ? AND pe.archived_at_UTC IS NULL AND pe.redacted_at_UTC IS NULL
                     AND ((pe.scope_type = 'project' AND pe.project_id = pp.project_id)
                       OR (pe.scope_type <> 'project' AND EXISTS (SELECT 1 FROM project_person_member m
                             WHERE m.project_id = pp.project_id AND m.person_id = pe.id AND m.archived_at_UTC IS NULL))))`,
    params: [...EXPORT_ROLES, userId],
  };
}

export async function canExport(actor: Actor, projectId: number, q: Queryable = db): Promise<boolean> {
  if (actor.kind === "system" || actor.role === "admin") return true;
  const e = canExportSql(actor.userId, "?");
  const rows = await q.query(`SELECT ${e.sql} AS ok`, [projectId, ...e.params]);
  return Boolean(rows[0]?.ok);
}
