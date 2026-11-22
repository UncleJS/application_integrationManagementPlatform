// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { type Queryable, sqlState, transaction } from "../db/client.ts";
import { ConflictError, ValidationError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { type Actor, actorLabel } from "./context.ts";

// Single chokepoint for mutations. Every write goes through here. The pattern:
// 1. open a transaction
// 2. SELECT ... FOR UPDATE the row "before" (if entityId is known), so the
//    snapshot can't drift from what the mutation actually changed
// 3. run the caller-supplied mutation
// 4. SELECT the row "after"
// 5. INSERT into audit_entry (before/after JSON, actor, action)
// 6. commit
// If anything throws, the entire transaction rolls back — audit and the mutation
// are atomic. Note that in PostgreSQL a failed statement aborts the whole
// transaction, so `run` must not catch a database error and carry on.

// The actions written today (the audit_entry.action CHECK constraint allows
// exactly these).
export type Action =
  | "create" | "update" | "archive" | "restore" | "redact" | "login" | "logout"
  | "password_reset" | "lock" | "unlock";

export interface AuditedWrite<T> {
  actor: Actor;
  entityType: string;
  entityId?: number | null;     // known up-front for update/archive/restore; null for create
  action: Action;
  table?: string;               // physical table name; if set, before/after are auto-loaded
  // Owning project (audit_entry.project_id). When omitted it is derived from
  // the before/after row's project_id column (or the id itself for projects).
  projectId?: number | null;
  requestId?: string | null;
  run: (tx: Queryable) => Promise<T>;
}

const QUOTABLE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function loadRow(
  tx: Queryable,
  table: string,
  id: number | null | undefined,
  forUpdate = false,
): Promise<Record<string, unknown> | null> {
  if (id == null) return null;
  if (!QUOTABLE_IDENT.test(table)) throw new Error(`unsafe table identifier: ${table}`);
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT * FROM "${table}" WHERE id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [id],
  );
  const row = rows[0] ?? null;
  // Secrets never reach the audit trail.
  if (row) for (const col of SECRET_COLUMNS[table] ?? []) delete row[col];
  return row;
}

const SECRET_COLUMNS: Record<string, string[]> = { app_user: ["password_hash"], api_token: ["token_sha256"] };

// SQLSTATEs that mean "the input was not acceptable" → 422 with a generic
// code (the raw server message is logged, never returned).
const DATA_ERRORS: Record<string, string> = {
  "23503": "invalid_reference",
  "23502": "required_field_null",
  "22001": "value_too_long",
  "22P02": "invalid_value",
  "22007": "invalid_value",
  "22008": "invalid_value",
  "22003": "value_out_of_range",
  "23514": "constraint_violation",
};

function truncRequestId(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = String(v).slice(0, 36);
  return /^[A-Za-z0-9._:-]+$/.test(s) ? s : null;
}

function deriveProjectId(
  w: { projectId?: number | null; entityType: string },
  entityId: number | null,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): number | null {
  if (w.projectId != null) return w.projectId;
  if (w.entityType === "project") return entityId;
  const v = after?.project_id ?? before?.project_id;
  return v == null ? null : Number(v);
}

function jsonOrNull(v: unknown): string | null {
  if (v == null) return null;
  return JSON.stringify(v, (_k, val) => {
    if (val instanceof Date) return val.toISOString();
    if (typeof val === "bigint") return val.toString();
    return val;
  });
}

async function insertAuditEntry(tx: Queryable, e: {
  actor: Actor; entityType: string; entityId: number | null; action: Action; projectId: number | null;
  requestId?: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}): Promise<void> {
  // before_json / after_json are jsonb; the values go in as JSON strings.
  await tx.exec(
    `INSERT INTO audit_entry (actor_user_id, actor_label, project_id, entity_type, entity_id, action, before_json, after_json, request_id, occurred_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, now())`,
    [
      e.actor.kind === "user" ? e.actor.userId : null,
      actorLabel(e.actor).slice(0, 255),
      e.projectId,
      e.entityType,
      e.entityId,
      e.action,
      jsonOrNull(e.before),
      jsonOrNull(e.after),
      truncRequestId(e.requestId),
    ],
  );
}

// A second audited change inside a withAudit transaction (e.g. a row created
// as a side effect). `before` is what the caller read before changing the row
// (null for a create); the after-snapshot is loaded here.
export async function auditSideEffect(tx: Queryable, e: {
  actor: Actor; entityType: string; table: string; entityId: number; action: Action;
  projectId: number | null; requestId?: string | null; before?: Record<string, unknown> | null;
}): Promise<void> {
  const after = await loadRow(tx, e.table, e.entityId);
  await insertAuditEntry(tx, {
    actor: e.actor, entityType: e.entityType, entityId: e.entityId, action: e.action,
    projectId: e.projectId, requestId: e.requestId, before: e.before ?? null, after,
  });
}

export async function withAudit<T>(w: AuditedWrite<T>): Promise<T> {
  // transaction() commits when the callback resolves and rolls back when it throws.
  const out = await transaction(async (tx) => {
    const before = w.table ? await loadRow(tx, w.table, w.entityId ?? null, true) : null;
    let result: T;
    try {
      result = await w.run(tx);
    } catch (err) {
      const state = sqlState(err);
      const e = err as { message?: string; constraint?: string };
      if (state === "23505") {
        // Never echo the server message (leaks index names and values); log it instead.
        log.warn("uniqueness violation", { entity: w.entityType, constraint: e?.constraint, message: e?.message });
        throw new ConflictError("uniqueness_violation", { entityType: w.entityType });
      }
      if (state && DATA_ERRORS[state]) {
        log.warn("rejected write", { entity: w.entityType, sqlState: state, constraint: e?.constraint, message: e?.message });
        throw new ValidationError(DATA_ERRORS[state]!, { entityType: w.entityType });
      }
      throw err;
    }
    // Determine entityId for after-load: prefer w.entityId; if undefined and run() returned a number-like id, use it.
    let entityId = w.entityId ?? null;
    if (entityId == null && typeof result === "object" && result !== null && "id" in (result as Record<string, unknown>)) {
      const candidate = (result as { id?: unknown }).id;
      if (typeof candidate === "number") entityId = candidate;
    }
    const after = w.table ? await loadRow(tx, w.table, entityId) : null;

    await insertAuditEntry(tx, {
      actor: w.actor, entityType: w.entityType, entityId, action: w.action,
      projectId: deriveProjectId(w, entityId, before, after), requestId: w.requestId, before, after,
    });
    return { result, entityId };
  });
  log.debug("audited write", { entity: w.entityType, action: w.action, id: out.entityId });
  return out.result;
}
