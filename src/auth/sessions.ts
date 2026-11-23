// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { createHash, randomBytes } from "node:crypto";
import { db, type Queryable } from "../db/client.ts";
import type { Actor } from "../repo/context.ts";
import type { GlobalRoleName } from "../shared/enums.ts";

const SESSION_TTL_HOURS = 12;
// Expired / revoked sessions are kept this long (for forensics), then deleted.
const SESSION_RETENTION_DAYS = 7;

export const SESSION_COOKIE = "imp_session";

const TOKEN_RE = /^[0-9a-f]{64}$/;

export function newSessionToken(): string {
  return randomBytes(32).toString("hex");
}

// The cookie carries the random token; the database only stores its SHA-256,
// so a leaked app_session table cannot be replayed as cookies.
export function sessionKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type Q = Pick<Queryable, "exec">;

export async function createSession(conn: Q, userId: number): Promise<{ token: string; expiresAtUTC: Date }> {
  const token = newSessionToken();
  const expiresAtUTC = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000);
  await conn.exec(
    `INSERT INTO app_session (id, user_id, created_at_UTC, expires_at_UTC) VALUES (?, ?, now(), ?)`,
    [sessionKey(token), userId, expiresAtUTC],
  );
  return { token, expiresAtUTC };
}

export async function revokeSession(token: string, conn: Q = db): Promise<boolean> {
  if (!TOKEN_RE.test(token)) return false;
  const res = await conn.exec(
    `UPDATE app_session SET revoked_at_UTC = now() WHERE id = ? AND revoked_at_UTC IS NULL`,
    [sessionKey(token)],
  );
  return res.count > 0;
}

// Revokes every live session of a user, optionally keeping the one whose
// token is `exceptToken` (the caller's own session). Returns the count.
export async function revokeUserSessions(conn: Q, userId: number, exceptToken?: string): Promise<number> {
  const keep = exceptToken && TOKEN_RE.test(exceptToken) ? sessionKey(exceptToken) : null;
  const res = await conn.exec(
    `UPDATE app_session SET revoked_at_UTC = now()
      WHERE user_id = ? AND revoked_at_UTC IS NULL${keep ? " AND id <> ?" : ""}`,
    keep ? [userId, keep] : [userId],
  );
  return res.count;
}

export async function deleteStaleSessions(): Promise<number> {
  const res = await db.exec(
    `DELETE FROM app_session
      WHERE expires_at_UTC < now() - (?::int * interval '1 day')
         OR revoked_at_UTC < now() - (?::int * interval '1 day')`,
    [SESSION_RETENTION_DAYS, SESSION_RETENTION_DAYS],
  );
  return res.count;
}

interface SessionRow {
  user_id: number;
  email: string;
  role: GlobalRoleName;
  must_change_password: boolean;
  expires_at_UTC: Date;
}

export async function loadActor(token: string | undefined): Promise<Actor | null> {
  if (!token || !TOKEN_RE.test(token)) return null;
  const rows = await db.query<SessionRow>(
    `SELECT s.user_id, u.email, u.role, u.must_change_password, s.expires_at_UTC
       FROM app_session s
       JOIN app_user u ON u.id = s.user_id
      WHERE s.id = ? AND s.revoked_at_UTC IS NULL AND s.expires_at_UTC > now()
        AND u.archived_at_UTC IS NULL AND u.login_enabled`,
    [sessionKey(token)],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    kind: "user", userId: Number(r.user_id), email: r.email, role: r.role,
    mustChangePassword: Boolean(r.must_change_password),
  };
}
