// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { Connection } from "mysql2/promise";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { log } from "../shared/log.ts";
import { ConflictError, NotFoundError } from "../shared/errors.ts";
import { computeIdempotencyKey, payloadFingerprint } from "./idempotency.ts";
import { buildTransformForMapping, parseJsonIfString, type BuiltTransform } from "./transform.ts";
import { connectorFor } from "./connectors/registry.ts";
import type { Connector, ConnectorContext, LoadResult, ResolvedConfig, SourceRecord } from "./types.ts";
import { resolveCredentialForFlowEndpoint, resolveEndpointForEnv } from "./resolve.ts";
import { reconcile, type RunCounts } from "./reconcile.ts";
import { assertFlowReady } from "../validate/readiness.ts";

// One generic flow lifecycle that runs any flow defined in the DB.
//   claim job → preflight → validate config (fail fast) → for each mapping:
//     extract via source connector (or, for a dead-letter reprocess, the one
//     stored record) → transform → claim record (idempotency) → load via
//     target connector → record_sync_log / dead_letter → reconcile → finish.
//
// Job ownership: a job is executed only by the runner whose id is in
// job_queue.worker_id while status='running'. Workers claim with an atomic
// UPDATE ... WHERE status='ready'; inline jobs are inserted already running
// with worker_id='inline' and are taken over by runFlowInline with a unique
// owner token. The runner heartbeats; the worker reaper recovers jobs whose
// lease expired (see reapExpiredJobs).

export type TriggerSource = "schedule" | "webhook" | "manual" | "reprocess" | "dependency";

export const INLINE_WORKER_ID = "inline";

function envInt(name: string, dflt: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
}

// Max executions of one job (first run + retries) for run-level failures.
export const MAX_JOB_ATTEMPTS = envInt("IMP_WORKER_MAX_ATTEMPTS", 3);
export const RETRY_BASE_SECONDS = 30;
export const RETRY_MAX_SECONDS = 15 * 60;
export function leaseSeconds(): number { return envInt("IMP_WORKER_LEASE_SECONDS", 300); }

export function retryDelaySeconds(attempt: number): number {
  return Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** Math.max(0, attempt - 1));
}

export interface EnqueueArgs {
  projectId: number; flowId: number; environmentId: number;
  triggerSource: TriggerSource;
  payload: unknown | null;
  // true → inserted as status='running', worker_id='inline' so no worker can
  // claim it; the caller must then call runFlowInline(id) (after commit).
  inline?: boolean;
  deadLetterId?: number;
  // Defaults to the DB clock (UTC_TIMESTAMP(6)).
  notBeforeUTC?: Date;
}

export async function enqueueFlow(conn: Connection, args: EnqueueArgs): Promise<{ id: number }> {
  const inline = args.inline === true;
  const payloadJson = args.payload != null ? JSON.stringify(args.payload) : null;
  const notBeforeSql = args.notBeforeUTC ? "?" : "UTC_TIMESTAMP(6)";
  const params: unknown[] = [
    args.projectId, args.flowId, args.environmentId, args.triggerSource, payloadJson, args.deadLetterId ?? null,
  ];
  if (args.notBeforeUTC) params.push(args.notBeforeUTC);
  const [res] = inline
    ? await conn.query<ResultSetHeader>(
      `INSERT INTO job_queue (project_id, flow_id, environment_id, trigger_source, payload_json, dead_letter_id,
                              not_before_UTC, status, worker_id, picked_up_at_UTC, heartbeat_at_UTC, attempt, created_at_UTC)
       VALUES (?, ?, ?, ?, ?, ?, ${notBeforeSql}, 'running', '${INLINE_WORKER_ID}', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), 1, UTC_TIMESTAMP(6))`,
      params,
    )
    : await conn.query<ResultSetHeader>(
      `INSERT INTO job_queue (project_id, flow_id, environment_id, trigger_source, payload_json, dead_letter_id,
                              not_before_UTC, status, created_at_UTC)
       VALUES (?, ?, ?, ?, ?, ?, ${notBeforeSql}, 'ready', UTC_TIMESTAMP(6))`,
      params,
    );
  return { id: res.insertId };
}

// Scheduler enqueue with dedupe: no job if a ready/running job already exists
// for this flow+environment, and at most one job per schedule slot (UNIQUE
// job_queue.schedule_slot) even with several workers. Returns null if deduped.
export async function enqueueScheduled(
  conn: Connection,
  args: { projectId: number; flowId: number; environmentId: number; slot: string },
): Promise<{ id: number } | null> {
  try {
    const [res] = await conn.query<ResultSetHeader>(
      `INSERT INTO job_queue (project_id, flow_id, environment_id, trigger_source, schedule_slot, payload_json,
                              status, not_before_UTC, created_at_UTC)
       SELECT ?, ?, ?, 'schedule', ?, NULL, 'ready', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6) FROM DUAL
        WHERE NOT EXISTS (SELECT 1 FROM job_queue
                           WHERE flow_id = ? AND environment_id = ? AND status IN ('ready','running'))`,
      [args.projectId, args.flowId, args.environmentId, args.slot, args.flowId, args.environmentId],
    );
    if (res.affectedRows !== 1) return null;
    return { id: res.insertId };
  } catch (e) {
    if ((e as { code?: string }).code === "ER_DUP_ENTRY") return null;
    throw e;
  }
}

