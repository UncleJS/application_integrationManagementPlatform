import type { Connection, RowDataPacket } from "mysql2/promise";

// Stable-ID issuer. Reads `id_sequence(project_id, entity_type, next_value)` with
// SELECT ... FOR UPDATE inside the caller's transaction, increments, and returns
// the formatted stable ID. Caller decides the prefix.

interface SeqRow extends RowDataPacket {
  next_value: number;
}

export async function nextSeq(
  conn: Connection,
  projectId: number,
  entityType: string,
): Promise<number> {
  // Insert-on-missing so the FOR UPDATE row exists.
  await conn.query(
    "INSERT IGNORE INTO id_sequence (project_id, entity_type, next_value) VALUES (?, ?, 1)",
    [projectId, entityType],
  );
  const [rows] = await conn.query<SeqRow[]>(
    "SELECT next_value FROM id_sequence WHERE project_id = ? AND entity_type = ? FOR UPDATE",
    [projectId, entityType],
  );
  const v = rows[0]?.next_value ?? 1;
  await conn.query(
    "UPDATE id_sequence SET next_value = ? WHERE project_id = ? AND entity_type = ?",
    [v + 1, projectId, entityType],
  );
  return v;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export async function issueProjectStableId(conn: Connection): Promise<string> {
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
  conn: Connection,
  projectId: number,
  entityType: keyof typeof ENTITY_PREFIX,
): Promise<string> {
  const prefix = ENTITY_PREFIX[entityType] ?? entityType.toUpperCase();
  const v = await nextSeq(conn, projectId, entityType);
  if (entityType === "system") {
    // SYS-A, SYS-B, ... wrap to SYS-AA after 26.
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    if (v <= 26) return `${prefix}-${letters[v - 1]}`;
    const first = letters[Math.floor((v - 1) / 26) - 1];
    const second = letters[(v - 1) % 26];
    return `${prefix}-${first}${second}`;
  }
  return `${prefix}-${pad2(v)}`;
}

export async function issueEndpointLocalSeq(
  conn: Connection,
  projectId: number,
  systemId: number,
): Promise<number> {
  return nextSeq(conn, projectId, `endpoint:${systemId}`);
}
