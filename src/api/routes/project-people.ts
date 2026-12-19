// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// /projects/:projectId/people: the project's People list. Every entry is a
// user (app_user) with a project_member row; `:id` is the user id. Project
// writers add existing users or create new ones (role "none", login off,
// generated password never shown here). Contact details are edited by an
// admin, or by the project's integration manager for users who have no
// application access (role "none", login off) who are not on projects of
// another client. Removing a member keeps the
// links made earlier, but no new links can point at a former member.
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { auditSideEffect, withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { effectiveProjectRank, projectRoleFromRank, userGrantsSql } from "../../repo/rbac.ts";
import {
  CONTACT_COLS, activeMembershipId, addMember, createUser, findUserByEmail, normEmail, setChannels,
  withChannels, type ChannelInput,
} from "../../repo/users.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { authPlugin, isAdmin, requireProjectManage, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { pickCols, safeCol } from "../crud.ts";
import { numericParams, pageClause, paginationQuery, parsePagination } from "../pagination.ts";
import { contactFields } from "./admin-users.ts";

type Q = Pick<Queryable, "query">;
type Ctx = {
  params: Record<string, number>; body: Record<string, unknown>; query: Record<string, string | undefined>;
  actor: Actor; requestId: string | null; set: { status?: number | string };
};

const tags = ["people"];
const listParams = numericParams("projectId");
const itemParams = numericParams("projectId", "id");

const likeArg = (s: string) => `%${s.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

// One row per user who is or was on the project: the latest membership wins.
// archived_at_UTC / created_at_UTC are the membership's (removed / added);
// user_archived_at_UTC is the user's own deactivation.
const MEMBER_SELECT = `
  SELECT DISTINCT ON (u.id) u.id, u.email, u.display_name, u.role, u.login_enabled, u.phone, u.org, u.department,
         u.notes, u.redacted_at_UTC, u.archived_at_UTC AS user_archived_at_UTC,
         m.id AS membership_id, m.project_id, m.created_at_UTC, m.archived_at_UTC
    FROM project_member m JOIN app_user u ON u.id = m.user_id
   WHERE m.project_id = ?`;
const MEMBER_ORDER = "ORDER BY u.id, m.archived_at_UTC IS NOT NULL, m.id DESC";

// Adds the effective project access to each row: "admin" for global admins,
// else the highest grant (integration_manager / editor / viewer), or null.
async function withAccess(projectId: number, rows: Row[]): Promise<Row[]> {
  for (const r of rows) {
    r.project_access = r.role === "admin"
      ? "admin"
      : projectRoleFromRank(await effectiveProjectRank(Number(r.id), projectId));
  }
  return rows;
}

async function loadMember(q: Q, projectId: number, userId: number): Promise<Row | undefined> {
  const rows = await q.query(`${MEMBER_SELECT} AND u.id = ? ${MEMBER_ORDER}`, [projectId, userId]);
  if (!rows[0]) return undefined;
  return (await withAccess(projectId, await withChannels(q, rows)))[0];
}

async function mustLoadMember(q: Q, projectId: number, userId: number): Promise<Row> {
  const r = await loadMember(q, projectId, userId);
  if (!r) throw new NotFoundError(`person #${userId} not found`);
  return r;
}