// Take one ready job atomically. Returns null if none.
export async function takeNextJob(workerId: string): Promise<{ id: number } | null> {
  const conn = await rawPool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM job_queue
        WHERE status = 'ready' AND not_before_UTC <= UTC_TIMESTAMP(6)
        ORDER BY not_before_UTC, id
        LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows[0]) { await conn.rollback(); return null; }
    const id = rows[0].id as number;
    const [res] = await conn.query<ResultSetHeader>(
      `UPDATE job_queue
          SET status = 'running', worker_id = ?, picked_up_at_UTC = UTC_TIMESTAMP(6),
              heartbeat_at_UTC = UTC_TIMESTAMP(6), attempt = attempt + 1
        WHERE id = ? AND status = 'ready'`,
      [workerId, id],
    );
    if (res.affectedRows !== 1) { await conn.rollback(); return null; }
    await conn.commit();
    return { id };
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

interface JobRow extends RowDataPacket {
  id: number; project_id: number; flow_id: number; environment_id: number;
  status: string; worker_id: string | null; attempt: number;
  trigger_source: TriggerSource;
  payload_json: unknown;
  dead_letter_id: number | null;
}

function isInlineOwner(ownerId: string): boolean {
  return ownerId === INLINE_WORKER_ID || ownerId.startsWith(`${INLINE_WORKER_ID}:`);
}

// Runs a job created with enqueueFlow({ inline: true }). The job must still be
// status='running' with worker_id='inline'; it is atomically re-owned with a
// unique token so a second call (or anything else) cannot run it again.
export async function runFlowInline(jobId: number): Promise<number> {
  const owner = `${INLINE_WORKER_ID}:${hostname().slice(0, 24)}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const [res] = await rawPool.query<ResultSetHeader>(
    `UPDATE job_queue SET worker_id = ?, heartbeat_at_UTC = UTC_TIMESTAMP(6)
      WHERE id = ? AND status = 'running' AND worker_id = ?`,
    [owner, jobId, INLINE_WORKER_ID],
  );
  if (res.affectedRows !== 1) {
    throw new ConflictError(`job #${jobId} is not an inline job awaiting execution`);
  }
  return runJobById(jobId, owner);
}

// ───────────────────────────── lease / heartbeat ────────────────────────────

class LeaseLostError extends Error {
  constructor(jobId: number) { super(`lease on job #${jobId} lost (reclaimed by reaper)`); }
}

interface Lease {
  lost: boolean;
  assertHeld(): void;
  stop(): void;
}

function startHeartbeat(jobId: number, ownerId: string): Lease {
  const everyMs = Math.max(5_000, Math.floor((leaseSeconds() * 1000) / 3));
  const lease: Lease = {
    lost: false,
    assertHeld() { if (lease.lost) throw new LeaseLostError(jobId); },
    stop() { clearInterval(timer); },
  };
  const timer = setInterval(() => {
    rawPool.query<ResultSetHeader>(
      `UPDATE job_queue SET heartbeat_at_UTC = UTC_TIMESTAMP(6)
        WHERE id = ? AND worker_id = ? AND status = 'running'`,
      [jobId, ownerId],
    ).then(([r]) => {
      if (r.affectedRows === 0) lease.lost = true;
    }).catch((e) => log.warn("heartbeat failed", { jobId, err: (e as Error).message }));
  }, everyMs);
  (timer as { unref?: () => void }).unref?.();
  return lease;
}

