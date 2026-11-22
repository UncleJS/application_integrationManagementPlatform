// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Observe linked workflows: refresh a flow implementation's cached workflow
// state and execution observations from its engine.
//
// What is written:
//   - flow_implementation workflow_* and last_sync_* columns (cache),
//   - execution_observation rows (cache; only the newest KEEP_PER_IMPL are kept),
//   - flow.verified_working_at_UTC when a newer successful run is observed.
//     That one is a change to a design row, so it is audited (action update).
//   - flow_drift (cache) via the drift check after a successful sync (Phase 3).
// Cache writes are not audited: they are the engine's data, not IMP's.
//
// A failed sync never throws to the caller: it is recorded in last_sync_ok /
// last_sync_message and returned. Those messages are shown to project
// viewers, so they use AdapterError.publicMessage (no configuration details).
import { db, type Queryable, type Row } from "../db/client.ts";
import { log } from "../shared/log.ts";
import type { Actor } from "../repo/context.ts";
import { auditSideEffect } from "../repo/withAudit.ts";
import { AdapterError, adapterFor, type ExecutionSummary } from "./execution.ts";

export const KEEP_PER_IMPL = 500;
// Runs are read newest first, PAGE_SIZE at a time, until a run older than the
// newest cached one (or MAX_PAGES pages). Cached runs still running/waiting
// that fell out of that window are re-read one by one (STALE_PER_SYNC).
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const STALE_PER_SYNC = 10;
// Failed runs whose error message is fetched per sync (one call each).
const ERROR_DETAILS_PER_SYNC = 5;

export interface SyncResult { ok: boolean; message: string; observed: number; verifiedWorkingAtUTC: string | null }

