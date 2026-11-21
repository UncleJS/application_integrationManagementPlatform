// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ConflictError, ValidationError } from "../shared/errors.ts";

// DB enforces "at most one active Accountable" via a unique index on a
// generated column. This helper enforces the "≥1 active Accountable required"
// half whenever a work item demands it (e.g. before approving a project).

export async function assertAccountableExists(
  conn: PoolConnection,
  workItemType: string,
  workItemId: number,
): Promise<void> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM raci_assignment
     WHERE work_item_type = ? AND work_item_id = ? AND role = 'A' AND archived_at_UTC IS NULL`,
    [workItemType, workItemId],
  );
  const n = Number(rows[0]?.n ?? 0);
  if (n === 0) {
    throw new ValidationError(
      `RACI: ${workItemType}#${workItemId} requires exactly one Accountable person; none found`,
    );
  }
}

// Convenience: the DB will throw ER_DUP_ENTRY if a second Accountable is
// inserted (caught by withAudit and translated to ConflictError) — this helper
// produces a clearer pre-check error for the API layer.

export async function ensureSingleAccountable(
  conn: PoolConnection,
  workItemType: string,
  workItemId: number,
  role: "R" | "A" | "C" | "I",
): Promise<void> {
  if (role !== "A") return;
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM raci_assignment
     WHERE work_item_type = ? AND work_item_id = ? AND role = 'A' AND archived_at_UTC IS NULL`,
    [workItemType, workItemId],
  );
  if (Number(rows[0]?.n ?? 0) > 0) {
    throw new ConflictError(`RACI: ${workItemType}#${workItemId} already has an Accountable; archive it first`);
  }
}