// True when the user is an active member of, or holds a grant (direct or via
// a group) on, a project or client outside this project's client. Projects
// without a client count as their own island: any other project is outside.
// The user directory is shared, so an integration manager of one client must
// not rewrite the contact details of people other clients rely on.
export async function usedOutsideProjectClient(q: Q, projectId: number, userId: number): Promise<boolean> {
  const p = await q.query("SELECT client_id FROM project WHERE id = ?", [projectId]);
  const clientId = p[0]?.client_id == null ? null : Number(p[0].client_id);
  const otherProject = clientId == null ? "TRUE" : "p.client_id IS DISTINCT FROM ?";
  const otherClient = clientId == null ? "TRUE" : "g.client_id <> ?";
  const cid = clientId == null ? [] : [clientId];
  const g = userGrantsSql(userId);
  const rows = await q.query(
    `SELECT (EXISTS (SELECT 1 FROM project_member m JOIN project p ON p.id = m.project_id
                      WHERE m.user_id = ? AND m.archived_at_UTC IS NULL AND m.project_id <> ? AND ${otherProject})
          OR EXISTS (SELECT 1 FROM (${g.sql}) g LEFT JOIN project p ON p.id = g.project_id
                      WHERE (g.scope_type = 'project' AND g.project_id <> ? AND ${otherProject})
                         OR (g.scope_type = 'client' AND ${otherClient}))) AS outside`,
    [userId, projectId, ...cid, ...g.params, projectId, ...cid, ...cid],
  );
  return Boolean(rows[0]?.outside);
}

// Admins edit anyone. The project's integration manager edits users without
// application access (role none, login off) who are not used by another
// client; everyone else gets 403.
async function requireContactEdit(actor: Actor, projectId: number, user: Row, q: Q = db): Promise<void> {
  if (isAdmin(actor)) return;
  await requireProjectManage(actor, projectId);
  if (user.role !== "none" || user.login_enabled) {
    throw new ForbiddenError("only an admin can edit a user who can sign in or has application access (Admin › Users)");
  }
  if (await usedOutsideProjectClient(q, projectId, Number(user.id))) {
    throw new ForbiddenError("this person is also on projects of another client; only an admin can edit their contact details");
  }
}

// Adds `contact_editable`: whether the actor may edit the row's contact
// details (the same rule as requireContactEdit), so the UI can show a form or
// a read-only view.
async function withEditable(actor: Actor, projectId: number, rows: Row[]): Promise<Row[]> {
  const admin = isAdmin(actor);
  const manager = admin || actor.kind === "system"
    ? true
    : projectRoleFromRank(await effectiveProjectRank(actor.userId, projectId)) === "integration_manager";
  for (const r of rows) {
    r.contact_editable = admin || (manager && r.role === "none" && !r.login_enabled
      && !(await usedOutsideProjectClient(db, projectId, Number(r.id))));
  }
  return rows;
}

const newUserBody = {
  email: t.String({ format: "email", maxLength: 255 }),
  displayName: t.String({ minLength: 1, maxLength: 255 }),
  ...contactFields,
};