// Executes a job owned by `ownerId`. Refuses (ConflictError) when the job is
// not running under that owner. Any unexpected error marks the flow_run and
// the job failed (with retry/backoff for worker-owned jobs).
export async function runJobById(jobId: number, ownerId: string): Promise<number> {
  const [jobRows] = await rawPool.query<JobRow[]>("SELECT * FROM job_queue WHERE id = ?", [jobId]);
  const job = jobRows[0];
  if (!job) throw new NotFoundError(`job #${jobId}`);
  if (job.status !== "running" || job.worker_id !== ownerId) {
    throw new ConflictError(`job #${jobId} is not owned by this runner`);
  }
  job.payload_json = parseJsonIfString(job.payload_json);

  const lease = startHeartbeat(jobId, ownerId);
  let runId: number | null = null;
  try {
    const [res] = await rawPool.query<ResultSetHeader>(
      `INSERT INTO flow_run (job_id, project_id, flow_id, environment_id, trigger_source, status, started_at_UTC)
       VALUES (?, ?, ?, ?, ?, 'running', UTC_TIMESTAMP(6))`,
      [job.id, job.project_id, job.flow_id, job.environment_id, job.trigger_source],
    );
    runId = res.insertId;
    await executeRun(job, runId, ownerId, lease);
    return runId;
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    if (e instanceof LeaseLostError || lease.lost) {
      log.warn("job lease lost; abandoning run", { jobId, runId });
      if (runId != null) {
        await rawPool.query(
          `UPDATE flow_run SET status = 'failed', error_summary = ?, finished_at_UTC = UTC_TIMESTAMP(6)
            WHERE id = ? AND status = 'running'`,
          ["lease lost (job reclaimed)", runId],
        ).catch(() => { /* ignore */ });
      }
      if (runId != null) return runId;
      throw e;
    }
    log.error("flow run failed unexpectedly", { jobId, runId, err: msg });
    try {
      await failRun(runId, job, ownerId, `unexpected error: ${msg}`, { retryable: true });
    } catch (e2) {
      log.error("failRun failed", { jobId, runId, err: (e2 as Error).message });
    }
    if (runId != null) return runId;
    throw e;
  } finally {
    lease.stop();
  }
}

// ───────────────────────────────── the run ──────────────────────────────────

interface PreparedMapping {
  mapping: RowDataPacket;
  transform: BuiltTransform;
  srcConnector: Connector;
  dstConnector: Connector;
  srcSystemId: number;
  dstSystemId: number;
  ctx: ConnectorContext;
}

interface DeadLetterRow extends RowDataPacket {
  id: number; mapping_id: number | null; source_pk: string | null; source_version: string | null;
  payload_json: unknown; archived_at_UTC: Date | null;
}

type RecordOutcome = "succeeded" | "skipped" | "failed";

