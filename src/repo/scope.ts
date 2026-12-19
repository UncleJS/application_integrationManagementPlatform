// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import type { Queryable as Db } from "../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../shared/errors.ts";

// Project scoping. Every project-scoped row resolves to exactly one owning
// project, either directly (project_id column) or through its parent. Used to
// (a) authorize by-id routes and (b) make sure FK inputs never point into a
// different project (IDOR).

type Queryable = Pick<Db, "query">;

interface ScopeDef {
  // SQL selecting `project_id` and `archived_at_UTC` (NULL when the table has none) for `?` = row id.
  sql: string;
}

function direct(table: string, archived = true): ScopeDef {
  return {
    sql: `SELECT t.project_id AS project_id, ${archived ? "t.archived_at_UTC" : "NULL"} AS archived_at_UTC FROM "${table}" t WHERE t.id = ?`,
  };
}
function via(table: string, fk: string, parent: string, archived = true): ScopeDef {
  return {
    sql: `SELECT p.project_id AS project_id, ${archived ? "t.archived_at_UTC" : "NULL"} AS archived_at_UTC
            FROM "${table}" t JOIN "${parent}" p ON p.id = t."${fk}" WHERE t.id = ?`,
  };
}

export const PROJECT_SCOPE = {
  project: { sql: "SELECT t.id AS project_id, t.archived_at_UTC AS archived_at_UTC FROM project t WHERE t.id = ?" },
  environment: direct("environment"),
  project_user_role: direct("project_user_role"),
  raci_assignment: direct("raci_assignment"),
  system: direct("system"),
  endpoint: direct("endpoint"),
  connection: direct("connection"),
  path_intermediary: direct("path_intermediary"),
  credential_location: direct("credential_location"),
  data_mapping: direct("data_mapping"),
  system_of_record: direct("system_of_record"),
  flow: direct("flow"),
  firewall_rule: direct("firewall_rule"),
  functional_req: direct("functional_req"),
  non_functional_req: direct("non_functional_req"),
  business_rule: direct("business_rule"),
  error_handling_policy: direct("error_handling_policy"),
  open_question: direct("open_question"),
  assumption: direct("assumption"),
  risk: direct("risk"),
  glossary_term: direct("glossary_term"),
  project_member: direct("project_member"),
  system_user_link: via("system_user_link", "system_id", "system"),
  connection_user_link: via("connection_user_link", "connection_id", "connection"),
  field_rule: via("field_rule", "mapping_id", "data_mapping"),
  endpoint_env_overlay: via("endpoint_env_overlay", "endpoint_id", "endpoint"),
  connection_env_overlay: via("connection_env_overlay", "connection_id", "connection"),
  flow_connection: via("flow_connection", "flow_id", "flow"),
  flow_mapping: via("flow_mapping", "flow_id", "flow"),
  flow_implementation: via("flow_implementation", "flow_id", "flow"),
  firewall_rule_connection: via("firewall_rule_connection", "firewall_rule_id", "firewall_rule"),
  firewall_rule_flow: via("firewall_rule_flow", "firewall_rule_id", "firewall_rule"),
} satisfies Record<string, ScopeDef>;

export type ScopedTable = keyof typeof PROJECT_SCOPE;

interface ScopeRow {
  project_id: number;
  archived_at_UTC: Date | null;
}

export async function lookupScope(
  q: Queryable,
  table: ScopedTable,
  id: number,
): Promise<{ projectId: number; archived: boolean } | null> {
  const def = PROJECT_SCOPE[table];
  if (!def) throw new Error(`no project scope for table ${table}`);
  const rows = await q.query<ScopeRow>(def.sql, [id]);
  const r = rows[0];
  if (!r || r.project_id == null) return null;
  return { projectId: Number(r.project_id), archived: r.archived_at_UTC != null };
}

// Is the user on the project's People list? "member" = active membership,
// "former" = was a member (old links still resolve), null = never.
export async function memberStatus(
  q: Queryable, projectId: number, userId: number,
): Promise<"member" | "former" | null> {
  const rows = await q.query(
    `SELECT bool_or(archived_at_UTC IS NULL) AS active FROM project_member WHERE project_id = ? AND user_id = ?`,
    [projectId, userId],
  );
  const a = rows[0]?.active;
  if (a == null) return null;
  return a ? "member" : "former";
}

