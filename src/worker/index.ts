// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool, ping } from "../db/client.ts";
import { log } from "../shared/log.ts";
import {
  enqueueScheduled, leaseSeconds, reapExpiredJobs, releaseJob, runJobById, takeNextJob,
} from "../engine/lifecycle.ts";

// Worker process. Runs four loops concurrently:
//   1) job loop    — claim (atomic) + execute jobs; the runner heartbeats
//   2) reaper      — recover jobs whose lease (IMP_WORKER_LEASE_SECONDS) expired
//   3) scheduler   — every minute (DB clock), enqueue due flows, deduped
//   4) outbox loop — claim + publish unpublished outbox_event rows (logged for
//                    now; a real deployment would fan out to Slack/email/SSE).
// SIGTERM/SIGINT: stop claiming, wait up to IMP_WORKER_SHUTDOWN_TIMEOUT_MS for
// the current job, release it if still running, close the pool, exit.

function envInt(name: string, dflt: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
}

const WORKER_ID = `${hostname().slice(0, 40)}#${process.pid}`;
const POLL_MS = 1000;
const SCHED_MS = 60 * 1000;
const OUTBOX_MS = 2000;
const REAPER_MS = 30 * 1000;
const OUTBOX_CLAIM_STALE_SECONDS = 60;
const SHUTDOWN_TIMEOUT_MS = envInt("IMP_WORKER_SHUTDOWN_TIMEOUT_MS", 30_000);

let stopping = false;
let currentJob: { id: number; done: Promise<unknown> } | null = null;
const wakers = new Set<() => void>();

// Sleep that returns early when shutdown starts.
function sleep(ms: number): Promise<void> {
  return new Promise((res) => {
    if (stopping) return res();
    const t = setTimeout(() => { wakers.delete(wake); res(); }, Math.max(50, ms));
    const wake = () => { clearTimeout(t); res(); };
    wakers.add(wake);
  });
}

await ping();
log.info("imp-worker starting", { workerId: WORKER_ID, leaseSeconds: leaseSeconds() });

async function jobLoop(): Promise<void> {
  while (!stopping) {
    try {
      const j = await takeNextJob(WORKER_ID);
      if (!j) { await sleep(POLL_MS); continue; }
      log.info("job claimed", { jobId: j.id, workerId: WORKER_ID });
      const done = runJobById(j.id, WORKER_ID).catch((e) => {
        // runJobById already records the failure; this is the last-resort log.
        log.error("job failed unexpectedly", { jobId: j.id, err: (e as Error).message });
      });
      currentJob = { id: j.id, done };
      await done;
      currentJob = null;
    } catch (e) {
      log.error("jobLoop error", { err: (e as Error).message });
      await sleep(POLL_MS);
    }
  }
}

async function reaperLoop(): Promise<void> {
  while (!stopping) {
    try {
      const n = await reapExpiredJobs();
      if (n > 0) log.warn("reaper recovered jobs", { count: n });
    } catch (e) {
      log.error("reaperLoop error", { err: (e as Error).message });
    }
    await sleep(REAPER_MS);
  }
}

// Minimal cron matcher (UTC). Supports '@minutely', '@hourly', '@daily' and
// "*/N * * * *" minute fields.
function shouldFireNow(cron: string | null | undefined, now: Date): boolean {
  if (!cron) return false;
  if (cron === "@minutely") return true;
  if (cron === "@hourly") return now.getUTCMinutes() === 0;
  if (cron === "@daily") return now.getUTCMinutes() === 0 && now.getUTCHours() === 0;
  const m = cron.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (m) {
    const n = Number(m[1]);
    if (n > 0) return now.getUTCMinutes() % n === 0;
  }
  return false;
}

