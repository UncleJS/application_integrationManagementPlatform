// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import type { Queryable } from "../db/client.ts";
import { ConflictError, ValidationError } from "../shared/errors.ts";

// work_item_type aliases accepted by the API -> the canonical value that is
// stored (the table name). Rows written before normalisation may still hold an
// alias, so lookups match every spelling of a type.
const RACI_TYPE_ALIASES: Record<string, string> = { mapping: "data_mapping" };

export function canonicalRaciType(workItemType: string): string {
  return RACI_TYPE_ALIASES[workItemType] ?? workItemType;
}

// The canonical type plus every alias of it (for WHERE work_item_type IN (?)).
export function raciTypeSpellings(workItemType: string): string[] {
  const c = canonicalRaciType(workItemType);
  return [c, ...Object.keys(RACI_TYPE_ALIASES).filter((k) => RACI_TYPE_ALIASES[k] === c)];
}

// DB enforces "at most one active Accountable" via a partial unique index. This helper enforces the "≥1 active Accountable required"
// half whenever a work item demands it (e.g. before approving a project).

export async function assertAccountableExists(
  conn: Queryable,
  workItemType: string,
  workItemId: number,
): Promise<void> {
  const rows = await conn.query(
    `SELECT COUNT(*)::int AS n FROM raci_assignment
     WHERE work_item_type IN (?) AND work_item_id = ? AND role = 'A' AND archived_at_UTC IS NULL`,
    [raciTypeSpellings(workItemType), workItemId],
  );
  const n = Number(rows[0]?.n ?? 0);
  if (n === 0) {
    throw new ValidationError(
      `RACI: ${workItemType}#${workItemId} requires exactly one Accountable person; none found`,
    );
  }
}

// Convenience: the DB raises a unique violation (23505) if a second Accountable is
// inserted (caught by withAudit and translated to ConflictError) — this helper
// produces a clearer pre-check error for the API layer.

export async function ensureSingleAccountable(
  conn: Queryable,
  workItemType: string,
  workItemId: number,
  role: "R" | "A" | "C" | "I",
): Promise<void> {
  if (role !== "A") return;
  const rows = await conn.query(
    `SELECT COUNT(*)::int AS n FROM raci_assignment
     WHERE work_item_type IN (?) AND work_item_id = ? AND role = 'A' AND archived_at_UTC IS NULL`,
    [raciTypeSpellings(workItemType), workItemId],
  );
  if (Number(rows[0]?.n ?? 0) > 0) {
    throw new ConflictError(`RACI: ${workItemType}#${workItemId} already has an Accountable; archive it first`);
  }
}