async function executeRun(job: JobRow, runId: number, ownerId: string, lease: Lease): Promise<void> {
  // Flow must exist and be active.
  const [flowRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, archived_at_UTC FROM flow WHERE id = ?", [job.flow_id],
  );
  if (!flowRows[0] || flowRows[0].archived_at_UTC != null) {
    await failRun(runId, job, ownerId, "flow is archived or missing", { retryable: false });
    return;
  }

  try {
    await assertFlowReady(job.flow_id);
  } catch (e) {
    await failRun(runId, job, ownerId, `not ready: ${(e as Error).message}`, { retryable: false });
    return;
  }
  lease.assertHeld();

  // Step 1: preflight
  const pfStep = await stepStart(runId, 1, "preflight");
  try {
    const { runPreflight } = await import("./preflight.ts");
    const r = await runPreflight(job.project_id, job.flow_id, job.environment_id);
    if (r.status === "failed") {
      await stepFinish(pfStep, "failed", r.errors.join("; "));
      await failRun(runId, job, ownerId, `preflight failed: ${r.errors.slice(0, 3).join("; ")}`, { retryable: true });
      return;
    }
    await stepFinish(pfStep, "succeeded", `status=${r.status}`);
  } catch (e) {
    await stepFinish(pfStep, "failed", (e as Error).message);
    await failRun(runId, job, ownerId, `preflight error: ${(e as Error).message}`, { retryable: true });
    return;
  }
  lease.assertHeld();

  // Reprocess: load the dead letter this job retries.
  let dl: DeadLetterRow | null = null;
  if (job.dead_letter_id != null) {
    const [dlRows] = await rawPool.query<DeadLetterRow[]>("SELECT * FROM dead_letter WHERE id = ?", [job.dead_letter_id]);
    dl = dlRows[0] ?? null;
    if (!dl || dl.archived_at_UTC != null) {
      await failRun(runId, job, ownerId, `dead letter #${job.dead_letter_id} is missing or already archived`, { retryable: false });
      return;
    }
  }

  // Active mappings (flow link AND mapping not archived).
  const [mapRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT m.* FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
      WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL AND m.archived_at_UTC IS NULL
      ${dl?.mapping_id != null ? "AND m.id = ?" : ""}
      ORDER BY fm.ordinal, fm.id`,
    dl?.mapping_id != null ? [job.flow_id, dl.mapping_id] : [job.flow_id],
  );
  if (mapRows.length === 0) {
    await failRun(runId, job, ownerId,
      dl ? `mapping of dead letter #${dl.id} is archived or no longer bound to the flow` : "flow has no active mappings",
      { retryable: false });
    return;
  }

  // Step 2: resolve + validate every mapping's config before touching data.
  const vStep = await stepStart(runId, 2, "validate-config");
  const prepared: PreparedMapping[] = [];
  const configErrors: string[] = [];
  for (const m of mapRows) {
    const label = String(m.stable_id ?? `#${m.id}`);
    try {
      prepared.push(await prepareMapping(job, runId, m));
    } catch (e) {
      configErrors.push(`${label}: ${(e as Error).message}`);
    }
  }
  if (configErrors.length > 0) {
    await stepFinish(vStep, "failed", configErrors.join("; "));
    await failRun(runId, job, ownerId, `config invalid: ${configErrors.slice(0, 3).join("; ")}`, { retryable: false });
    return;
  }
  await stepFinish(vStep, "succeeded", `${prepared.length} mapping(s) valid`);

  // Steps 3..n+2: one per mapping.
  const totals: RunCounts = { total: 0, succeeded: 0, failed: 0, skipped: 0 };
  const mappingErrors: string[] = [];
  const dlOutcomes: RecordOutcome[] = [];
  let ordinal = 3;
  for (const p of prepared) {
    const label = String(p.mapping.stable_id ?? `#${p.mapping.id}`);
    const step = await stepStart(runId, ordinal++, `extract-transform-load:${label}`);
    const c: RunCounts = { total: 0, succeeded: 0, failed: 0, skipped: 0 };
    try {
      const records: AsyncIterable<SourceRecord> | SourceRecord[] = dl
        ? [deadLetterRecord(dl)]
        : p.srcConnector.extract(p.ctx, null);
      for await (const rec of records) {
        lease.assertHeld();
        c.total++;
        const outcome = await processRecord(job, runId, p, rec, dl);
        c[outcome]++;
        if (dl) dlOutcomes.push(outcome);
      }
      await stepFinish(step, "succeeded", `mapping ${label}: total=${c.total}, ok=${c.succeeded}, fail=${c.failed}, skip=${c.skipped}`);
    } catch (e) {
      if (e instanceof LeaseLostError) throw e;
      const msg = (e as Error).message;
      mappingErrors.push(`${label}: ${msg}`);
      await stepFinish(step, "failed", `mapping ${label} error after total=${c.total}, ok=${c.succeeded}, fail=${c.failed}, skip=${c.skipped}: ${msg}`);
      if (dl) dlOutcomes.push("failed");
    }
    totals.total += c.total; totals.succeeded += c.succeeded; totals.failed += c.failed; totals.skipped += c.skipped;
  }

  // Dead-letter reprocess: archive only when every attempt of the record
  // ended succeeded/skipped.
  if (dl) {
    const ok = dlOutcomes.length > 0 && dlOutcomes.every((o) => o === "succeeded" || o === "skipped");
    if (ok) {
      await rawPool.query(
        `UPDATE dead_letter SET archived_at_UTC = UTC_TIMESTAMP(6), reprocessed_run_id = ?, updated_at_UTC = UTC_TIMESTAMP(6)
          WHERE id = ? AND archived_at_UTC IS NULL`,
        [runId, dl.id],
      );
    } else {
      await rawPool.query(
        "UPDATE dead_letter SET reprocessed_run_id = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?",
        [runId, dl.id],
      );
    }
  }

  // Reconcile
  const recStep = await stepStart(runId, ordinal, "reconcile");
  try {
    const conn = await rawPool.getConnection();
    try {
      await reconcile(conn, { flowRunId: runId, flowId: job.flow_id, projectId: job.project_id, counts: totals });
    } finally {
      conn.release();
    }
    await stepFinish(recStep, "succeeded");
  } catch (e) {
    await stepFinish(recStep, "failed", (e as Error).message);
  }

  const anyFailure = totals.failed > 0 || mappingErrors.length > 0;
  const status = anyFailure ? (totals.succeeded > 0 ? "partial" : "failed") : "succeeded";
  const summary = mappingErrors.length ? mappingErrors.slice(0, 5).join("; ") : null;
  // A run that failed only because of run-level (mapping) errors, with no
  // record-level failures, is retried; record failures live in dead_letter.
  if (status === "failed" && mappingErrors.length > 0 && totals.failed === 0) {
    await updateRunCounts(runId, totals);
    await failRun(runId, job, ownerId, summary ?? "failed", { retryable: true });
    return;
  }

  await inTx(async (conn) => {
    await conn.query(
      `UPDATE flow_run SET status = ?, records_total = ?, records_succeeded = ?, records_failed = ?, records_skipped = ?,
              error_summary = ?, finished_at_UTC = UTC_TIMESTAMP(6)
        WHERE id = ?`,
      [status, totals.total, totals.succeeded, totals.failed, totals.skipped, summary, runId],
    );
    await conn.query(
      `UPDATE job_queue SET status = ?, last_error = ?, finished_at_UTC = UTC_TIMESTAMP(6)
        WHERE id = ? AND worker_id = ? AND status = 'running'`,
      [status === "failed" ? "failed" : "done", summary, job.id, ownerId],
    );
    await conn.query(
      `INSERT INTO outbox_event (topic, payload_json, created_at_UTC) VALUES ('flow.finished', ?, UTC_TIMESTAMP(6))`,
      [JSON.stringify({ flowRunId: runId, jobId: job.id, flowId: job.flow_id, status, counts: totals })],
    );
  });
  log.info("flow run finished", { runId, jobId: job.id, status, ...totals });
}

