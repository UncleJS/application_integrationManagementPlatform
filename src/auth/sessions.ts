import { randomBytes } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import type { Actor } from "../repo/context.ts";

const SESSION_TTL_HOURS = 12;

export const SESSION_COOKIE = "imp_session";

export function newSessionId(): string {
  return randomBytes(32).toString("hex");
}

export async function createSession(userId: number): Promise<{ id: string; expiresAtUTC: Date }> {
  const id = newSessionId();
  const expiresAtUTC = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000);
  await rawPool.query(
    `INSERT INTO app_session (id, user_id, expires_at_UTC) VALUES (?, ?, ?)`,
    [id, userId, expiresAtUTC],
  );
  return { id, expiresAtUTC };
}

export async function revokeSession(id: string): Promise<void> {
  await rawPool.query(
    `UPDATE app_session SET revoked_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND revoked_at_UTC IS NULL`,
    [id],
  );
}

interface SessionRow extends RowDataPacket {
  user_id: number;
  email: string;
  role: "admin" | "editor" | "viewer";
  expires_at_UTC: Date;
}

export async function loadActor(sessionId: string | undefined): Promise<Actor | null> {
  if (!sessionId) return null;
  const [rows] = await rawPool.query<SessionRow[]>(
    `SELECT s.user_id, u.email, u.role, s.expires_at_UTC
       FROM app_session s
       JOIN app_user u ON u.id = s.user_id
      WHERE s.id = ? AND s.revoked_at_UTC IS NULL AND s.expires_at_UTC > UTC_TIMESTAMP(6)
        AND u.archived_at_UTC IS NULL`,
    [sessionId],
  );
  const r = rows[0];
  if (!r) return null;
  return { kind: "user", userId: r.user_id, email: r.email, role: r.role };
}