/** True when a platform admin has switched the execution adapter on. */
export async function executionAdapterEnabled(q: Pick<Queryable, "query"> = db): Promise<boolean> {
  const rows = await q.query("SELECT execution_adapter_enabled FROM platform_setting WHERE id = 1");
  return rows[0]?.execution_adapter_enabled === true;
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

async function recordFailure(implId: number, message: string): Promise<void> {
  await db.exec(
    `UPDATE flow_implementation SET last_sync_at_UTC = now(), last_sync_ok = false, last_sync_message = ? WHERE id = ?`,
    [clip(message, 500), implId],
  );
}

export async function syncImplementation(implId: number, actor: Actor): Promise<SyncResult> {
  const rows = await db.query(
    `SELECT fi.*, f.project_id, f.archived_at_UTC AS flow_archived_UTC, p.archived_at_UTC AS project_archived_UTC,
            p.client_id AS project_client_id, t.client_id AS target_client_id,
            t.engine_kind, t.base_url, t.api_key_secret_name, t.archived_at_UTC AS target_archived_UTC
       FROM flow_implementation fi
       JOIN flow f ON f.id = fi.flow_id
       JOIN project p ON p.id = f.project_id
       JOIN execution_target t ON t.id = fi.execution_target_id
      WHERE fi.id = ?`,
    [implId],
  );
  const impl: Row | undefined = rows[0];
  if (!impl) return { ok: false, message: "link not found", observed: 0, verifiedWorkingAtUTC: null };
  const refuse = async (message: string): Promise<SyncResult> => {
    await recordFailure(implId, message);
    return { ok: false, message, observed: 0, verifiedWorkingAtUTC: null };
  };
  // Archived design is read-only: no sync, and above all no verified_working change.
  if (impl.flow_archived_UTC != null || impl.project_archived_UTC != null) return refuse("the flow or its project is archived");
  if (impl.target_archived_UTC != null) return refuse("the execution target is archived");
  // The target's client restriction may have changed after linking.
  if (impl.target_client_id != null && Number(impl.target_client_id) !== Number(impl.project_client_id)) {
    return refuse("the execution target is no longer available to this project");
  }

  const wid = String(impl.external_workflow_id);
  const newestCached = (await db.query(
    "SELECT MAX(started_at_UTC) AS at FROM execution_observation WHERE flow_implementation_id = ?", [implId],
  ))[0]?.at as Date | null | undefined;
  let adapter;
  let wf;
  const execs: ExecutionSummary[] = [];
  try {
    adapter = adapterFor(impl as any);
    wf = await adapter.getWorkflow(wid);
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await adapter.listExecutions(wid, { limit: PAGE_SIZE, cursor });
      execs.push(...page.items);
      const reachedCache = newestCached != null && page.items.some(
        (e) => e.startedAtUTC != null && new Date(e.startedAtUTC).getTime() <= newestCached.getTime());
      if (!page.nextCursor || reachedCache) break;
      cursor = page.nextCursor;
    }
    // Cached runs still in progress that were not in the window above.
    const seen = new Set(execs.map((e) => e.id));
    const stale = await db.query<{ external_execution_id: string }>(
      `SELECT external_execution_id FROM execution_observation
        WHERE flow_implementation_id = ? AND status IN ('running', 'waiting')
        ORDER BY started_at_UTC DESC NULLS LAST LIMIT ${STALE_PER_SYNC * 2}`,
      [implId],
    );
    let n = 0;
    for (const r of stale) {
      if (seen.has(r.external_execution_id) || n >= STALE_PER_SYNC) continue;
      n++;
      const e = await adapter.getExecution(r.external_execution_id);
      // Gone from the engine (pruned): its last state is no longer known.
      execs.push(e ?? { id: r.external_execution_id, status: "unknown", mode: null, startedAtUTC: null, finishedAtUTC: null, errorSummary: null });
    }
  } catch (e) {
    const message = e instanceof AdapterError ? e.publicMessage : "sync failed";
    if (!(e instanceof AdapterError)) log.warn("execution sync failed", { implId, message: (e as Error)?.message });
    return refuse(message);
  }

  // Error details only for failed runs we have no message for yet.
  const known = await db.query<{ external_execution_id: string }>(
    `SELECT external_execution_id FROM execution_observation
      WHERE flow_implementation_id = ? AND error_summary IS NOT NULL AND external_execution_id IN (?)`,
    [implId, execs.map((e) => e.id)],
  );
  const haveMsg = new Set(known.map((k) => k.external_execution_id));
  let fetched = 0;
  for (const e of execs) {
    if (e.status !== "error" || haveMsg.has(e.id) || fetched >= ERROR_DETAILS_PER_SYNC) continue;
    fetched++;
    e.errorSummary = await adapter.executionError(e.id).catch(() => null);
  }

  await db.transaction(async (tx) => {
    await tx.exec(
      `UPDATE flow_implementation
          SET workflow_name = ?, workflow_active = ?, workflow_updated_at_UTC = ?, external_url = ?,
              last_sync_at_UTC = now(), last_sync_ok = true, last_sync_message = NULL
        WHERE id = ?`,
      [clip(wf.name, 255), wf.active, wf.updatedAtUTC, clip(wf.url, 1000), implId],
    );
    for (const e of execs) {
      await tx.exec(
        `INSERT INTO execution_observation
           (flow_implementation_id, external_execution_id, status, mode, started_at_UTC, finished_at_UTC, error_summary, observed_at_UTC)
         VALUES (?, ?, ?, ?, ?, ?, ?, now())
         ON CONFLICT (flow_implementation_id, external_execution_id) DO UPDATE
           SET status = EXCLUDED.status, mode = COALESCE(EXCLUDED.mode, execution_observation.mode),
               started_at_UTC = COALESCE(EXCLUDED.started_at_UTC, execution_observation.started_at_UTC),
               finished_at_UTC = COALESCE(EXCLUDED.finished_at_UTC, execution_observation.finished_at_UTC),
               error_summary = COALESCE(EXCLUDED.error_summary, execution_observation.error_summary),
               observed_at_UTC = now()`,
        [implId, clip(e.id, 128), e.status, e.mode, e.startedAtUTC, e.finishedAtUTC, e.errorSummary ? clip(e.errorSummary, 1000) : null],
      );
    }
    // Cache retention: keep the newest KEEP_PER_IMPL observations.
    await tx.exec(
      `DELETE FROM execution_observation o
        WHERE o.flow_implementation_id = ?
          AND o.id NOT IN (SELECT k.id FROM execution_observation k WHERE k.flow_implementation_id = ?
                            ORDER BY k.started_at_UTC DESC NULLS LAST, k.id DESC LIMIT ${KEEP_PER_IMPL})`,
      [implId, implId],
    );
  });

  const verified = await markVerifiedWorking(Number(impl.flow_id), Number(impl.project_id), actor);
  // Phase 3: refresh this link's drift check (no-op unless drift is on; never fails the sync).
  // Loaded lazily: src/drift/run.ts imports this module.
  await import("../drift/run.ts").then((m) => m.checkAfterSync(implId, actor)).catch(() => {});
  return { ok: true, message: `observed ${execs.length} execution(s)`, observed: execs.length, verifiedWorkingAtUTC: verified };
}