async function prepareMapping(job: JobRow, runId: number, m: RowDataPacket): Promise<PreparedMapping> {
  const src = await resolveEndpointForEnv(m.source_endpoint_id as number, job.environment_id);
  const dst = await resolveEndpointForEnv(m.target_endpoint_id as number, job.environment_id);
  if (dst.config.mechanism === "webhook") throw new Error("a webhook endpoint cannot be a mapping target");
  const srcEndpointId = src.endpoint.id as number;
  const dstEndpointId = dst.endpoint.id as number;
  // Same resolution as preflight (resolveCredentialForFlowEndpoint). Webhook
  // sources make no outbound call, so they need no credential.
  const srcCred = src.config.mechanism === "webhook"
    ? { envVarName: null }
    : await resolveCredentialForFlowEndpoint(job.flow_id, srcEndpointId, dstEndpointId, job.environment_id);
  const dstCred = await resolveCredentialForFlowEndpoint(job.flow_id, dstEndpointId, srcEndpointId, job.environment_id);
  const srcConfig: ResolvedConfig = { ...src.config, envVarName: srcCred.envVarName };
  const dstConfig: ResolvedConfig = { ...dst.config, envVarName: dstCred.envVarName };
  const srcConnector = connectorFor(srcConfig.mechanism);
  const dstConnector = connectorFor(dstConfig.mechanism);
  const errs: string[] = [];
  const vs = await srcConnector.validateConfig(srcConfig);
  if (!vs.ok) errs.push(...vs.errors.map((x) => `source: ${x}`));
  const vd = await dstConnector.validateConfig(dstConfig);
  if (!vd.ok) errs.push(...vd.errors.map((x) => `target: ${x}`));
  if (errs.length) throw new Error(errs.join("; "));
  const transform = await buildTransformForMapping(m.id as number);
  return {
    mapping: m, transform, srcConnector, dstConnector,
    srcSystemId: src.systemId, dstSystemId: dst.systemId,
    ctx: {
      projectId: job.project_id, flowId: job.flow_id, environmentId: job.environment_id,
      endpointId: srcEndpointId, mappingId: m.id as number, jobId: job.id, flowRunId: runId,
      payload: job.payload_json ?? null,
      source: srcConfig, target: dstConfig,
    },
  };
}

function deadLetterRecord(dl: DeadLetterRow): SourceRecord {
  const payload = parseJsonIfString<Record<string, unknown>>(dl.payload_json);
  const isObj = payload != null && typeof payload === "object" && !Array.isArray(payload);
  return {
    sourcePk: dl.source_pk ?? "",
    payload: isObj ? payload : { value: payload },
    version: dl.source_version ?? null,
    error: !isObj ? "stored payload is not an object" : (dl.source_pk ? null : "dead letter has no source primary key"),
  };
}

async function processRecord(
  job: JobRow, runId: number, p: PreparedMapping, rec: SourceRecord, dl: DeadLetterRow | null,
): Promise<RecordOutcome> {
  const keyPk = rec.sourcePk || `#payload:${payloadFingerprint(rec.payload)}`;
  const idempotencyKey = computeIdempotencyKey({
    flowId: job.flow_id, environmentId: job.environment_id, mappingId: p.ctx.mappingId,
    targetEndpointId: p.ctx.target.rawEndpoint.id as number, sourceSystemId: p.srcSystemId,
    sourcePk: keyPk, sourceVersion: rec.version,
  });
  const dlBase = {
    job, runId, mappingId: p.ctx.mappingId, sourcePk: rec.sourcePk || null, sourceVersion: rec.version ?? null,
    payload: rec.payload, idempotencyKey, reprocessOf: dl?.id ?? null,
  };

  if (rec.error) {
    await deadLetter({ ...dlBase, error: `source: ${rec.error}`, retryable: false });
    return "failed";
  }
  const transformed = p.transform.apply(rec.payload);
  if (!transformed.ok) {
    await deadLetter({ ...dlBase, error: `transform: ${transformed.errors.join("; ")}`, retryable: false });
    return "failed";
  }

  const claim = await claimRecord({
    idempotencyKey, runId, flowId: job.flow_id, projectId: job.project_id,
    sourceSystemId: p.srcSystemId, targetSystemId: p.dstSystemId, sourcePk: rec.sourcePk,
  });
  if (claim !== "claimed") return "skipped";

  let res: LoadResult;
  try {
    res = await p.dstConnector.load(p.ctx, { sourcePk: rec.sourcePk, transformed: transformed.out });
  } catch (e) {
    res = { status: "failed", error: (e as Error).message };
  }
  const finalStatus = res.status;
  await rawPool.query(
    `UPDATE record_sync_log
        SET status = ?, remote_id = ?, remote_version = ?, payload_json = ?, error = ?, recorded_at_UTC = UTC_TIMESTAMP(6)
      WHERE idempotency_key = ? AND flow_run_id = ?`,
    [
      finalStatus, res.remoteId ?? null, res.remoteVersion ?? null,
      finalStatus === "succeeded" ? JSON.stringify(transformed.out) : null,
      finalStatus === "failed" ? (res.error ?? "unknown") : null,
      idempotencyKey, runId,
    ],
  );
  if (finalStatus === "failed") {
    await deadLetter({ ...dlBase, error: res.error ?? "unknown", retryable: true });
  }
  return finalStatus;
}