function slotMinute(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

async function dbNowUTC(): Promise<Date> {
  // Format in SQL so the result does not depend on the driver's time zone.
  const [rows] = await rawPool.query<RowDataPacket[]>(
    "SELECT DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%sZ') AS now_utc",
  );
  return new Date(String(rows[0]?.now_utc));
}

async function schedulerTick(): Promise<void> {
  const now = await dbNowUTC();
  const slot = slotMinute(now);
  const [rows] = await rawPool.query<RowDataPacket[]>(
    `SELECT f.id, f.project_id, f.trigger_cron, e.id AS environment_id
       FROM flow f
       JOIN environment e ON e.project_id = f.project_id AND e.code = 'DEV' AND e.archived_at_UTC IS NULL
      WHERE f.archived_at_UTC IS NULL AND f.trigger_type IN ('schedule','poll') AND f.trigger_cron IS NOT NULL`,
  );
  for (const f of rows) {
    if (stopping) return;
    if (!shouldFireNow(f.trigger_cron as string, now)) continue;
    const conn = await rawPool.getConnection();
    try {
      const r = await enqueueScheduled(conn, {
        projectId: f.project_id as number, flowId: f.id as number,
        environmentId: f.environment_id as number, slot: `${f.id}:${f.environment_id}:${slot}`,
      });
      if (r) log.info("scheduler enqueued", { flowId: f.id, jobId: r.id, slot });
      else log.debug("scheduler skipped (already queued/running or slot taken)", { flowId: f.id, slot });
    } finally { conn.release(); }
  }
}

async function schedulerLoop(): Promise<void> {
  while (!stopping) {
    try { await schedulerTick(); }
    catch (e) { log.error("schedulerLoop error", { err: (e as Error).message }); }
    await sleep(SCHED_MS - (Date.now() % SCHED_MS) + 50);
  }
}

// Claim a batch atomically (one UPDATE with a unique token), then publish only
// the claimed rows. A claim older than OUTBOX_CLAIM_STALE_SECONDS that was not
// published (publisher died) becomes claimable again.
async function outboxTick(): Promise<void> {
  const token = randomUUID();
  const [res] = await rawPool.query<ResultSetHeader>(
    `UPDATE outbox_event SET claim_token = ?, claimed_at_UTC = UTC_TIMESTAMP(6)
      WHERE published_at_UTC IS NULL
        AND (claim_token IS NULL OR claimed_at_UTC < UTC_TIMESTAMP(6) - INTERVAL ? SECOND)
      ORDER BY id LIMIT 50`,
    [token, OUTBOX_CLAIM_STALE_SECONDS],
  );
  if (res.affectedRows === 0) return;
  const [rows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, topic, payload_json FROM outbox_event WHERE claim_token = ? AND published_at_UTC IS NULL ORDER BY id",
    [token],
  );
  for (const r of rows) {
    log.info("outbox", { id: r.id, topic: r.topic, payload: r.payload_json });
    await rawPool.query(
      "UPDATE outbox_event SET published_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND claim_token = ?",
      [r.id, token],
    );
  }
}

async function outboxLoop(): Promise<void> {
  while (!stopping) {
    try { await outboxTick(); }
    catch (e) { log.error("outboxLoop error", { err: (e as Error).message }); }
    await sleep(OUTBOX_MS);
  }
}

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const w of wakers) w();
  log.info("imp-worker stopping", { signal, workerId: WORKER_ID, currentJobId: currentJob?.id ?? null });
  const job = currentJob;
  if (job) {
    const timedOut = await Promise.race([
      job.done.then(() => false),
      new Promise<boolean>((res) => setTimeout(() => res(true), SHUTDOWN_TIMEOUT_MS)),
    ]);
    if (timedOut) {
      log.warn("shutdown timeout; releasing job", { jobId: job.id });
      try { await releaseJob(job.id, WORKER_ID, `worker ${WORKER_ID} shut down (${signal}) before the job finished`); }
      catch (e) { log.error("releaseJob failed", { jobId: job.id, err: (e as Error).message }); }
    }
  }
  try { await rawPool.end(); } catch { /* ignore */ }
  log.info("imp-worker stopped", { workerId: WORKER_ID });
  process.exit(0);
}

process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
process.on("SIGINT", () => { void shutdown("SIGINT"); });

await Promise.all([jobLoop(), reaperLoop(), schedulerLoop(), outboxLoop()]);
// Loops exit only when stopping; shutdown() finishes and exits the process.
await new Promise<void>(() => { /* wait for shutdown() */ });
