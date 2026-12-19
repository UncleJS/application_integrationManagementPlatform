// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Users: the one table of people (app_user). Users differ only in access:
// a global role (admin / editor / viewer, or "none" = project access only via
// role_assignment grants) and whether they may sign in (login_enabled, off by
// default). A project's People list is project_member; every per-project
// people link (roles, RACI, system / connection people) references a member.
import type { Queryable, Row } from "../db/client.ts";
import type { Actor } from "./context.ts";
import { auditSideEffect } from "./withAudit.ts";
import { generateTempPassword, hashPassword } from "../auth/passwords.ts";
import { ConflictError, ValidationError } from "../shared/errors.ts";
import { CHANNEL_TYPE, type ChannelType, type GlobalRoleName } from "../shared/enums.ts";
import { ownerOrg } from "./platformSettings.ts";

type Q = Pick<Queryable, "query">;

export interface AuditCtx { actor: Actor; requestId?: string | null }
// Audit context for user-level writes; projectId ties the entry to a project.
export interface UserAuditCtx extends AuditCtx { projectId?: number | null }

// Public user columns (never the password hash).
export const USER_COLS = `u.id, u.email, u.display_name, u.role, u.login_enabled, u.phone, u.org, u.department,
  u.notes, u.must_change_password, u.password_changed_at_UTC, u.last_login_at_UTC, u.redacted_at_UTC,
  u.archived_at_UTC, u.created_at_UTC, u.updated_at_UTC`;

// Contact field body keys -> app_user columns.
export const CONTACT_COLS = {
  displayName: "display_name", email: "email", phone: "phone",
  org: "org", department: "department", notes: "notes",
} as const;

export interface ChannelInput { type: ChannelType; handle: string; primary?: boolean }

export const normEmail = (e: string) => e.trim().toLowerCase();

// Active channels per user id, primary first.
export async function channelsByUser(q: Q, userIds: number[]): Promise<Map<number, Row[]>> {
  const out = new Map<number, Row[]>();
  if (userIds.length === 0) return out;
  const rows = await q.query(
    `SELECT id, user_id, channel_type, handle, is_primary FROM user_channel
      WHERE user_id IN (?) AND archived_at_UTC IS NULL ORDER BY user_id, is_primary DESC, id`,
    [[...new Set(userIds)]],
  );
  for (const r of rows) {
    const k = Number(r.user_id);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push({ id: Number(r.id), type: r.channel_type, handle: r.handle, primary: Boolean(r.is_primary) });
  }
  return out;
}

// Adds `channels` to each row (by row.id, or by `key`).
export async function withChannels<T extends Row>(q: Q, rows: T[], key = "id"): Promise<T[]> {
  const map = await channelsByUser(q, rows.map((r) => Number(r[key])));
  for (const r of rows) (r as Row).channels = map.get(Number(r[key])) ?? [];
  return rows;
}

export async function loadUser(q: Q, id: number): Promise<Row | undefined> {
  const rows = await q.query(`SELECT ${USER_COLS} FROM app_user u WHERE u.id = ?`, [id]);
  if (!rows[0]) return undefined;
  return (await withChannels(q, rows))[0];
}

// Validates a channel list: known type, non-empty handle, no duplicates, at
// most one primary. A single channel becomes primary.
export function normChannels(list: ChannelInput[]): ChannelInput[] {
  const seen = new Set<string>();
  const out: ChannelInput[] = [];
  for (const [i, c] of list.entries()) {
    if (!(CHANNEL_TYPE as readonly string[]).includes(c.type)) {
      throw new ValidationError(`channels[${i}].type is not a known channel type`, { field: `channels[${i}].type` });
    }
    const handle = String(c.handle ?? "").trim();
    if (!handle) throw new ValidationError(`channels[${i}].handle is required`, { field: `channels[${i}].handle` });
    if (handle.length > 255) throw new ValidationError(`channels[${i}].handle is too long`, { field: `channels[${i}].handle` });
    const k = `${c.type}|${handle.toLowerCase()}`;
    if (seen.has(k)) throw new ValidationError(`channels[${i}] is a duplicate`, { field: `channels[${i}]` });
    seen.add(k);
    out.push({ type: c.type, handle, primary: Boolean(c.primary) });
  }
  if (out.filter((c) => c.primary).length > 1) {
    throw new ValidationError("only one channel can be primary", { field: "channels" });
  }
  if (out.length === 1) out[0]!.primary = true;
  return out;
}