// FK guard for user_id inputs of per-project people links: the user must be
// an active member of the project and not archived. Anything else is 422.
export async function assertMember(
  conn: Queryable, userId: number, projectId: number, opts: { field?: string } = {},
): Promise<void> {
  const field = opts.field ?? "user_id";
  const rows = await conn.query(
    `SELECT u.archived_at_UTC FROM project_member m JOIN app_user u ON u.id = m.user_id
      WHERE m.project_id = ? AND m.user_id = ? AND m.archived_at_UTC IS NULL LIMIT 1`,
    [projectId, userId],
  );
  if (!rows[0]) throw new ValidationError(`${field} must reference a member of this project (People)`, { field, id: userId });
  if (rows[0].archived_at_UTC != null) throw new ValidationError(`${field} references an archived user`, { field, id: userId });
}

// FK input guard: `id` must be an existing, non-archived row of `table` in
// `projectId`. Anything else (missing, other project, archived) is a 422 so
// callers cannot probe for the existence of rows in other projects.
export async function assertSameProject(
  conn: Queryable,
  table: ScopedTable | "member",
  id: number | null | undefined,
  projectId: number,
  opts: { allowArchived?: boolean; field?: string } = {},
): Promise<void> {
  if (id == null) return;
  const field = opts.field ?? `${table}_id`;
  // Users are not project-scoped: a people link needs an active membership.
  if (table === "member") return assertMember(conn, Number(id), projectId, { field });
  const s = await lookupScope(conn, table, Number(id));
  if (!s || s.projectId !== projectId) {
    throw new ValidationError(`${field} must reference a ${table} in this project`, { field, id });
  }
  if (s.archived && !opts.allowArchived) {
    throw new ValidationError(`${field} references an archived ${table}`, { field, id });
  }
}

// Why a project is locked for design edits, or null when it is not:
// a manual lock (admin / integration_manager) wins over the approved status.
export type ProjectLockState = "admin" | "integration_manager" | "approved" | null;
export function projectLockState(row: Record<string, unknown>): ProjectLockState {
  if (row.lock_level === "admin" || row.lock_level === "integration_manager") return row.lock_level;
  if (row.status === "approved") return "approved";
  return null;
}
export function lockedMessage(state: Exclude<ProjectLockState, null>): string {
  if (state === "approved") return "project is approved and locked; move it back to draft or in_review to edit";
  return state === "admin" ? "project is locked by an admin" : "project is locked by an integration manager";
}

// Writes into an archived project (or under an archived parent such as a
// system) are rejected with 409. So are design edits in a locked or approved
// project, unless `allowLocked` (access management, e.g. project roles).
//
// FOR SHARE: callers run this inside their write transaction, so the project
// row stays share-locked until that transaction ends. A concurrent archive,
// lock or approve (UPDATE project) waits for the write to commit, and a write
// started after such an UPDATE sees its result, so no write slips into a
// project that was locked or archived in the meantime. Outside a transaction
// (a few pre-checks pass the pool) the lock lasts for the statement only.
// Callers must not UPDATE the project row later in the same transaction after
// this check (two such writers would deadlock upgrading their share locks).
export async function assertProjectWritable(
  conn: Queryable, projectId: number, opts: { allowLocked?: boolean } = {},
): Promise<void> {
  const rows = await conn.query(
    "SELECT archived_at_UTC, status, lock_level FROM project WHERE id = ? FOR SHARE",
    [projectId],
  );
  const r = rows[0];
  if (!r) throw new NotFoundError(`project #${projectId} not found`);
  if (r.archived_at_UTC != null) throw new ConflictError("project is archived");
  if (opts.allowLocked) return;
  const lock = projectLockState(r);
  if (lock) throw new ConflictError(lockedMessage(lock), { lockState: lock });
}

export async function assertParentWritable(conn: Queryable, table: ScopedTable, id: number): Promise<number> {
  const s = await lookupScope(conn, table, id);
  if (!s) throw new NotFoundError(`${table} #${id} not found`);
  if (s.archived) throw new ConflictError(`${table} is archived`);
  await assertProjectWritable(conn, s.projectId);
  return s.projectId;
}