// Insert-or-claim the record_sync_log row as 'pending' BEFORE calling the
// target, so two runs cannot load the same record concurrently.
//   no row                         → insert pending, claimed
//   succeeded                      → already loaded, skip
//   pending by this run            → duplicate in this extract, skip
//   pending by another running run → in flight elsewhere, skip
//   anything else (failed/skipped/pending of a dead run) → take over, claimed
async function claimRecord(a: {
  idempotencyKey: string; runId: number; flowId: number; projectId: number;
  sourceSystemId: number; targetSystemId: number; sourcePk: string;
}): Promise<"claimed" | "already_succeeded" | "in_flight"> {
  try {
    await rawPool.query(
      `INSERT INTO record_sync_log (idempotency_key, flow_run_id, flow_id, project_id, source_system_id, target_system_id,
                                    source_pk, status, recorded_at_UTC)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', UTC_TIMESTAMP(6))`,
      [a.idempotencyKey, a.runId, a.flowId, a.projectId, a.sourceSystemId, a.targetSystemId, a.sourcePk],
    );
    return "claimed";
  } catch (e) {
    if ((e as { code?: string }).code !== "ER_DUP_ENTRY") throw e;
  }
  return inTx(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT r.id, r.status, r.flow_run_id, fr.status AS run_status
         FROM record_sync_log r LEFT JOIN flow_run fr ON fr.id = r.flow_run_id
        WHERE r.idempotency_key = ? FOR UPDATE`,
      [a.idempotencyKey],
    );
    const row = rows[0];
    if (!row) return "in_flight";
    if (row.status === "succeeded") return "already_succeeded";
    if (row.status === "pending" && (Number(row.flow_run_id) === a.runId || row.run_status === "running")) {
      return "in_flight";
    }
    await conn.query(
      `UPDATE record_sync_log
          SET status = 'pending', flow_run_id = ?, flow_id = ?, project_id = ?, source_system_id = ?, target_system_id = ?,
              source_pk = ?, error = NULL, recorded_at_UTC = UTC_TIMESTAMP(6)
        WHERE id = ?`,
      [a.runId, a.flowId, a.projectId, a.sourceSystemId, a.targetSystemId, a.sourcePk, row.id],
    );
    return "claimed";
  });
}

// Writes (or bumps) a dead letter. A record that fails again while an
// unarchived dead letter with the same flow + idempotency key exists updates
// that row (attempt_count+1) instead of inserting a duplicate (UNIQUE
// flow_id + key_active, migration 0003). A reprocess run updates the dead
// letter it is retrying.
async function deadLetter(a: {
  job: JobRow; runId: number; mappingId: number;
  sourcePk: string | null; sourceVersion: string | null; payload: unknown; idempotencyKey: string;
  error: string; retryable: boolean; reprocessOf: number | null;
}): Promise<void> {
  if (a.reprocessOf != null) {
    await rawPool.query(
      `UPDATE dead_letter
          SET attempt_count = attempt_count + 1, last_flow_run_id = ?, error = ?, retryable = ?,
              reprocessed_run_id = ?, updated_at_UTC = UTC_TIMESTAMP(6)
        WHERE id = ?`,
      [a.runId, a.error, a.retryable, a.runId, a.reprocessOf],
    );
    return;
  }
  await rawPool.query(
    `INSERT INTO dead_letter (idempotency_key, flow_run_id, last_flow_run_id, flow_id, project_id, environment_id, mapping_id,
                              source_pk, source_version, payload_json, error, retryable, attempt_count,
                              created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))
     ON DUPLICATE KEY UPDATE
       attempt_count = attempt_count + 1, last_flow_run_id = VALUES(last_flow_run_id),
       error = VALUES(error), retryable = VALUES(retryable), payload_json = VALUES(payload_json),
       updated_at_UTC = UTC_TIMESTAMP(6)`,
    [
      a.idempotencyKey, a.runId, a.runId, a.job.flow_id, a.job.project_id, a.job.environment_id, a.mappingId,
      a.sourcePk, a.sourceVersion, JSON.stringify(a.payload ?? null), a.error, a.retryable,
    ],
  );
}

// ─────────────────────────────── helpers ────────────────────────────────────

async function inTx<T>(fn: (conn: Connection) => Promise<T>): Promise<T> {
  const conn = await rawPool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    try { await conn.rollback(); } catch { /* ignore */ }
    throw e;
  } finally {
    conn.release();
  }
}

async function stepStart(flowRunId: number, ordinal: number, name: string): Promise<number> {
  const [res] = await rawPool.query<ResultSetHeader>(
    `INSERT INTO flow_run_step (flow_run_id, ordinal, step_name, status, started_at_UTC) VALUES (?, ?, ?, 'running', UTC_TIMESTAMP(6))`,
    [flowRunId, ordinal, name.slice(0, 64)],
  );
  return res.insertId;
}

async function stepFinish(stepId: number, status: "succeeded" | "failed" | "skipped", detail?: string): Promise<void> {
  await rawPool.query(
    `UPDATE flow_run_step SET status = ?, detail = ?, finished_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
    [status, detail ?? null, stepId],
  );
}

