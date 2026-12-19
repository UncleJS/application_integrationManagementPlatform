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
import { peerIp } from "../../shared/net.ts";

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

// ── login rate limit ────────────────────────────────────────────────────────
// Every login attempt is recorded in login_attempt (migration 0006) BEFORE the
// password is checked, so parallel guesses can't all slip in under the limit
// and the count survives restarts and is shared by every app instance.
//   per account: failed attempts for the email since its last success
//                (IMP_LOGIN_MAX_ATTEMPTS, default 10)
//   per client IP: failed attempts from the address, any email
//                (IMP_LOGIN_MAX_ATTEMPTS_PER_IP, default 5 x per account)
// both within IMP_LOGIN_WINDOW_MINUTES (default 15). Rows older than a day are
// pruned opportunistically.
function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name] ?? "");
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
function maxAttempts(): number { return envInt("IMP_LOGIN_MAX_ATTEMPTS", 10); }
function maxAttemptsPerIp(): number { return envInt("IMP_LOGIN_MAX_ATTEMPTS_PER_IP", maxAttempts() * 5); }
function windowMinutes(): number { return envInt("IMP_LOGIN_WINDOW_MINUTES", 15); }

const PRUNE_EVERY_MS = 10 * 60 * 1000;
let lastPrune = 0;
async function maybePruneAttempts(): Promise<void> {
  const now = Date.now();
  if (now - lastPrune < PRUNE_EVERY_MS) return;
  lastPrune = now;
  // Rate-limit bookkeeping, not configuration data: deleting old rows is fine.
  await db.exec("DELETE FROM login_attempt WHERE attempted_at_UTC < now() - interval '1 day'");
}

// Records the attempt (as failed until proven otherwise) and returns its id,
// or throws 429. Hard limits apply per (address, account) and per address, so
// nobody can lock someone else out from another address. Failures on the
// account from all addresses only slow the login down (up to
// ACCOUNT_DELAY_MAX_MS), which blunts a distributed guess without a lockout.
// A refused attempt is not kept, so retrying does not extend the block.
const ACCOUNT_DELAY_STEP_MS = 250;
const ACCOUNT_DELAY_MAX_MS = 3000;
async function recordLoginAttempt(email: string, ip: string): Promise<number> {
  await maybePruneAttempts();
  const ins = await db.query<{ id: number | string }>(
    "INSERT INTO login_attempt (email_norm, ip, succeeded) VALUES (?, ?, false) RETURNING id",
    [email, ip],
  );
  const id = Number(ins[0]!.id);
  const mins = windowMinutes();
  // Failures since the last success count; the window bounds them. For one
  // address that is its own last success on the account (the owner signing in
  // elsewhere does not reset an attacker's count), for the account any success.
  const recent = (sameIp: boolean) => `NOT succeeded AND attempted_at_UTC > now() - make_interval(mins => ?::int)
           AND id > COALESCE((SELECT max(id) FROM login_attempt WHERE email_norm = ?${sameIp ? " AND ip = ?" : ""} AND succeeded), 0)`;
  const rows = await db.query<{ by_pair: number; by_account: number; by_ip: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM login_attempt WHERE email_norm = ? AND ip = ? AND ${recent(true)}) AS by_pair,
       (SELECT COUNT(*)::int FROM login_attempt WHERE email_norm = ? AND ${recent(false)}) AS by_account,
       (SELECT COUNT(*)::int FROM login_attempt
         WHERE ip = ? AND NOT succeeded
           AND attempted_at_UTC > now() - make_interval(mins => ?::int)) AS by_ip`,
    [email, ip, mins, email, ip, email, mins, email, ip, mins],
  );
  const r = rows[0];
  // The counts include this attempt: the first `max` failures are answered
  // normally, the next one is refused without checking the password.
  if (Number(r?.by_pair ?? 0) > maxAttempts() || Number(r?.by_ip ?? 0) > maxAttemptsPerIp()) {
    await db.exec("DELETE FROM login_attempt WHERE id = ?", [id]);
    throw new TooManyRequestsError("too many login attempts; try again later");
  }
  const excess = Number(r?.by_account ?? 0) - maxAttempts();
  if (excess > 0) await Bun.sleep(Math.min(ACCOUNT_DELAY_MAX_MS, excess * ACCOUNT_DELAY_STEP_MS));
  return id;
}

// In-memory limiter for wrong current passwords on /auth/password (the caller
// is already signed in, so this only slows down a stolen session).
const PW_WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, number[]>();

function recentFailures(key: string, now: number): number[] {
  const list = (failures.get(key) ?? []).filter((ts) => now - ts < PW_WINDOW_MS);
  if (list.length) failures.set(key, list); else failures.delete(key);
  return list;
}
function pruneFailures(now: number): void {
  if (failures.size < 10_000) return;
  for (const key of [...failures.keys()]) recentFailures(key, now);
}

// Headers set by a reverse proxy are only believed when IMP_TRUSTED_PROXY=1
// (the app is reachable only through that proxy); otherwise any client could
// pick its own address or claim HTTPS.
function trustProxy(): boolean { return process.env.IMP_TRUSTED_PROXY === "1"; }

type PeerSource = { requestIP(request: Request): { address: string } | null } | null | undefined;

export function clientIp(request: Request, server: PeerSource): string {
  if (trustProxy()) {
    // The rightmost entry is the one the trusted proxy appended (the peer it
    // saw); entries left of it come from the client and can be forged.
    const last = (request.headers.get("x-forwarded-for") ?? "").split(",").map((v) => v.trim()).filter(Boolean).pop();
    if (last) return last.slice(0, 64);
  }
  return peerIp.get(request) ?? server?.requestIP(request)?.address ?? "unknown";
}

// Constant-ish time for unknown users: verify against a real argon2 hash.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(`dummy-${crypto.randomUUID()}`);
  return dummyHash;
}

function isHttps(request: Request): boolean {
  if (new URL(request.url).protocol === "https:") return true;
  if (!trustProxy()) return false;
  return (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() === "https";
}

export const authRoutes = new Elysia({ name: "auth-routes" })
  .post(
    "/auth/login",
    async ({ body, cookie, request, server, set }) => {
      const email = body.email.trim().toLowerCase();
      const attemptId = await recordLoginAttempt(email, clientIp(request, server));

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
        throw new UnauthorizedError("invalid credentials");
      }
      // A success resets the per-account count (failures before it no longer
      // count against the account).
      await db.exec("UPDATE login_attempt SET succeeded = true WHERE id = ?", [attemptId]);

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
      const key = `pw|${clientIp(request, server)}|${actor.userId}`;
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
