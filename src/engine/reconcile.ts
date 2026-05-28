import { createHash } from "node:crypto";
import type { Connection } from "mysql2/promise";
import type { RowDataPacket } from "mysql2";

// Reconciliation: counts + checksums over record_sync_log for this flow run
// versus a fresh re-extract from the source endpoint. For v1 we only compare
// against record_sync_log totals; a real reconciliation would also re-pull the
// source + target and diff. The checksum is the sorted-key hash of source PKs.

export async function reconcile(
  conn: Connection,
  args: { flowRunId: number; flowId: number; projectId: number },
): Promise<void> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT source_pk, status FROM record_sync_log WHERE flow_run_id = ? ORDER BY source_pk`, [args.flowRunId],
  );
  const sourcePks = rows.map((r) => String(r.source_pk));
  const succeeded = rows.filter((r) => r.status === "succeeded").length;
  const failed = rows.filter((r) => r.status === "failed").length;
  const drift = rows.length - succeeded;
  const checksum = createHash("sha256").update(sourcePks.join("|")).digest("hex");
  await conn.query(
    `INSERT INTO reconciliation_report (flow_run_id, flow_id, project_id, source_count, target_count, drift_count, source_checksum, target_checksum, detail_json, created_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [
      args.flowRunId, args.flowId, args.projectId,
      rows.length, succeeded, drift,
      checksum, checksum, // for v1 reconciliation is intra-pipeline; same hash either side
      JSON.stringify({ succeeded, failed, drift }),
    ],
  );
}
