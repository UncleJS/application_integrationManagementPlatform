import { hostname } from "node:os";
import type { RowDataPacket } from "mysql2";
import { rawPool, ping } from "../db/client.ts";
import { log } from "../shared/log.ts";
import { takeNextJob, runJobById, enqueueFlow } from "../engine/lifecycle.ts";

// Worker process. Runs three loops concurrently:
//   1) job loop      — dequeue + execute jobs
//   2) scheduler     — every minute, enqueue flows whose trigger_cron is due
//   3) outbox loop   — publish any unpublished outbox_event rows (logs them
//                       for now; in a real deployment this would fan out to
//                       Slack / email / SSE / metrics).

const WORKER_ID = `${hostname()}#${process.pid}`;
const POLL_MS = 1000;
const SCHED_MS = 60 * 1000;
const OUTBOX_MS = 2000;

await ping();
log.info("imp-worker starting", { workerId: WORKER_ID });

async function jobLoop(): Promise<void> {
  for (;;) {
    try {
      const j = await takeNextJob(WORKER_ID);
      if (!j) { await sleep(POLL_MS); continue; }
      log.info("job claimed", { jobId: j.id, workerId: WORKER_ID });
      try { await runJobById(j.id, WORKER_ID); }
      catch (e) {
        log.error("job failed unexpectedly", { jobId: j.id, err: (e as Error).message });
      }
    } catch (e) {
      log.error("jobLoop error", { err: (e as Error).message });
      await sleep(POLL_MS);
    }
  }
}

// Simple "every minute" matcher for trigger_cron values. We support:
//   '@minutely', '@hourly', '@daily', and basic "*/N * * * *" minute fields.
function shouldFireNow(cron: string | null | undefined, now: Date): boolean {
  if (!cron) return false;
  if (cron === "@minutely") return true;
  if (cron === "@hourly") return now.getUTCMinutes() === 0;
  if (cron === "@daily") return now.getUTCMinutes() === 0 && now.getUTCHours() === 0;
  // Tiny cron: "*/N * * * *"
  const m = cron.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (m) {
    const n = Number(m[1]);
    if (n > 0) return now.getUTCMinutes() % n === 0;
  }
  return false;
}

async function schedulerLoop(): Promise<void> {
  for (;;) {
    try {
      const now = new Date();
      const [rows] = await rawPool.query<RowDataPacket[]>(
        `SELECT id, project_id, trigger_cron FROM flow
          WHERE archived_at_UTC IS NULL AND trigger_type IN ('schedule','poll') AND trigger_cron IS NOT NULL`,
      );
      for (const f of rows) {
        if (!shouldFireNow(f.trigger_cron as string, now)) continue;
        const [envs] = await rawPool.query<RowDataPacket[]>(
          `SELECT id FROM environment WHERE project_id = ? AND code = 'DEV' LIMIT 1`, [f.project_id],
        );
        if (!envs[0]) continue;
        const conn = await rawPool.getConnection();
        try {
          await enqueueFlow(conn, {
            projectId: f.project_id as number, flowId: f.id as number,
            environmentId: envs[0].id as number, triggerSource: "schedule", payload: null,
          });
        } finally { conn.release(); }
        log.info("scheduler enqueued", { flowId: f.id });
      }
    } catch (e) {
      log.error("schedulerLoop error", { err: (e as Error).message });
    }
    await sleep(SCHED_MS - (Date.now() % SCHED_MS));
  }
}

async function outboxLoop(): Promise<void> {
  for (;;) {
    try {
      const [rows] = await rawPool.query<RowDataPacket[]>(
        `SELECT id, topic, payload_json FROM outbox_event WHERE published_at_UTC IS NULL ORDER BY id LIMIT 50`,
      );
      for (const r of rows) {
        log.info("outbox", { topic: r.topic, payload: r.payload_json });
        await rawPool.query("UPDATE outbox_event SET published_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [r.id]);
      }
    } catch (e) {
      log.error("outboxLoop error", { err: (e as Error).message });
    }
    await sleep(OUTBOX_MS);
  }
}

function sleep(ms: number): Promise<void> { return new Promise((res) => setTimeout(res, Math.max(50, ms))); }

await Promise.all([jobLoop(), schedulerLoop(), outboxLoop()]);