// Replaces the user's active channel set: rows no longer listed are archived,
// kept rows get the new primary flag, new rows are inserted. With `audit`,
// every changed user_channel row gets its own audit entry (before / after);
// any change also bumps app_user.updated_at_UTC.
export async function setChannels(
  conn: Queryable, userId: number, list: ChannelInput[], audit?: UserAuditCtx,
): Promise<void> {
  const want = normChannels(list);
  const cur = await conn.query(
    "SELECT * FROM user_channel WHERE user_id = ? AND archived_at_UTC IS NULL ORDER BY id FOR UPDATE", [userId],
  );
  const before = new Map(cur.map((r) => [Number(r.id), { ...r }]));
  const touched = new Map<number, "create" | "update" | "archive">();
  const mark = (id: unknown, action: "create" | "update" | "archive") => {
    const n = Number(id);
    if (touched.get(n) !== "create") touched.set(n, touched.get(n) === "archive" ? "archive" : action);
  };
  const key = (t: unknown, h: unknown) => `${t}|${String(h).toLowerCase()}`;
  const wantKeys = new Map(want.map((c) => [key(c.type, c.handle), c]));
  // Archive removed rows and clear primaries first (one active primary per user).
  for (const r of cur) {
    const w = wantKeys.get(key(r.channel_type, r.handle));
    if (!w) {
      await conn.exec(
        "UPDATE user_channel SET archived_at_UTC = now(), is_primary = false, updated_at_UTC = now() WHERE id = ?", [r.id],
      );
      mark(r.id, "archive");
    } else if (r.is_primary && !w.primary) {
      await conn.exec("UPDATE user_channel SET is_primary = false, updated_at_UTC = now() WHERE id = ?", [r.id]);
      mark(r.id, "update");
    }
  }
  const curKeys = new Map(cur.map((r) => [key(r.channel_type, r.handle), r]));
  for (const c of want) {
    const r = curKeys.get(key(c.type, c.handle));
    if (r) {
      if (c.primary && !r.is_primary) {
        await conn.exec("UPDATE user_channel SET is_primary = true, handle = ?, updated_at_UTC = now() WHERE id = ?", [c.handle, r.id]);
        mark(r.id, "update");
      } else if (r.handle !== c.handle) {
        await conn.exec("UPDATE user_channel SET handle = ?, updated_at_UTC = now() WHERE id = ?", [c.handle, r.id]);
        mark(r.id, "update");
      }
    } else {
      const id = await conn.insertReturningId(
        `INSERT INTO user_channel (user_id, channel_type, handle, is_primary, created_at_UTC, updated_at_UTC)
         VALUES (?, ?, ?, ?, now(), now())`,
        [userId, c.type, c.handle, Boolean(c.primary)],
      );
      mark(id, "create");
    }
  }
  if (touched.size === 0) return;
  await conn.exec("UPDATE app_user SET updated_at_UTC = now() WHERE id = ?", [userId]);
  if (!audit) return;
  for (const [id, action] of touched) {
    await auditSideEffect(conn, {
      actor: audit.actor, requestId: audit.requestId, projectId: audit.projectId ?? null,
      entityType: "user_channel", table: "user_channel", entityId: id, action,
      before: action === "create" ? null : before.get(id) ?? null,
    });
  }
}

