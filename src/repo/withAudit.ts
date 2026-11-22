// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { Connection, PoolConnection, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../db/client.ts";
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
// 6. INSERT into outbox_event (optional, when topic is provided)
// 7. commit
// If anything throws, the entire transaction rolls back — audit and the mutation
// are atomic.

// Mirrors the audit_entry.action ENUM.
export type Action =
  | "create" | "update" | "archive" | "restore" | "redact" | "run" | "reprocess" | "login" | "logout"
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
  outbox?: { topic: string; payload: Record<string, unknown> };
  run: (conn: PoolConnection) => Promise<T>;
}

const QUOTABLE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function loadRow(
  conn: Connection,
  table: string,
  id: number | null | undefined,
  forUpdate = false,
): Promise<Record<string, unknown> | null> {
  if (id == null) return null;
  if (!QUOTABLE_IDENT.test(table)) throw new Error(`unsafe table identifier: ${table}`);
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT * FROM \`${table}\` WHERE id = ?${forUpdate ? " FOR UPDATE" : ""}`,
    [id],
  );
  const row = (rows[0] as Record<string, unknown>) ?? null;
  // Secrets never reach the audit trail.
  if (row) for (const col of SECRET_COLUMNS[table] ?? []) delete row[col];
  return row;
}

const SECRET_COLUMNS: Record<string, string[]> = { app_user: ["password_hash"] };

// Driver errors that mean "the input was not acceptable" → 422 with a generic
// code (the raw sqlMessage is logged, never returned).
const DATA_ERRORS: Record<string, string> = {
  ER_NO_REFERENCED_ROW: "invalid_reference",
  ER_NO_REFERENCED_ROW_2: "invalid_reference",
  ER_BAD_NULL_ERROR: "required_field_null",
  ER_DATA_TOO_LONG: "value_too_long",
  ER_TRUNCATED_WRONG_VALUE: "invalid_value",
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: "invalid_value",
  WARN_DATA_TRUNCATED: "invalid_value",
  ER_WARN_DATA_OUT_OF_RANGE: "value_out_of_range",
  ER_INVALID_JSON_TEXT: "invalid_json",
  ER_CONSTRAINT_FAILED: "constraint_violation",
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

async function insertAuditEntry(conn: Pick<Connection, "query">, e: {
  actor: Actor; entityType: string; entityId: number | null; action: Action; projectId: number | null;
  requestId?: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}): Promise<void> {
  await conn.query(
    `INSERT INTO audit_entry (actor_user_id, actor_label, project_id, entity_type, entity_id, action, before_json, after_json, request_id, occurred_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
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
export async function auditSideEffect(conn: PoolConnection, e: {
  actor: Actor; entityType: string; table: string; entityId: number; action: Action;
  projectId: number | null; requestId?: string | null; before?: Record<string, unknown> | null;
}): Promise<void> {
  const after = await loadRow(conn, e.table, e.entityId);
  await insertAuditEntry(conn, {
    actor: e.actor, entityType: e.entityType, entityId: e.entityId, action: e.action,
    projectId: e.projectId, requestId: e.requestId, before: e.before ?? null, after,
  });
}

export async function withAudit<T>(w: AuditedWrite<T>): Promise<T> {
  const conn = await rawPool.getConnection();
  try {
    await conn.beginTransaction();
    const before = w.table ? await loadRow(conn, w.table, w.entityId ?? null, true) : null;
    let result: T;
    try {
      result = await w.run(conn);
    } catch (err) {
      const e = err as { code?: string; sqlMessage?: string };
      if (e?.code === "ER_DUP_ENTRY") {
        // Never echo sqlMessage (leaks index names and values); log it instead.
        log.warn("uniqueness violation", { entity: w.entityType, sqlMessage: e.sqlMessage });
        throw new ConflictError("uniqueness_violation", { entityType: w.entityType });
      }
      if (e?.code && DATA_ERRORS[e.code]) {
        log.warn("rejected write", { entity: w.entityType, code: e.code, sqlMessage: e.sqlMessage });
        throw new ValidationError(DATA_ERRORS[e.code]!, { entityType: w.entityType });
      }
      throw err;
    }
    // Determine entityId for after-load: prefer w.entityId; if undefined and run() returned a number-like id, use it.
    let entityId = w.entityId ?? null;
    if (entityId == null && typeof result === "object" && result !== null && "id" in (result as Record<string, unknown>)) {
      const candidate = (result as { id?: unknown }).id;
      if (typeof candidate === "number") entityId = candidate;
    }
    const after = w.table ? await loadRow(conn, w.table, entityId) : null;

    await insertAuditEntry(conn, {
      actor: w.actor, entityType: w.entityType, entityId, action: w.action,
      projectId: deriveProjectId(w, entityId, before, after), requestId: w.requestId, before, after,
    });

    if (w.outbox) {
      await conn.query(
        `INSERT INTO outbox_event (topic, payload_json, created_at_UTC) VALUES (?, ?, UTC_TIMESTAMP(6))`,
        [w.outbox.topic, jsonOrNull(w.outbox.payload)],
      );
    }

    await conn.commit();
    log.debug("audited write", { entity: w.entityType, action: w.action, id: entityId });
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* swallow */ }
    throw err;
  } finally {
    conn.release();
  }
}
