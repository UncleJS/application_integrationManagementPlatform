// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { Connection, Pool, RowDataPacket } from "mysql2/promise";
import { ConflictError, NotFoundError, ValidationError } from "../shared/errors.ts";

// Project scoping. Every project-scoped row resolves to exactly one owning
// project, either directly (project_id column) or through its parent. Used to
// (a) authorize by-id routes and (b) make sure FK inputs never point into a
// different project (IDOR).

type Queryable = Pick<Connection, "query"> | Pick<Pool, "query">;

interface ScopeDef {
  // SQL selecting `project_id` and `archived_at_UTC` (NULL when the table has none) for `?` = row id.
  sql: string;
}

function direct(table: string, archived = true): ScopeDef {
  return {
    sql: `SELECT t.project_id AS project_id, ${archived ? "t.archived_at_UTC" : "NULL"} AS archived_at_UTC FROM \`${table}\` t WHERE t.id = ?`,
  };
}
function via(table: string, fk: string, parent: string, archived = true): ScopeDef {
  return {
    sql: `SELECT p.project_id AS project_id, ${archived ? "t.archived_at_UTC" : "NULL"} AS archived_at_UTC
            FROM \`${table}\` t JOIN \`${parent}\` p ON p.id = t.\`${fk}\` WHERE t.id = ?`,
  };
}

export const PROJECT_SCOPE = {
  project: { sql: "SELECT t.id AS project_id, t.archived_at_UTC AS archived_at_UTC FROM project t WHERE t.id = ?" },
  environment: direct("environment"),
  person: direct("person"),
  project_person: direct("project_person"),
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
  job_queue: direct("job_queue", false),
  flow_run: direct("flow_run", false),
  record_sync_log: direct("record_sync_log", false),
  dead_letter: direct("dead_letter"),
  reconciliation_report: direct("reconciliation_report", false),
  preflight_report: direct("preflight_report", false),
  project_member: direct("project_member"),
  project_person_member: direct("project_person_member"),
  system_person: via("system_person", "system_id", "system"),
  connection_person: via("connection_person", "connection_id", "connection"),
  field_rule: via("field_rule", "mapping_id", "data_mapping"),
  endpoint_env_overlay: via("endpoint_env_overlay", "endpoint_id", "endpoint"),
  connection_env_overlay: via("connection_env_overlay", "connection_id", "connection"),
  flow_connection: via("flow_connection", "flow_id", "flow"),
  flow_mapping: via("flow_mapping", "flow_id", "flow"),
  firewall_rule_connection: via("firewall_rule_connection", "firewall_rule_id", "firewall_rule"),
  firewall_rule_flow: via("firewall_rule_flow", "firewall_rule_id", "firewall_rule"),
} satisfies Record<string, ScopeDef>;

export type ScopedTable = keyof typeof PROJECT_SCOPE;

interface ScopeRow extends RowDataPacket {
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
  const [rows] = await (q as Pool).query<ScopeRow[]>(def.sql, [id]);
  const r = rows[0];
  // A central person (scope global/client) has no owning project: it is
  // reported as missing here, so by-id authorization (authorizeRow) gives 404
  // and FK checks go through personOnProject instead.
  if (!r || r.project_id == null) return null;
  return { projectId: Number(r.project_id), archived: r.archived_at_UTC != null };
}

// How a person relates to a project:
//   "own"     - a project-scoped person owned by the project
//   "member"  - a central person (global / client) with an active membership
//   "former"  - a central person whose membership on the project was removed
//               (its historic links still resolve, new ones are refused)
//   null      - unrelated (or missing)
export interface PersonOnProject {
  relation: "own" | "member" | "former";
  scopeType: "project" | "client" | "global";
  archived: boolean;
  membershipId: number | null;
}

export async function personOnProject(
  q: Queryable, projectId: number, personId: number, opts: { forUpdate?: boolean } = {},
): Promise<PersonOnProject | null> {
  const [rows] = await (q as Pool).query<RowDataPacket[]>(
    `SELECT p.scope_type, p.project_id, p.archived_at_UTC,
            (SELECT m.id FROM project_person_member m
              WHERE m.project_id = ? AND m.person_id = p.id AND m.archived_at_UTC IS NULL
              ORDER BY m.id DESC LIMIT 1) AS membership_id,
            EXISTS (SELECT 1 FROM project_person_member m2
                     WHERE m2.project_id = ? AND m2.person_id = p.id) AS ever_member
       FROM person p WHERE p.id = ?${opts.forUpdate ? " FOR UPDATE" : ""}`,
    [projectId, projectId, personId],
  );
  const r = rows[0];
  if (!r) return null;
  const scopeType = String(r.scope_type) as PersonOnProject["scopeType"];
  const archived = r.archived_at_UTC != null;
  if (scopeType === "project") {
    return Number(r.project_id) === projectId ? { relation: "own", scopeType, archived, membershipId: null } : null;
  }
  if (r.membership_id != null) return { relation: "member", scopeType, archived, membershipId: Number(r.membership_id) };
  if (Number(r.ever_member) === 1) return { relation: "former", scopeType, archived, membershipId: null };
  return null;
}

// FK guard for person_id inputs: an own person of the project or a central
// person with an active membership. Archived people are refused (422) unless
// allowArchived.
export async function assertPersonOnProject(
  conn: Queryable, personId: number, projectId: number, opts: { allowArchived?: boolean; field?: string } = {},
): Promise<void> {
  const field = opts.field ?? "person_id";
  const s = await personOnProject(conn, projectId, personId);
  if (!s || s.relation === "former") {
    throw new ValidationError(`${field} must reference a person in this project`, { field, id: personId });
  }
  if (s.archived && !opts.allowArchived) {
    throw new ValidationError(`${field} references an archived person`, { field, id: personId });
  }
}

// FK input guard: `id` must be an existing, non-archived row of `table` in
// `projectId`. Anything else (missing, other project, archived) is a 422 so
// callers cannot probe for the existence of rows in other projects.
export async function assertSameProject(
  conn: Queryable,
  table: ScopedTable,
  id: number | null | undefined,
  projectId: number,
  opts: { allowArchived?: boolean; field?: string } = {},
): Promise<void> {
  if (id == null) return;
  const field = opts.field ?? `${table}_id`;
  // People can be shared: own rows and central members both count.
  if (table === "person") return assertPersonOnProject(conn, Number(id), projectId, { ...opts, field });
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
// project, unless `allowLocked` (runs, reprocessing, access management).
export async function assertProjectWritable(
  conn: Queryable, projectId: number, opts: { allowLocked?: boolean } = {},
): Promise<void> {
  const [rows] = await (conn as Pool).query<RowDataPacket[]>(
    "SELECT archived_at_UTC, status, lock_level FROM project WHERE id = ?",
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
