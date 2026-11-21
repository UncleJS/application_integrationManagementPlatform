// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { createHash } from "node:crypto";
import type { Connection } from "mysql2/promise";
import type { RowDataPacket } from "mysql2";

// Reconciliation for one flow run, computed from the run's own counters plus
// the dead letters written (or bumped) by this run:
//   source_count = records extracted this run
//   target_count = records that are in the target after this run
//                  (loaded now + already loaded earlier, i.e. succeeded+skipped)
//   drift_count  = source_count - target_count  (== failed records)
//   source_checksum = sha256 over the sorted source PKs seen this run
//   target_checksum = NULL: the target is not re-read, so no target checksum
//                     is claimed.
// One report per run (UNIQUE flow_run_id, migration 0003); re-running
// reconcile for the same run replaces the row.

export interface RunCounts {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

export async function reconcile(
  conn: Connection,
  args: { flowRunId: number; flowId: number; projectId: number; counts: RunCounts },
): Promise<void> {
  const { counts } = args;
  const [pkRows] = await conn.query<RowDataPacket[]>(
    `SELECT source_pk FROM record_sync_log WHERE flow_run_id = ?
     UNION
     SELECT source_pk FROM dead_letter WHERE (flow_run_id = ? OR last_flow_run_id = ?) AND source_pk IS NOT NULL`,
    [args.flowRunId, args.flowRunId, args.flowRunId],
  );
  const [dlRows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(retryable), 0) AS retryable
       FROM dead_letter WHERE flow_run_id = ? OR last_flow_run_id = ?`,
    [args.flowRunId, args.flowRunId],
  );
  const sourcePks = pkRows.map((r) => String(r.source_pk)).sort();
  const checksum = sourcePks.length
    ? createHash("sha256").update(JSON.stringify(sourcePks)).digest("hex")
    : null;
  const targetCount = counts.succeeded + counts.skipped;
  const drift = Math.max(0, counts.total - targetCount);
  const detail = {
    total: counts.total,
    succeeded: counts.succeeded,
    failed: counts.failed,
    skipped: counts.skipped,
    drift,
    deadLetters: Number(dlRows[0]?.n ?? 0),
    deadLettersRetryable: Number(dlRows[0]?.retryable ?? 0),
    targetChecksum: "not computed (target is not re-read)",
  };
  await conn.query(
    `INSERT INTO reconciliation_report
       (flow_run_id, flow_id, project_id, source_count, target_count, drift_count, source_checksum, target_checksum, detail_json, created_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, UTC_TIMESTAMP(6))
     ON DUPLICATE KEY UPDATE
       flow_run_id = VALUES(flow_run_id), flow_id = VALUES(flow_id), project_id = VALUES(project_id),
       source_count = VALUES(source_count), target_count = VALUES(target_count), drift_count = VALUES(drift_count),
       source_checksum = VALUES(source_checksum), target_checksum = NULL, detail_json = VALUES(detail_json),
       created_at_UTC = UTC_TIMESTAMP(6)`,
    [args.flowRunId, args.flowId, args.projectId, counts.total, targetCount, drift, checksum, JSON.stringify(detail)],
  );
}