export interface NewUser {
  email: string;
  displayName: string;
  role?: GlobalRoleName;
  loginEnabled?: boolean;
  password?: string;
  phone?: string | null;
  org?: string | null;
  department?: string | null;
  notes?: string | null;
  channels?: ChannelInput[];
}

// Creates a user. Without a password a random strong one is generated; the
// clear password is returned once and never stored. The user must change it
// at first sign-in. org defaults to the platform owner's company. A duplicate
// active email is 409.
export async function createUser(
  conn: Queryable, u: NewUser, audit?: UserAuditCtx,
): Promise<{ id: number; password: string }> {
  const email = normEmail(u.email);
  const displayName = u.displayName.trim();
  if (displayName === "") throw new ValidationError("displayName is required", { field: "displayName" });
  const dup = await conn.query("SELECT id FROM app_user WHERE lower(email) = ? AND archived_at_UTC IS NULL", [email]);
  if (dup[0]) throw new ConflictError("email_in_use", { userId: Number(dup[0].id), message: "a user with this email already exists" });
  const password = u.password ?? generateTempPassword();
  const org = u.org === undefined || u.org === null || u.org === "" ? await ownerOrg(conn) : u.org;
  const id = await conn.insertReturningId(
    `INSERT INTO app_user (email, display_name, password_hash, role, login_enabled, phone, org, department, notes,
                           must_change_password, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, true, now(), now())`,
    [email, displayName, await hashPassword(password), u.role ?? "none", Boolean(u.loginEnabled),
      u.phone ?? null, org ?? null, u.department ?? null, u.notes ?? null],
  );
  if (u.channels?.length) await setChannels(conn, id, u.channels, audit);
  return { id, password };
}

// Active user with this email (case-insensitive), or undefined.
export async function findUserByEmail(q: Q, email: string): Promise<Row | undefined> {
  const rows = await q.query(
    "SELECT id, archived_at_UTC, redacted_at_UTC FROM app_user WHERE lower(email) = ? AND archived_at_UTC IS NULL",
    [normEmail(email)],
  );
  return rows[0];
}

export async function activeMembershipId(q: Q, projectId: number, userId: number, lock = false): Promise<number | null> {
  const rows = await q.query(
    `SELECT id FROM project_member WHERE project_id = ? AND user_id = ? AND archived_at_UTC IS NULL
      LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [projectId, userId],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

// Adds the user to the project's People list (no-op when already a member).
// 422 for a missing, archived or redacted user. Audited when `audit` is given.
export async function addMember(
  conn: Queryable, projectId: number, userId: number, audit?: AuditCtx,
): Promise<{ id: number; created: boolean }> {
  const u = await conn.query(
    "SELECT id FROM app_user WHERE id = ? AND archived_at_UTC IS NULL AND redacted_at_UTC IS NULL", [userId],
  );
  if (!u[0]) throw new ValidationError("userId must reference an active user", { field: "userId", id: userId });
  const existing = await activeMembershipId(conn, projectId, userId, true);
  if (existing != null) return { id: existing, created: false };
  // A concurrent add of the same user can commit between the check above and
  // this insert; ON CONFLICT (the active-membership partial unique index)
  // turns that into "already a member" instead of a 23505 / 409.
  const ins = await conn.query(
    `INSERT INTO project_member (project_id, user_id, created_at_UTC, updated_at_UTC) VALUES (?, ?, now(), now())
     ON CONFLICT (project_id, user_id) WHERE archived_at_UTC IS NULL DO NOTHING
     RETURNING id`,
    [projectId, userId],
  );
  if (!ins[0]) {
    const winner = await activeMembershipId(conn, projectId, userId);
    if (winner == null) throw new ConflictError("membership changed concurrently; retry");
    return { id: winner, created: false };
  }
  const id = Number(ins[0].id);
  if (audit) {
    await auditSideEffect(conn, {
      ...audit, entityType: "project_member", table: "project_member", entityId: id, action: "create", projectId,
    });
  }
  return { id, created: true };
}
