// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { hashPassword, verifyPassword } from "../../auth/passwords.ts";
import { SESSION_COOKIE, createSession, loadActor, revokeSession } from "../../auth/sessions.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { TooManyRequestsError, UnauthorizedError } from "../../shared/errors.ts";

const IS_PROD = process.env.IMP_NODE_ENV === "production";

interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  display_name: string;
  password_hash: string;
  role: "admin" | "editor" | "viewer";
}

// ── login rate limit: failed attempts per (client IP, email) per window ──
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
function maxAttempts(): number {
  const n = Number(process.env.IMP_LOGIN_MAX_ATTEMPTS ?? "10");
  return Number.isInteger(n) && n > 0 ? n : 10;
}
const failures = new Map<string, number[]>();

function recentFailures(key: string, now: number): number[] {
  const list = (failures.get(key) ?? []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (list.length) failures.set(key, list); else failures.delete(key);
  return list;
}
function pruneFailures(now: number): void {
  if (failures.size < 10_000) return;
  for (const key of [...failures.keys()]) recentFailures(key, now);
}

// Constant-ish time for unknown users: verify against a real argon2 hash.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(`dummy-${crypto.randomUUID()}`);
  return dummyHash;
}

function isHttps(request: Request): boolean {
  if (new URL(request.url).protocol === "https:") return true;
  return (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() === "https";
}

export const authRoutes = new Elysia({ name: "auth-routes" })
  .post(
    "/auth/login",
    async ({ body, cookie, request, server, set }) => {
      const email = body.email.trim().toLowerCase();
      const ip = server?.requestIP(request)?.address ?? "unknown";
      const key = `${ip}|${email}`;
      const now = Date.now();
      pruneFailures(now);
      if (recentFailures(key, now).length >= maxAttempts()) {
        throw new TooManyRequestsError("too many login attempts; try again later");
      }

      const [rows] = await rawPool.query<UserRow[]>(
        `SELECT id, email, display_name, password_hash, role FROM app_user
          WHERE email = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1`,
        [email],
      );
      const u = rows[0];
      let ok = false;
      if (u) ok = await verifyPassword(body.password, u.password_hash);
      else await verifyPassword(body.password, await getDummyHash());
      if (!u || !ok) {
        failures.set(key, [...recentFailures(key, now), now]);
        throw new UnauthorizedError("invalid credentials");
      }
      failures.delete(key);

      const presented = cookie[SESSION_COOKIE]?.value as string | undefined;
      const session = await withAudit({
        actor: { kind: "user", userId: u.id, email: u.email, role: u.role },
        entityType: "app_user",
        entityId: u.id,
        action: "login",
        run: async (conn) => {
          // Session fixation: a session presented at login is revoked.
          if (presented) await revokeSession(presented, conn);
          const s = await createSession(conn, u.id);
          await conn.query("UPDATE app_user SET last_login_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [u.id]);
          return s;
        },
      });
      cookie[SESSION_COOKIE]?.set({
        value: session.token,
        httpOnly: true,
        path: "/",
        sameSite: "lax",
        secure: IS_PROD || isHttps(request),
        expires: session.expiresAtUTC,
      });
      set.status = 200;
      return { id: u.id, email: u.email, displayName: u.display_name, role: u.role };
    },
    {
      body: t.Object({
        email: t.String({ format: "email", maxLength: 255 }),
        password: t.String({ minLength: 1, maxLength: 256 }),
      }),
      detail: { tags: ["auth"], summary: "Log in with email + password" },
    },
  )
  .post(
    "/auth/logout",
    async ({ cookie, set }) => {
      const token = cookie[SESSION_COOKIE]?.value as string | undefined;
      if (token) {
        const actor = await loadActor(token);
        if (actor && actor.kind === "user") {
          await withAudit({
            actor, entityType: "app_user", entityId: actor.userId, action: "logout",
            run: async (conn) => { await revokeSession(token, conn); },
          });
        } else {
          await revokeSession(token);
        }
      }
      cookie[SESSION_COOKIE]?.remove();
      set.status = 204;
    },
    { detail: { tags: ["auth"], summary: "Log out / revoke session" } },
  )
  .get(
    "/auth/me",
    async ({ cookie }) => {
      const actor = await loadActor(cookie[SESSION_COOKIE]?.value as string | undefined);
      if (!actor) throw new UnauthorizedError();
      return actor;
    },
    { detail: { tags: ["auth"], summary: "Inspect the current session" } },
  );