export const projectPeopleRoutes = new Elysia({ name: "project-people" })
  .use(authPlugin())
  .get("/projects/:projectId/people", async (ctx) => {
    const { params, query, actor } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    await requireProjectRead(actor, projectId);
    const former = query.includeFormer === "true";
    const rows = await db.query(
      `SELECT * FROM (${MEMBER_SELECT} ${MEMBER_ORDER}) x
        ${former ? "" : "WHERE x.archived_at_UTC IS NULL"}
        ORDER BY x.archived_at_UTC IS NOT NULL, lower(x.display_name), x.id${pageClause(parsePagination(query))}`,
      [projectId],
    );
    return withEditable(actor, projectId, await withAccess(projectId, await withChannels(db, rows)));
  }, {
    params: listParams,
    query: t.Object({ ...paginationQuery.properties, includeFormer: t.Optional(t.String()) }),
    detail: { tags, summary: "List the project's people (users); includeFormer=true adds removed members" },
  })
  .get("/projects/:projectId/people/candidates", async (ctx) => {
    const { params, query, actor } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    await requireProjectWrite(actor, projectId);
    const raw = Number(query.limit ?? 10);
    const limit = Math.min(Math.max(Number.isFinite(raw) ? Math.floor(raw) : 10, 1), 50);
    const args: unknown[] = [projectId];
    let where = "";
    const q = query.q?.trim();
    if (q) {
      where = " AND (lower(u.display_name) LIKE ? OR lower(u.email) LIKE ? OR lower(COALESCE(u.org, '')) LIKE ?)";
      args.push(likeArg(q), likeArg(q), likeArg(q));
    }
    return db.query(
      `SELECT u.id, u.display_name, u.email, u.org, u.role, u.login_enabled FROM app_user u
        WHERE u.archived_at_UTC IS NULL AND u.redacted_at_UTC IS NULL
          AND NOT EXISTS (SELECT 1 FROM project_member m
                           WHERE m.project_id = ? AND m.user_id = u.id AND m.archived_at_UTC IS NULL)${where}
        ORDER BY lower(u.display_name), u.id LIMIT ${limit}`,
      args,
    );
  }, {
    params: listParams,
    query: t.Object({ q: t.Optional(t.String({ maxLength: 255 })), limit: t.Optional(t.String()) }),
    detail: { tags, summary: "Search users who are not yet on the project (project editor or higher)" },
  })
  .get("/projects/:projectId/people/:id", async (ctx) => {
    const { params, actor } = ctx as unknown as Ctx;
    await requireProjectRead(actor, params.projectId!);
    return (await withEditable(actor, params.projectId!, [await mustLoadMember(db, params.projectId!, params.id!)]))[0];
  }, { params: itemParams, detail: { tags, summary: "Get one person (a current or former member)" } })
  .post("/projects/:projectId/people", async (ctx) => {
    const { params, body, actor, requestId, set } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    await requireProjectWrite(actor, projectId);
    const b = body as { userId?: number; email?: string; displayName?: string } & Record<string, unknown>;
    if (b.userId == null && (b.email == null || b.displayName == null)) {
      throw new ValidationError("give userId, or email and displayName for a new user", { fields: ["userId", "email", "displayName"] });
    }
    const res = await withAudit({
      actor, entityType: "project_member", action: "create", table: "project_member", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        let userId = b.userId;
        let createdUser = false;
        if (userId == null) {
          // An existing user with this email is reused as is (their details are not changed).
          const existing = await findUserByEmail(conn, normEmail(b.email!));
          if (existing) {
            if (existing.redacted_at_UTC != null) throw new ValidationError("user_redacted", { field: "email" });
            userId = Number(existing.id);
          } else {
            // Org defaults to the project's client; without a client, createUser
            // falls back to the platform owner's company.
            let org = typeof b.org === "string" ? b.org.trim() : "";
            if (org === "") {
              const c = await conn.query(
                "SELECT c.name FROM project p JOIN client c ON c.id = p.client_id WHERE p.id = ?", [projectId],
              );
              org = c[0] ? String(c[0].name) : "";
            }
            userId = (await createUser(conn, {
              email: b.email!, displayName: b.displayName!, role: "none", loginEnabled: false,
              phone: b.phone as string | null | undefined, org: org || null,
              department: b.department as string | null | undefined, notes: b.notes as string | null | undefined,
              channels: b.channels as ChannelInput[] | undefined,
            }, { actor, requestId, projectId })).id;
            createdUser = true;
            // The new user row is audited too (the enclosing write audits the membership).
            await auditSideEffect(conn, {
              actor, requestId, projectId, entityType: "app_user", table: "app_user", entityId: userId, action: "create",
            });
          }
        }
        const m = await addMember(conn, projectId, userId);
        if (!m.created) throw new ConflictError("already_member", { userId, membershipId: m.id });
        return { id: m.id, userId, createdUser };   // id: the audited project_member row
      },
    });
    set.status = 201;
    const [member] = await withEditable(actor, projectId, [await mustLoadMember(db, projectId, res.userId)]);
    return { ...member, createdUser: res.createdUser };
  }, {
    params: listParams,
    body: t.Object({
      userId: t.Optional(t.Integer({ minimum: 1 })),
      email: t.Optional(newUserBody.email),
      displayName: t.Optional(newUserBody.displayName),
      ...contactFields,
    }),
    detail: {
      tags,
      summary: "Add a user to the project: { userId }, or { email, displayName, ... } (an existing email reuses that user; "
        + "otherwise a new user with project access only and login off is created)",
    },
  })
  .patch("/projects/:projectId/people/:id", async (ctx) => {
    const { params, body, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.id!;
    await requireProjectRead(actor, projectId);
    const cols = pickCols(body, CONTACT_COLS);
    for (const k of ["display_name", "email"]) {
      if (k in cols && (cols[k] == null || String(cols[k]).trim() === "")) {
        throw new ValidationError(`${k === "email" ? "email" : "displayName"} is required`, { field: k });
      }
    }
    if (typeof cols.email === "string") cols.email = normEmail(cols.email);
    if (typeof cols.display_name === "string") cols.display_name = cols.display_name.trim();
    return withAudit({
      actor, entityType: "app_user", entityId: id, action: "update", table: "app_user", projectId, requestId,
      run: async (conn) => {
        const cur = await mustLoadMember(conn, projectId, id);
        await requireContactEdit(actor, projectId, cur, conn);
        // Non-admins edit only current members (not people already removed).
        if (!isAdmin(actor) && (await activeMembershipId(conn, projectId, id)) == null) {
          throw new ForbiddenError(`person #${id} is no longer on the project; only an admin can edit them`);
        }
        if (cur.user_archived_at_UTC != null) throw new ConflictError(`user #${id} is archived`);
        await assertProjectWritable(conn, projectId);
        const keys = Object.keys(cols);
        if (keys.length) {
          await conn.exec(
            `UPDATE app_user SET ${keys.map((k) => `${safeCol(k)} = ?`).join(", ")}, updated_at_UTC = now() WHERE id = ?`,
            [...keys.map((k) => cols[k]), id],
          );
        }
        if (body.channels !== undefined) await setChannels(conn, id, body.channels as ChannelInput[], { actor, requestId, projectId });
        return mustLoadMember(conn, projectId, id);
      },
    });
  }, {
    params: itemParams,
    body: t.Object({
      email: t.Optional(newUserBody.email),
      displayName: t.Optional(newUserBody.displayName),
      ...contactFields,
    }),
    detail: { tags, summary: "Edit a person's contact details and channels (admin; IM for users without application access)" },
  })
  .post("/projects/:projectId/people/:id/archive", async (ctx) => {
    const { params, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.id!;
    await requireProjectWrite(actor, projectId);
    // The membership id is looked up first so the audit entry records the
    // project_member row (before and after), not the user id.
    const current = await activeMembershipId(db, projectId, id);
    if (current == null) throw new NotFoundError(`person #${id} is not on the project`);
    await withAudit({
      actor, entityType: "project_member", entityId: current, action: "archive", table: "project_member", projectId, requestId,
      run: async (conn) => {
        const mid = await activeMembershipId(conn, projectId, id, true);
        if (mid !== current) throw new NotFoundError(`person #${id} is not on the project`);
        await assertProjectWritable(conn, projectId);
        await conn.exec("UPDATE project_member SET archived_at_UTC = now(), updated_at_UTC = now() WHERE id = ?", [mid]);
      },
    });
    return mustLoadMember(db, projectId, id);
  }, { params: itemParams, detail: { tags, summary: "Remove a person from the project (existing links stay)" } })
  .post("/projects/:projectId/people/:id/restore", async (ctx) => {
    const { params, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.id!;
    await requireProjectWrite(actor, projectId);
    await withAudit({
      actor, entityType: "project_member", action: "create", table: "project_member", projectId, requestId,
      run: async (conn) => {
        await mustLoadMember(conn, projectId, id);
        await assertProjectWritable(conn, projectId);
        const m = await addMember(conn, projectId, id);
        if (!m.created) throw new ConflictError(`person #${id} is already on the project`);
        return { id: m.id };   // the audited project_member row
      },
    });
    return mustLoadMember(db, projectId, id);
  }, { params: itemParams, detail: { tags, summary: "Add a former member back to the project" } });
