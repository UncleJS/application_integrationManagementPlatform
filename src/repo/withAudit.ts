import type { Connection, PoolConnection, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../db/client.ts";
import { ConflictError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { type Actor, actorLabel } from "./context.ts";

// Single chokepoint for mutations. Every write goes through here. The pattern:
// 1. open a transaction
// 2. SELECT the row "before" (if entityId is known)
// 3. run the caller-supplied mutation
// 4. SELECT the row "after"
// 5. INSERT into audit_entry (before/after JSON, actor, action)
// 6. INSERT into outbox_event (optional, when topic is provided)
// 7. commit
// If anything throws, the entire transaction rolls back — audit and the mutation
// are atomic.

export type Action = "create" | "update" | "archive" | "restore" | "redact" | "run" | "reprocess" | "login" | "logout";

export interface AuditedWrite<T> {
  actor: Actor;
  entityType: string;
  entityId?: number | null;     // known up-front for update/archive/restore; null for create
  action: Action;
  table?: string;               // physical table name; if set, before/after are auto-loaded
  requestId?: string | null;
  outbox?: { topic: string; payload: Record<string, unknown> };
  run: (conn: PoolConnection) => Promise<T>;
}

const QUOTABLE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function loadRow(conn: Connection, table: string, id: number | null | undefined): Promise<Record<string, unknown> | null> {
  if (id == null) return null;
  if (!QUOTABLE_IDENT.test(table)) throw new Error(`unsafe table identifier: ${table}`);
  const [rows] = await conn.query<RowDataPacket[]>(`SELECT * FROM \`${table}\` WHERE id = ?`, [id]);
  return (rows[0] as Record<string, unknown>) ?? null;
}

function jsonOrNull(v: unknown): string | null {
  if (v == null) return null;
  return JSON.stringify(v, (_k, val) => {
    if (val instanceof Date) return val.toISOString();
    if (typeof val === "bigint") return val.toString();
    return val;
  });
}

export async function withAudit<T>(w: AuditedWrite<T>): Promise<T> {
  const conn = await rawPool.getConnection();
  try {
    await conn.beginTransaction();
    const before = w.table ? await loadRow(conn, w.table, w.entityId ?? null) : null;
    let result: T;
    try {
      result = await w.run(conn);
    } catch (err) {
      const e = err as { code?: string; sqlMessage?: string };
      if (e?.code === "ER_DUP_ENTRY") {
        await conn.rollback();
        throw new ConflictError(`uniqueness violation: ${e.sqlMessage ?? "duplicate"}`);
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

    await conn.query(
      `INSERT INTO audit_entry (actor_user_id, actor_label, entity_type, entity_id, action, before_json, after_json, request_id, occurred_at_UTC)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
      [
        w.actor.kind === "user" ? w.actor.userId : null,
        actorLabel(w.actor),
        w.entityType,
        entityId,
        w.action,
        jsonOrNull(before),
        jsonOrNull(after),
        w.requestId ?? null,
      ],
    );

    if (w.outbox) {
      await conn.query(
        `INSERT INTO outbox_event (topic, payload_json) VALUES (?, ?)`,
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
