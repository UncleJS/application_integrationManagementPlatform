// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db } from "../../db/client.ts";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hashPassword, verifyPassword } from "../../auth/passwords.ts";
import { SESSION_COOKIE, createSession, loadActor, revokeSession, revokeUserSessions } from "../../auth/sessions.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { clientRoleFromRank, effectiveClientRoleSql, effectiveProjectRoleSql, projectRoleFromRank } from "../../repo/rbac.ts";
import { TooManyRequestsError, UnauthorizedError, ValidationError } from "../../shared/errors.ts";
import type { GlobalRoleName } from "../../shared/enums.ts";

const IS_PROD = process.env.IMP_NODE_ENV === "production";

interface UserRow {
  id: number;
  email: string;
  display_name: string;
  password_hash: string;
  role: GlobalRoleName;
  must_change_password: boolean;
  login_enabled: boolean;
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

      const rows = await db.query<UserRow>(
        `SELECT id, email, display_name, password_hash, role, must_change_password, login_enabled FROM app_user
          WHERE lower(email) = lower(?) AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1`,
        [email],
      );
      const u = rows[0];
      let ok = false;
      if (u) ok = await verifyPassword(body.password, u.password_hash);
      else await verifyPassword(body.password, await getDummyHash());
      // Login off is reported exactly like a wrong password (no account probing).
      if (!u || !ok || !u.login_enabled) {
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
          await conn.exec("UPDATE app_user SET last_login_at_UTC = now() WHERE id = ?", [u.id]);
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
      return {
        id: u.id, email: u.email, displayName: u.display_name, role: u.role,
        mustChangePassword: Boolean(u.must_change_password),
      };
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
  .post(
    "/auth/password",
    async ({ body, cookie, request, server }) => {
      const token = cookie[SESSION_COOKIE]?.value as string | undefined;
      const actor = await loadActor(token);
      if (!actor || actor.kind !== "user") throw new UnauthorizedError();
      const ip = server?.requestIP(request)?.address ?? "unknown";
      const key = `pw|${ip}|${actor.userId}`;
      const now = Date.now();
      pruneFailures(now);
      if (recentFailures(key, now).length >= maxAttempts()) {
        throw new TooManyRequestsError("too many attempts; try again later");
      }
      const rows = await db.query<Pick<UserRow, "password_hash">>("SELECT password_hash FROM app_user WHERE id = ?", [actor.userId]);
      const hash = rows[0]?.password_hash;
      if (!hash || !(await verifyPassword(body.currentPassword, hash))) {
        failures.set(key, [...recentFailures(key, now), now]);
        throw new ValidationError("current_password_incorrect");
      }
      failures.delete(key);
      if (body.newPassword === body.currentPassword) throw new ValidationError("new_password_must_differ");
      const newHash = await hashPassword(body.newPassword);
      await withAudit({
        actor, entityType: "app_user", entityId: actor.userId, action: "update", table: "app_user",
        run: async (conn) => {
          await conn.exec(
            `UPDATE app_user SET password_hash = ?, must_change_password = false,
                    password_changed_at_UTC = now(), updated_at_UTC = now()
              WHERE id = ?`,
            [newHash, actor.userId],
          );
          // Every other session of this user is signed out.
          await revokeUserSessions(conn, actor.userId, token);
        },
      });
      return { ok: true as const };
    },
    {
      body: t.Object({
        currentPassword: t.String({ minLength: 1, maxLength: MAX_PASSWORD_LENGTH }),
        newPassword: t.String({ minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH }),
      }),
      detail: { tags: ["auth"], summary: "Change your own password (clears a forced password change)" },
    },
  )
  .get(
    "/auth/me",
    async ({ cookie }) => {
      const actor = await loadActor(cookie[SESSION_COOKIE]?.value as string | undefined);
      if (!actor || actor.kind !== "user") throw new UnauthorizedError();
      const urows = await db.query("SELECT display_name FROM app_user WHERE id = ?", [actor.userId]);
      let clients: Array<{ clientId: number; role: string }>;
      let projects: Array<{ projectId: number; role: string }>;
      if (actor.role === "admin") {
        const c = await db.query("SELECT id FROM client WHERE archived_at_UTC IS NULL ORDER BY id");
        const p = await db.query("SELECT id FROM project ORDER BY id");
        clients = c.map((r) => ({ clientId: Number(r.id), role: "client_admin" }));
        projects = p.map((r) => ({ projectId: Number(r.id), role: "integration_manager" }));
      } else {
        const c = effectiveClientRoleSql(actor.userId);
        const e = effectiveProjectRoleSql(actor.userId);
        const cr = await db.query(`SELECT * FROM (${c.sql}) c ORDER BY c.client_id`, c.params);
        const pr = await db.query(`SELECT * FROM (${e.sql}) e ORDER BY e.project_id`, e.params);
        clients = cr.map((r) => ({ clientId: Number(r.client_id), role: clientRoleFromRank(Number(r.rnk))! }));
        projects = pr.map((r) => ({ projectId: Number(r.project_id), role: projectRoleFromRank(Number(r.rnk))! }));
      }
      return {
        kind: "user" as const,
        userId: actor.userId,
        email: actor.email,
        displayName: String(urows[0]?.display_name ?? actor.email),
        role: actor.role,
        mustChangePassword: actor.mustChangePassword === true,
        clients,
        projects,
        managedProjectIds: projects.filter((p) => p.role === "integration_manager").map((p) => p.projectId),
      };
    },
    { detail: { tags: ["auth"], summary: "Inspect the current session (user, effective client and project roles)" } },
  );