async function updateRunCounts(runId: number, c: RunCounts): Promise<void> {
  await rawPool.query(
    `UPDATE flow_run SET records_total = ?, records_succeeded = ?, records_failed = ?, records_skipped = ? WHERE id = ?`,
    [c.total, c.succeeded, c.failed, c.skipped, runId],
  );
}

// Marks the run failed and either schedules a retry (worker-owned job,
// retryable failure, attempts left: status back to 'ready' with
// not_before_UTC = now + backoff) or fails the job. All in one transaction
// with the 'flow.failed' outbox event. Writes to job_queue are guarded by
// ownership so a reclaimed job is never overwritten.
async function failRun(
  runId: number | null, job: JobRow, ownerId: string, summary: string, opts: { retryable: boolean },
): Promise<void> {
  const [cur] = await rawPool.query<RowDataPacket[]>("SELECT attempt FROM job_queue WHERE id = ?", [job.id]);
  const attempt = Number(cur[0]?.attempt ?? job.attempt ?? 1);
  const willRetry = opts.retryable && !isInlineOwner(ownerId) && attempt < MAX_JOB_ATTEMPTS;
  const delay = retryDelaySeconds(attempt);
  await inTx(async (conn) => {
    if (runId != null) {
      await conn.query(
        `UPDATE flow_run SET status = 'failed', error_summary = ?, finished_at_UTC = UTC_TIMESTAMP(6)
          WHERE id = ? AND status = 'running'`,
        [summary, runId],
      );
    }
    if (willRetry) {
      await conn.query(
        `UPDATE job_queue
            SET status = 'ready', worker_id = NULL, picked_up_at_UTC = NULL, heartbeat_at_UTC = NULL, last_error = ?,
                not_before_UTC = UTC_TIMESTAMP(6) + INTERVAL ? SECOND
          WHERE id = ? AND worker_id = ? AND status = 'running'`,
        [summary, delay, job.id, ownerId],
      );
    } else {
      await conn.query(
        `UPDATE job_queue SET status = 'failed', last_error = ?, finished_at_UTC = UTC_TIMESTAMP(6)
          WHERE id = ? AND worker_id = ? AND status = 'running'`,
        [summary, job.id, ownerId],
      );
    }
    if (job.dead_letter_id != null && runId != null) {
      await conn.query(
        "UPDATE dead_letter SET reprocessed_run_id = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND archived_at_UTC IS NULL",
        [runId, job.dead_letter_id],
      );
    }
    await conn.query(
      `INSERT INTO outbox_event (topic, payload_json, created_at_UTC) VALUES ('flow.failed', ?, UTC_TIMESTAMP(6))`,
      [JSON.stringify({ flowRunId: runId, jobId: job.id, flowId: job.flow_id, summary, attempt, willRetry, retryInSeconds: willRetry ? delay : null })],
    );
  });
  log.warn("flow run failed", { runId, jobId: job.id, attempt, willRetry, summary });
}

// ─────────────────────────── worker lease reaper ────────────────────────────

