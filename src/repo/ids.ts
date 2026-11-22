// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import type { Queryable } from "../db/client.ts";

// Stable-ID issuer. Reads `id_sequence(project_id, entity_type, next_value)` with
// SELECT ... FOR UPDATE inside the caller's transaction, increments, and returns
// the formatted stable ID. Caller decides the prefix.

interface SeqRow {
  next_value: number;
}

export async function nextSeq(
  conn: Queryable,
  projectId: number,
  entityType: string,
): Promise<number> {
  // Insert-on-missing so the FOR UPDATE row exists.
  await conn.exec(
    "INSERT INTO id_sequence (project_id, entity_type, next_value) VALUES (?, ?, 1) ON CONFLICT DO NOTHING",
    [projectId, entityType],
  );
  const rows = await conn.query<SeqRow>(
    "SELECT next_value FROM id_sequence WHERE project_id = ? AND entity_type = ? FOR UPDATE",
    [projectId, entityType],
  );
  const v = rows[0]?.next_value ?? 1;
  await conn.exec(
    "UPDATE id_sequence SET next_value = ?, updated_at_UTC = now() WHERE project_id = ? AND entity_type = ?",
    [v + 1, projectId, entityType],
  );
  return v;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export async function issueProjectStableId(conn: Queryable): Promise<string> {
  const v = await nextSeq(conn, 0, "project");
  return `PROJ-${pad2(v)}`;
}

const ENTITY_PREFIX: Record<string, string> = {
  system: "SYS",
  connection: "CONN",
  mapping: "MAP",
  flow: "FLOW",
  firewall_rule: "FW",
  functional_req: "FR",
  non_functional_req: "NFR",
  business_rule: "BR",
};

export async function issueProjectScopedStableId(
  conn: Queryable,
  projectId: number,
  entityType: keyof typeof ENTITY_PREFIX,
): Promise<string> {
  const prefix = ENTITY_PREFIX[entityType] ?? entityType.toUpperCase();
  const v = await nextSeq(conn, projectId, entityType);
  if (entityType === "system") return `${prefix}-${bijectiveBase26(v)}`;
  return `${prefix}-${pad2(v)}`;
}

// 1 -> A, 26 -> Z, 27 -> AA, 702 -> ZZ, 703 -> AAA, ... (no upper bound).
export function bijectiveBase26(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid sequence value ${n}`);
  let out = "";
  let v = n;
  while (v > 0) {
    const r = (v - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    v = Math.floor((v - 1) / 26);
  }
  return out;
}

export async function issueEndpointLocalSeq(
  conn: Queryable,
  projectId: number,
  systemId: number,
): Promise<number> {
  return nextSeq(conn, projectId, `endpoint:${systemId}`);
}
