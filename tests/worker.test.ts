// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import type { ResultSetHeader } from "mysql2";
import { rawPool } from "../src/db/client.ts";
import { reapExpiredJobs, MAX_JOB_ATTEMPTS } from "../src/engine/lifecycle.ts";
import {
  adminClient, buildProject, exec, q, setupIntegrationFile, waitForJobDone, type BuiltProject, type TestClient,
} from "./helpers.ts";

// Needs the test worker started by scripts/test.sh.

let c: TestClient;
let p: BuiltProject;
let devEnvId: number;

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "Worker");
  const [env] = await q("SELECT id FROM environment WHERE project_id = ? AND code = 'DEV'", [p.projId]);
  devEnvId = Number(env!.id);
});

describe("worker", () => {
  test("queued jobs run exactly once (one flow_run per job)", async () => {
    const jobs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await c.post(`/api/v1/flows/${p.flow.id}/run?env=DEV`);
      expect(r.queued).toBe(true);
      jobs.push(r.jobId);
    }
    for (const id of jobs) expect((await waitForJobDone(id)).status).toBe("done");
    await Bun.sleep(1500); // give a double execution a chance to show up
    for (const id of jobs) {
      const runs = await q("SELECT id, status FROM flow_run WHERE job_id = ?", [id]);
      expect({ id, runs: runs.length }).toEqual({ id, runs: 1 });
      expect(runs[0]!.status).toBe("succeeded");
      const [job] = await q("SELECT attempt, worker_id FROM job_queue WHERE id = ?", [id]);
      expect(Number(job!.attempt)).toBe(1);
      expect(job!.worker_id).not.toBe("inline");
    }
  });

  // Job + its open flow_run in one transaction, so the worker's own reaper
  // can never see the job without its run.
  async function insertStaleJob(attempt: number): Promise<{ jobId: number; runId: number }> {
    const conn = await rawPool.getConnection();
    try {
      await conn.beginTransaction();
      const [job] = await conn.query<ResultSetHeader>(
        `INSERT INTO job_queue (project_id, flow_id, environment_id, status, trigger_source, not_before_UTC,
                                picked_up_at_UTC, heartbeat_at_UTC, worker_id, attempt, created_at_UTC)
         VALUES (?, ?, ?, 'running', 'manual', UTC_TIMESTAMP(6) - INTERVAL 2 HOUR,
                 UTC_TIMESTAMP(6) - INTERVAL 2 HOUR, UTC_TIMESTAMP(6) - INTERVAL 2 HOUR, 'dead-worker-test', ?,
                 UTC_TIMESTAMP(6) - INTERVAL 2 HOUR)`,
        [p.projId, p.flow.id, devEnvId, attempt],
      );
      const [run] = await conn.query<ResultSetHeader>(
        `INSERT INTO flow_run (job_id, project_id, flow_id, environment_id, status, trigger_source, started_at_UTC)
         VALUES (?, ?, ?, ?, 'running', 'manual', UTC_TIMESTAMP(6) - INTERVAL 2 HOUR)`,
        [job.insertId, p.projId, p.flow.id, devEnvId],
      );
      await conn.commit();
      return { jobId: job.insertId, runId: run.insertId };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  test("reaper: stale running job out of attempts → failed, its flow_run failed", async () => {
    const { jobId, runId } = await insertStaleJob(MAX_JOB_ATTEMPTS);
    await reapExpiredJobs(); // the worker's own reaper may win the race; assert on state
    const [job] = await q("SELECT * FROM job_queue WHERE id = ?", [jobId]);
    expect(job!.status).toBe("failed");
    expect(job!.worker_id).toBeNull();
    expect(job!.finished_at_UTC).not.toBeNull();
    expect(String(job!.last_error)).toContain("lease expired");
    const [run] = await q("SELECT * FROM flow_run WHERE id = ?", [runId]);
    expect(run!.status).toBe("failed");
    expect(String(run!.error_summary)).toContain("lease expired");
  });

  test("reaper: stale running job with attempts left is reclaimed and re-run by the worker", async () => {
    const { jobId, runId } = await insertStaleJob(1);
    await reapExpiredJobs();
    const [job] = await q("SELECT * FROM job_queue WHERE id = ?", [jobId]);
    expect(job!.worker_id).not.toBe("dead-worker-test");
    const [oldRun] = await q("SELECT status FROM flow_run WHERE id = ?", [runId]);
    expect(oldRun!.status).toBe("failed");
    const done = await waitForJobDone(jobId);
    expect(done.status).toBe("done");
    expect(Number(done.attempt)).toBe(2);
    const runs = await q("SELECT status FROM flow_run WHERE job_id = ? ORDER BY id", [jobId]);
    expect(runs.map((r) => r.status)).toEqual(["failed", "succeeded"]);
  });

  test("fresh running jobs are not reaped", async () => {
    const res = await exec(
      `INSERT INTO job_queue (project_id, flow_id, environment_id, status, trigger_source, picked_up_at_UTC,
                              heartbeat_at_UTC, worker_id, attempt, created_at_UTC)
       VALUES (?, ?, ?, 'running', 'manual', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), 'live-worker-test', 1, UTC_TIMESTAMP(6))`,
      [p.projId, p.flow.id, devEnvId],
    );
    const jobId = res.insertId;
    await reapExpiredJobs();
    const [job] = await q("SELECT status, worker_id FROM job_queue WHERE id = ?", [jobId]);
    expect(job!.status).toBe("running");
    expect(job!.worker_id).toBe("live-worker-test");
    // Tidy up so the job does not linger as 'running'.
    await exec("UPDATE job_queue SET status = 'cancelled', finished_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [jobId]);
  });
});