/**
 * Set flow.verified_working_at_UTC to the finish time of the newest successful
 * observed run across the flow's active links, when that is newer than the
 * stored value. Audited. Works on locked projects: it is evidence, not design.
 */
export async function markVerifiedWorking(flowId: number, projectId: number, actor: Actor): Promise<string | null> {
  return db.transaction(async (tx) => {
    const before = (await tx.query("SELECT * FROM flow WHERE id = ? FOR UPDATE", [flowId]))[0];
    if (!before || before.archived_at_UTC != null) return null;
    const best = (await tx.query(
      `SELECT MAX(o.finished_at_UTC) AS at FROM execution_observation o
         JOIN flow_implementation fi ON fi.id = o.flow_implementation_id
         JOIN execution_target t ON t.id = fi.execution_target_id AND t.archived_at_UTC IS NULL
        WHERE fi.flow_id = ? AND fi.archived_at_UTC IS NULL AND o.status = 'success'`,
      [flowId],
    ))[0]?.at as Date | null | undefined;
    const cur = before.verified_working_at_UTC as Date | null;
    if (!best || (cur && cur.getTime() >= best.getTime())) return cur ? cur.toISOString() : null;
    await tx.exec("UPDATE flow SET verified_working_at_UTC = ?, verified_working_by = NULL WHERE id = ?", [best.toISOString(), flowId]);
    await auditSideEffect(tx, { actor, entityType: "flow", table: "flow", entityId: flowId, action: "update", projectId, before });
    return best.toISOString();
  });
}

// ── Background sync ─────────────────────────────────────────────────────────

const SYNC_ACTOR: Actor = { kind: "system", label: "execution-sync" };
let running = false;

/** Sync every active link on an active target. Skipped while the adapter is off or a run is in progress. */
export async function syncAll(): Promise<{ synced: number; failed: number } | null> {
  if (running) return null;
  running = true;
  try {
    if (!(await executionAdapterEnabled())) return null;
    const rows = await db.query<{ id: number }>(
      `SELECT fi.id FROM flow_implementation fi
         JOIN execution_target t ON t.id = fi.execution_target_id AND t.archived_at_UTC IS NULL
         JOIN flow f ON f.id = fi.flow_id AND f.archived_at_UTC IS NULL
         JOIN project p ON p.id = f.project_id AND p.archived_at_UTC IS NULL
        WHERE fi.archived_at_UTC IS NULL ORDER BY fi.id`,
    );
    let synced = 0, failed = 0;
    for (const r of rows) {
      const res = await syncImplementation(Number(r.id), SYNC_ACTOR).catch((e) => {
        log.warn("execution sync crashed", { implId: r.id, message: (e as Error)?.message });
        return { ok: false } as SyncResult;
      });
      if (res.ok) synced++; else failed++;
    }
    if (rows.length) log.info("execution sync done", { synced, failed });
    return { synced, failed };
  } finally {
    running = false;
  }
}

/** Start the periodic sync (IMP_EXECUTION_SYNC_MINUTES, default 15; 0 disables). */
export function startBackgroundSync(): void {
  const minutes = Number(process.env.IMP_EXECUTION_SYNC_MINUTES ?? 15);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    log.info("execution sync: background sync disabled");
    return;
  }
  const t = setInterval(() => {
    syncAll().catch((e) => log.warn("execution sync failed", { message: (e as Error)?.message }));
  }, Math.max(1, minutes) * 60 * 1000);
  t.unref?.();
}
