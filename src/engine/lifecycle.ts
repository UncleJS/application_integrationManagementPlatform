import type { Connection, PoolConnection } from "mysql2/promise";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { log } from "../shared/log.ts";
import { computeIdempotencyKey } from "./idempotency.ts";
import { buildTransformForMapping } from "./transform.ts";
import { connectorFor } from "./connectors/registry.ts";
import type { ConnectorContext, ResolvedConfig } from "./types.ts";
import { resolveCredentialForConnection, resolveEndpointForEnv } from "./resolve.ts";
import { reconcile } from "./reconcile.ts";
import { assertFlowReady } from "../validate/readiness.ts";

// One generic flow lifecycle that runs any flow defined in the DB.
//   dequeue → preflight (optional) → for each mapping:
//     extract via source connector → transform → match (idempotency) → load via
//     target connector → write record_sync_log / dead_letter → reconcile.

export interface EnqueueArgs {
  projectId: number; flowId: number; environmentId: number;
  triggerSource: "schedule" | "webhook" | "manual" | "reprocess" | "dependency";
  payload: unknown | null;
  notBeforeUTC?: Date;
}

export async function enqueueFlow(conn: Connection, args: EnqueueArgs): Promise<{ id: number }> {
  const [res] = await conn.query(
    `INSERT INTO job_queue (project_id, flow_id, environment_id, trigger_source, payload_json, not_before_UTC, created_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [
      args.projectId, args.flowId, args.environmentId, args.triggerSource,
      args.payload != null ? JSON.stringify(args.payload) : null,
      args.notBeforeUTC ?? new Date(),
    ],
  ) as any;
  return { id: res.insertId as number };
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
    await conn.query(
      `UPDATE job_queue SET status = 'running', picked_up_at_UTC = UTC_TIMESTAMP(6), worker_id = ?, attempt = attempt + 1 WHERE id = ?`,
      [workerId, id],
    );
    await conn.commit();
    return { id };
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }
}

interface JobRow extends RowDataPacket {
  id: number; project_id: number; flow_id: number; environment_id: number;
  trigger_source: "schedule" | "webhook" | "manual" | "reprocess" | "dependency";
  payload_json: unknown;
}

export async function runFlowInline(jobId: number): Promise<number> {
  return runJobById(jobId, "inline");
}

export async function runJobById(jobId: number, workerId: string): Promise<number> {
  const [jobRows] = await rawPool.query<JobRow[]>("SELECT * FROM job_queue WHERE id = ?", [jobId]);
  const job = jobRows[0];
  if (!job) throw new Error(`job #${jobId} not found`);

  // Mark running if not already.
  if (job.payload_json && typeof job.payload_json === "string") {
    try { job.payload_json = JSON.parse(job.payload_json as string); } catch { /* ignore */ }
  }
  if (workerId === "inline") {
    await rawPool.query(`UPDATE job_queue SET status='running', picked_up_at_UTC=UTC_TIMESTAMP(6), worker_id=? WHERE id=? AND status<>'running'`, [workerId, jobId]);
  }

  // Open a flow_run.
  const runConn = await rawPool.getConnection();
  let runId: number;
  try {
    const [res] = await runConn.query(
      `INSERT INTO flow_run (job_id, project_id, flow_id, environment_id, trigger_source, started_at_UTC)
       VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
      [job.id, job.project_id, job.flow_id, job.environment_id, job.trigger_source],
    ) as any;
    runId = res.insertId as number;
  } finally {
    runConn.release();
  }

  try {
    await assertFlowReady(job.flow_id);
  } catch (e) {
    await failRun(runId, jobId, `not ready: ${(e as Error).message}`);
    return runId;
  }

  await stepStart(runId, 1, "preflight");
  try {
    const { runPreflight } = await import("./preflight.ts");
    const r = await runPreflight(job.project_id, job.flow_id, job.environment_id);
    if (r.status === "failed") {
      await stepFinish(runId, 1, "failed", r.errors.join("; "));
      await failRun(runId, jobId, `preflight failed: ${r.errors.slice(0, 3).join("; ")}`);
      return runId;
    }
    await stepFinish(runId, 1, "succeeded", `status=${r.status}`);
  } catch (e) {
    await stepFinish(runId, 1, "failed", (e as Error).message);
    await failRun(runId, jobId, `preflight error: ${(e as Error).message}`);
    return runId;
  }

  // For each mapping bound to the flow, run extract→transform→match→load.
  let total = 0, succeeded = 0, failed = 0, skipped = 0;

  const [mapRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT m.* FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
      WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL ORDER BY fm.ordinal, fm.id`, [job.flow_id],
  );

  for (const m of mapRows) {
    await stepStart(runId, 2, `extract-transform-load:MAP-${m.id}`);
    try {
      const src = await resolveEndpointForEnv(m.source_endpoint_id as number, job.environment_id);
      const dst = await resolveEndpointForEnv(m.target_endpoint_id as number, job.environment_id);
      const srcCred = await resolveCredentialForConnection(null, src.endpoint.id as number, job.environment_id);
      const dstCred = await resolveCredentialForConnection(null, dst.endpoint.id as number, job.environment_id);
      const srcConfig: ResolvedConfig = { ...src.config, envVarName: srcCred.envVarName };
      const dstConfig: ResolvedConfig = { ...dst.config, envVarName: dstCred.envVarName };
      const ctx: ConnectorContext = {
        projectId: job.project_id, flowId: job.flow_id, environmentId: job.environment_id,
        endpointId: src.endpoint.id as number, source: srcConfig, target: dstConfig,
      };
      const srcConnector = connectorFor(srcConfig.mechanism);
      const dstConnector = connectorFor(dstConfig.mechanism);
      const transform = await buildTransformForMapping(m.id as number);

      const srcSystemId = src.systemId; const dstSystemId = dst.systemId;

      for await (const rec of srcConnector.extract(ctx, null)) {
        total++;
        const transformedRes = transform.apply(rec.payload);
        if (!transformedRes.ok) {
          failed++;
          await deadLetter({
            projectId: job.project_id, flowRunId: runId, flowId: job.flow_id,
            sourcePk: rec.sourcePk, payload: rec.payload,
            idempotencyKey: computeIdempotencyKey({ flowId: job.flow_id, sourceSystemId: srcSystemId, sourcePk: rec.sourcePk, sourceVersion: rec.version }),
            error: `transform: ${transformedRes.errors.join("; ")}`, retryable: false,
          });
          continue;
        }
        const idempotencyKey = computeIdempotencyKey({ flowId: job.flow_id, sourceSystemId: srcSystemId, sourcePk: rec.sourcePk, sourceVersion: rec.version });
        // Short-circuit: if already successfully loaded by some prior run, skip.
        const [exist] = await rawPool.query<RowDataPacket[]>(
          "SELECT id, status FROM record_sync_log WHERE idempotency_key = ?", [idempotencyKey],
        );
        if (exist[0] && (exist[0] as any).status === "succeeded") {
          skipped++;
          continue;
        }
        let res;
        try {
          res = await dstConnector.load(ctx, { sourcePk: rec.sourcePk, transformed: transformedRes.out });
        } catch (e) {
          res = { status: "failed" as const, error: (e as Error).message };
        }
        if (res.status === "succeeded") {
          succeeded++;
          await rawPool.query(
            `INSERT INTO record_sync_log (idempotency_key, flow_run_id, flow_id, project_id, source_system_id, target_system_id, source_pk, remote_id, status, remote_version, payload_json, recorded_at_UTC)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, UTC_TIMESTAMP(6))
             ON DUPLICATE KEY UPDATE status='succeeded', remote_id=VALUES(remote_id), remote_version=VALUES(remote_version), recorded_at_UTC=UTC_TIMESTAMP(6)`,
            [
              idempotencyKey, runId, job.flow_id, job.project_id, srcSystemId, dstSystemId,
              rec.sourcePk, res.remoteId ?? null, res.remoteVersion ?? null,
              JSON.stringify(transformedRes.out),
            ],
          );
        } else if (res.status === "skipped") {
          skipped++;
          await rawPool.query(
            `INSERT IGNORE INTO record_sync_log (idempotency_key, flow_run_id, flow_id, project_id, source_system_id, target_system_id, source_pk, status, recorded_at_UTC)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'skipped', UTC_TIMESTAMP(6))`,
            [idempotencyKey, runId, job.flow_id, job.project_id, srcSystemId, dstSystemId, rec.sourcePk],
          );
        } else {
          failed++;
          await deadLetter({
            projectId: job.project_id, flowRunId: runId, flowId: job.flow_id,
            sourcePk: rec.sourcePk, payload: rec.payload, idempotencyKey,
            error: res.error ?? "unknown", retryable: true,
          });
        }
      }
      await stepFinish(runId, 2, "succeeded", `mapping #${m.id}: total=${total}, ok=${succeeded}, fail=${failed}, skip=${skipped}`);
    } catch (e) {
      await stepFinish(runId, 2, "failed", `mapping #${m.id} error: ${(e as Error).message}`);
      failed++;
    }
  }

  // Reconcile
  await stepStart(runId, 3, "reconcile");
  try {
    const c = await rawPool.getConnection();
    try {
      await reconcile(c, { flowRunId: runId, flowId: job.flow_id, projectId: job.project_id });
    } finally {
      c.release();
    }
    await stepFinish(runId, 3, "succeeded");
  } catch (e) {
    await stepFinish(runId, 3, "failed", (e as Error).message);
  }

  const status = failed > 0 ? (succeeded > 0 ? "partial" : "failed") : "succeeded";
  await rawPool.query(
    `UPDATE flow_run SET status=?, records_total=?, records_succeeded=?, records_failed=?, records_skipped=?, finished_at_UTC=UTC_TIMESTAMP(6) WHERE id=?`,
    [status, total, succeeded, failed, skipped, runId],
  );
  await rawPool.query(
    `UPDATE job_queue SET status=?, finished_at_UTC=UTC_TIMESTAMP(6) WHERE id=?`,
    [status === "failed" ? "failed" : "done", jobId],
  );
  // Outbox event.
  await rawPool.query(
    `INSERT INTO outbox_event (topic, payload_json) VALUES ('flow.finished', ?)`,
    [JSON.stringify({ flowRunId: runId, flowId: job.flow_id, status, counts: { total, succeeded, failed, skipped } })],
  );
  log.info("flow run finished", { runId, status, total, succeeded, failed, skipped });
  return runId;
}

async function stepStart(flowRunId: number, ordinal: number, name: string): Promise<void> {
  await rawPool.query(
    `INSERT INTO flow_run_step (flow_run_id, ordinal, step_name, started_at_UTC) VALUES (?, ?, ?, UTC_TIMESTAMP(6))`,
    [flowRunId, ordinal, name],
  );
}
async function stepFinish(flowRunId: number, ordinal: number, status: "succeeded" | "failed" | "skipped", detail?: string): Promise<void> {
  await rawPool.query(
    `UPDATE flow_run_step SET status=?, detail=?, finished_at_UTC=UTC_TIMESTAMP(6)
      WHERE flow_run_id=? AND ordinal=? AND finished_at_UTC IS NULL`,
    [status, detail ?? null, flowRunId, ordinal],
  );
}
async function failRun(runId: number, jobId: number, summary: string): Promise<void> {
  await rawPool.query(
    "UPDATE flow_run SET status='failed', error_summary=?, finished_at_UTC=UTC_TIMESTAMP(6) WHERE id=?",
    [summary, runId],
  );
  await rawPool.query("UPDATE job_queue SET status='failed', last_error=?, finished_at_UTC=UTC_TIMESTAMP(6) WHERE id=?", [summary, jobId]);
  await rawPool.query("INSERT INTO outbox_event (topic, payload_json) VALUES ('flow.failed', ?)", [JSON.stringify({ runId, summary })]);
}

async function deadLetter(args: {
  projectId: number; flowRunId: number; flowId: number;
  sourcePk: string; payload: unknown; idempotencyKey: string;
  error: string; retryable: boolean;
}): Promise<void> {
  await rawPool.query(
    `INSERT INTO dead_letter (idempotency_key, flow_run_id, flow_id, project_id, source_pk, payload_json, error, retryable, created_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [args.idempotencyKey, args.flowRunId, args.flowId, args.projectId, args.sourcePk, JSON.stringify(args.payload), args.error, args.retryable],
  );
}

export async function reprocessDeadLetter(deadLetterId: number): Promise<number> {
  const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM dead_letter WHERE id = ?", [deadLetterId]);
  const dl = rows[0];
  if (!dl) throw new Error(`dead_letter #${deadLetterId} not found`);
  const [flowRows] = await rawPool.query<RowDataPacket[]>("SELECT project_id, environment_id FROM flow_run WHERE id = ?", [dl.flow_run_id]);
  const fr = flowRows[0];
  if (!fr) throw new Error(`flow_run #${dl.flow_run_id} not found`);
  const conn = await rawPool.getConnection();
  let jobId: number;
  try {
    await conn.beginTransaction();
    const job = await enqueueFlow(conn, {
      projectId: fr.project_id as number, flowId: dl.flow_id as number, environmentId: fr.environment_id as number,
      triggerSource: "reprocess", payload: dl.payload_json,
    });
    jobId = job.id;
    await conn.commit();
  } finally {
    conn.release();
  }
  const newRunId = await runFlowInline(jobId);
  await rawPool.query(
    "UPDATE dead_letter SET reprocessed_run_id = ?, archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?",
    [newRunId, deadLetterId],
  );
  return newRunId;
}