// Recovers jobs stuck in 'running' whose lease expired (runner crashed or was
// killed): back to 'ready' while attempts remain, otherwise 'failed'. Their
// open flow_run is marked failed. Returns the number of jobs recovered.
export async function reapExpiredJobs(): Promise<number> {
  const lease = leaseSeconds();
  const [rows] = await rawPool.query<RowDataPacket[]>(
    `SELECT id FROM job_queue
      WHERE status = 'running'
        AND COALESCE(heartbeat_at_UTC, picked_up_at_UTC, created_at_UTC) < UTC_TIMESTAMP(6) - INTERVAL ? SECOND
      ORDER BY id LIMIT 100`,
    [lease],
  );
  let n = 0;
  for (const r of rows) {
    const id = r.id as number;
    const changed = await inTx(async (conn) => {
      const [res] = await conn.query<ResultSetHeader>(
        `UPDATE job_queue
            SET status = IF(attempt >= ?, 'failed', 'ready'),
                finished_at_UTC = IF(attempt >= ?, UTC_TIMESTAMP(6), NULL),
                worker_id = NULL, picked_up_at_UTC = NULL, heartbeat_at_UTC = NULL,
                not_before_UTC = UTC_TIMESTAMP(6),
                last_error = 'lease expired: runner stopped heartbeating'
          WHERE id = ? AND status = 'running'
            AND COALESCE(heartbeat_at_UTC, picked_up_at_UTC, created_at_UTC) < UTC_TIMESTAMP(6) - INTERVAL ? SECOND`,
        [MAX_JOB_ATTEMPTS, MAX_JOB_ATTEMPTS, id, lease],
      );
      if (res.affectedRows !== 1) return false;
      await conn.query(
        `UPDATE flow_run SET status = 'failed', error_summary = 'lease expired: runner stopped heartbeating',
                finished_at_UTC = UTC_TIMESTAMP(6)
          WHERE job_id = ? AND status = 'running'`,
        [id],
      );
      await conn.query(
        `INSERT INTO outbox_event (topic, payload_json, created_at_UTC) VALUES ('job.reaped', ?, UTC_TIMESTAMP(6))`,
        [JSON.stringify({ jobId: id })],
      );
      return true;
    });
    if (changed) { n++; log.warn("reaped expired job", { jobId: id }); }
  }
  return n;
}

// Gives a job back immediately (graceful shutdown that ran out of time).
export async function releaseJob(jobId: number, ownerId: string, reason: string): Promise<void> {
  await inTx(async (conn) => {
    const [res] = await conn.query<ResultSetHeader>(
      `UPDATE job_queue
          SET status = IF(attempt >= ?, 'failed', 'ready'),
              finished_at_UTC = IF(attempt >= ?, UTC_TIMESTAMP(6), NULL),
              worker_id = NULL, picked_up_at_UTC = NULL, heartbeat_at_UTC = NULL,
              not_before_UTC = UTC_TIMESTAMP(6), last_error = ?
        WHERE id = ? AND worker_id = ? AND status = 'running'`,
      [MAX_JOB_ATTEMPTS, MAX_JOB_ATTEMPTS, reason, jobId, ownerId],
    );
    if (res.affectedRows === 1) {
      await conn.query(
        `UPDATE flow_run SET status = 'failed', error_summary = ?, finished_at_UTC = UTC_TIMESTAMP(6)
          WHERE job_id = ? AND status = 'running'`,
        [reason, jobId],
      );
    }
  });
}

// ──────────────────────────── dead-letter reprocess ─────────────────────────

// Validates and enqueues a reprocess of ONE dead letter inside the caller's
// transaction `conn`. The run re-processes only that record (stored payload as
// the source record, no re-extract) for the dead letter's mapping. The dead
// letter is archived by the run only if the record ends succeeded/skipped.
// With { inline: true } the caller must call runFlowInline(jobId) after commit.
export async function enqueueDeadLetterReprocess(
  conn: Connection, deadLetterId: number, opts: { inline?: boolean } = {},
): Promise<{ jobId: number }> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT dl.*, fr.environment_id AS run_environment_id
       FROM dead_letter dl LEFT JOIN flow_run fr ON fr.id = dl.flow_run_id
      WHERE dl.id = ? FOR UPDATE`,
    [deadLetterId],
  );
  const dl = rows[0];
  if (!dl) throw new NotFoundError(`dead_letter #${deadLetterId}`);
  if (dl.archived_at_UTC != null) throw new ConflictError(`dead_letter #${deadLetterId} is archived`);
  if (!dl.retryable) throw new ConflictError(`dead_letter #${deadLetterId} is not retryable`);
  const [active] = await conn.query<RowDataPacket[]>(
    "SELECT id FROM job_queue WHERE dead_letter_id = ? AND status IN ('ready','running') LIMIT 1",
    [deadLetterId],
  );
  if (active[0]) throw new ConflictError(`dead_letter #${deadLetterId} already has reprocess job #${active[0].id} in progress`);
  const environmentId = (dl.environment_id ?? dl.run_environment_id) as number | null;
  if (environmentId == null) throw new ConflictError(`dead_letter #${deadLetterId} has no environment`);
  // mysql2 returns JSON columns as strings: parse once so enqueueFlow's
  // JSON.stringify does not double-encode.
  const payload = parseJsonIfString(dl.payload_json);
  const job = await enqueueFlow(conn, {
    projectId: dl.project_id as number, flowId: dl.flow_id as number, environmentId,
    triggerSource: "reprocess", payload, inline: opts.inline === true, deadLetterId,
  });
  return { jobId: job.id };
}
