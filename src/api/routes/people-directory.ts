// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Central people directory and project membership.
//   global contacts  /people                    read: any user; write: platform admin
//   client contacts  /clients/:clientId/people  read: anyone who sees the client; write: client_admin
// A project uses a central person through a membership:
//   GET  /projects/:projectId/people/directory          candidates to add (project write)
//   POST /projects/:projectId/people/members            add { personId } or { userId }
//   POST /projects/:projectId/people/members/:id/archive remove (links stay)
//   POST /projects/:projectId/people/:id/promote        own person -> client / global contact
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import {
  PEOPLE_COLS, activeMembershipId, centralPersonError, findOrCreateGlobalPersonForUser, insertMembership,
  loadPersonOnProject,
} from "../../repo/people.ts";
import { ownerOrg } from "../../repo/platformSettings.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import {
  authPlugin, isAdmin, requireAdmin, requireClientAdmin, requireClientRead, requireProjectWrite, visibleProjectsFilter,
} from "../auth.ts";
import { pickCols, safeCol } from "../crud.ts";
import { numericParams, pageClause, parsePagination } from "../pagination.ts";
import { peopleBody, peoplePatchBody } from "./project-people.ts";

type Q = Pick<PoolConnection, "query">;
type Ctx = {
  params: Record<string, number>; body: Record<string, unknown>; query: Record<string, string | undefined>;
  actor: Actor; requestId: string | null; set: { status?: number | string };
};

const tags = ["people"];
const ENTITY = "person";

const likeArg = (s: string) => `%${s.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

// ── Directory scopes ─────────────────────────────────────────────────────────

interface ScopeDef {
  type: "global" | "client";
  base: string;
  parent: "clientId" | null;
  read: (actor: Actor, parentId: number | null) => Promise<unknown>;
  write: (actor: Actor, parentId: number | null) => Promise<unknown>;
  assertWritable: (conn: Q, parentId: number | null) => Promise<void>;
  where: (parentId: number | null) => { sql: string; params: unknown[] };
}

const GLOBAL: ScopeDef = {
  type: "global",
  base: "/people",
  parent: null,
  read: async () => undefined,                          // any authenticated user
  write: async (actor) => requireAdmin(actor),
  assertWritable: async () => undefined,
  where: () => ({ sql: "p.scope_type = 'global'", params: [] }),
};

const CLIENT: ScopeDef = {
  type: "client",
  base: "/clients/:clientId/people",
  parent: "clientId",
  read: (actor, clientId) => requireClientRead(actor, clientId!),
  write: (actor, clientId) => requireClientAdmin(actor, clientId!),
  assertWritable: async (conn, clientId) => {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ?", [clientId]);
    if (!rows[0]) throw new NotFoundError(`client #${clientId} not found`);
    if (rows[0].archived_at_UTC != null) throw new ConflictError("client is archived");
  },
  where: (clientId) => ({ sql: "p.scope_type = 'client' AND p.client_id = ?", params: [clientId] }),
};

// Directory row: the person columns plus the number of projects that
// currently use it.
const DIR_SELECT = `p.*, (SELECT COUNT(*) FROM project_person_member m
                           WHERE m.person_id = p.id AND m.archived_at_UTC IS NULL) AS member_project_count`;

async function loadDirPerson(q: Q, s: ScopeDef, parentId: number | null, id: number): Promise<RowDataPacket | undefined> {
  const w = s.where(parentId);
  const [rows] = await q.query<RowDataPacket[]>(`SELECT ${DIR_SELECT} FROM person p WHERE p.id = ? AND ${w.sql}`, [id, ...w.params]);
  if (rows[0]) rows[0].member_project_count = Number(rows[0].member_project_count);
  return rows[0];
}

function scopeRoutes(s: ScopeDef) {
  const parentOf = (params: Record<string, number>) => (s.parent ? params[s.parent]! : null);
  const listParams = s.parent ? numericParams(s.parent) : undefined;
  const itemParams = s.parent ? numericParams(s.parent, "id") : numericParams("id");
  const who = s.type === "global" ? "platform admin" : "client_admin";

  const setArchived = (archive: boolean) => async (ctx: unknown) => {
    const { params, actor, requestId } = ctx as Ctx;
    const parentId = parentOf(params);
    const id = params.id!;
    await s.write(actor, parentId);
    return withAudit({
      actor, entityType: ENTITY, entityId: id, action: archive ? "archive" : "restore", table: "person",
      projectId: null, requestId,
      run: async (conn) => {
        const cur = await loadDirPerson(conn, s, parentId, id);
        if (!cur) throw new NotFoundError(`person #${id} not found`);
        if (archive && cur.archived_at_UTC != null) throw new ConflictError(`person #${id} is already archived`);
        if (!archive && cur.archived_at_UTC == null) throw new ConflictError(`person #${id} is not archived`);
        await s.assertWritable(conn, parentId);
        // Restoring a global person next to another active one of the same
        // user trips uk_person_global_user_active -> 409.
        await conn.query<ResultSetHeader>(
          `UPDATE person SET archived_at_UTC = ${archive ? "UTC_TIMESTAMP(6)" : "NULL"}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
          [id],
        );
        return (await loadDirPerson(conn, s, parentId, id))!;
      },
    });
  };

  return new Elysia({ name: `people-directory:${s.type}` })
    .use(authPlugin())
    .get(s.base, async (ctx) => {
      const { params, query, actor } = ctx as unknown as Ctx;
      const parentId = parentOf(params ?? {});
      await s.read(actor, parentId);
      const w = s.where(parentId);
      let sql = `SELECT ${DIR_SELECT} FROM person p WHERE ${w.sql}`;
      const args = [...w.params];
      if (query.includeArchived !== "true") sql += " AND p.archived_at_UTC IS NULL";
      if (query.q) {
        sql += " AND (LOWER(p.full_name) LIKE ? OR LOWER(COALESCE(p.email, '')) LIKE ?)";
        args.push(likeArg(query.q), likeArg(query.q));
      }
      const [rows] = await rawPool.query<RowDataPacket[]>(
        `${sql} ORDER BY p.archived_at_UTC IS NOT NULL, p.full_name, p.id${pageClause(parsePagination(query))}`, args,
      );
      for (const r of rows) r.member_project_count = Number(r.member_project_count);
      return rows;
    }, {
      ...(listParams ? { params: listParams } : {}),
      query: t.Object({
        q: t.Optional(t.String({ maxLength: 255 })), includeArchived: t.Optional(t.String()),
        limit: t.Optional(t.String()), offset: t.Optional(t.String()),
      }),
      detail: { tags, summary: `List ${s.type} contacts (active only unless includeArchived=true)` },
    })
    .post(s.base, async (ctx) => {
      const { params, body, actor, requestId } = ctx as unknown as Ctx;
      const parentId = parentOf(params ?? {});
      await s.write(actor, parentId);
      return withAudit({
        actor, entityType: ENTITY, action: "create", table: "person", projectId: null, requestId,
        run: async (conn) => {
          await s.assertWritable(conn, parentId);
          const row: Record<string, unknown> = { ...pickCols(body, PEOPLE_COLS), scope_type: s.type };
          if (s.type === "client") row.client_id = parentId;
          // Global people belong to the owning company (Admin > Settings) while one is set.
          if (s.type === "global") { const org = await ownerOrg(conn); if (org) row.org = org; }
          const cols = Object.keys(row);
          const [res] = await conn.query<ResultSetHeader>(
            `INSERT INTO person (${cols.map(safeCol).join(",")}, created_at_UTC, updated_at_UTC)
             VALUES (${cols.map(() => "?").join(",")}, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
            cols.map((c) => row[c]),
          );
          return (await loadDirPerson(conn, s, parentId, res.insertId))!;
        },
      });
    }, {
      ...(listParams ? { params: listParams } : {}),
      body: peopleBody,
      detail: { tags, summary: `Create a ${s.type} contact (${who})` },
    })
    .get(`${s.base}/:id`, async (ctx) => {
      const { params, actor } = ctx as unknown as Ctx;
      const parentId = parentOf(params);
      await s.read(actor, parentId);
      const r = await loadDirPerson(rawPool, s, parentId, params.id!);
      if (!r) throw new NotFoundError(`person #${params.id} not found`);
      return r;
    }, { params: itemParams, detail: { tags, summary: `Get one ${s.type} contact` } })
    .patch(`${s.base}/:id`, async (ctx) => {
      const { params, body, actor, requestId } = ctx as unknown as Ctx;
      const parentId = parentOf(params);
      const id = params.id!;
      await s.write(actor, parentId);
      const set = pickCols(body, PEOPLE_COLS);
      if (set.full_name === null) throw new ValidationError("fullName must not be null", { field: "fullName" });
      return withAudit({
        actor, entityType: ENTITY, entityId: id, action: "update", table: "person", projectId: null, requestId,
        run: async (conn) => {
          if (!(await loadDirPerson(conn, s, parentId, id))) throw new NotFoundError(`person #${id} not found`);
          await s.assertWritable(conn, parentId);
          if (s.type === "global" && "org" in set) { const org = await ownerOrg(conn); if (org) set.org = org; }
          const cols = Object.keys(set);
          if (cols.length > 0) {
            await conn.query<ResultSetHeader>(
              `UPDATE person SET ${cols.map((c) => `${safeCol(c)} = ?`).join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
              [...cols.map((c) => set[c]), id],
            );
          }
          return (await loadDirPerson(conn, s, parentId, id))!;
        },
      });
    }, { params: itemParams, body: peoplePatchBody, detail: { tags, summary: `Update a ${s.type} contact (${who})` } })
    .post(`${s.base}/:id/archive`, setArchived(true), {
      params: itemParams, detail: { tags, summary: `Archive a ${s.type} contact (memberships stay) (${who})` },
    })
    .post(`${s.base}/:id/restore`, setArchived(false), {
      params: itemParams, detail: { tags, summary: `Restore a ${s.type} contact (${who})` },
    })
    .get(`${s.base}/:id/projects`, async (ctx) => {
      const { params, actor } = ctx as unknown as Ctx;
      const parentId = parentOf(params);
      await s.read(actor, parentId);
      if (!(await loadDirPerson(rawPool, s, parentId, params.id!))) throw new NotFoundError(`person #${params.id} not found`);
      const v = visibleProjectsFilter(actor, "pr.id");
      const [rows] = await rawPool.query<RowDataPacket[]>(
        `SELECT pr.id AS project_id, pr.stable_id, pr.name, pr.client_id, m.id AS membership_id
           FROM project_person_member m JOIN project pr ON pr.id = m.project_id
          WHERE m.person_id = ? AND m.archived_at_UTC IS NULL AND ${v.sql}
          ORDER BY pr.name, pr.id`,
        [params.id, ...v.params],
      );
      return rows;
    }, { params: itemParams, detail: { tags, summary: `Projects (visible to you) that use this ${s.type} contact` } });
}

// ── Project side: search, add, remove, promote ───────────────────────────────

async function projectClientId(q: Q, projectId: number): Promise<number | null> {
  const [rows] = await q.query<RowDataPacket[]>("SELECT client_id FROM project WHERE id = ?", [projectId]);
  if (!rows[0]) throw new NotFoundError(`project #${projectId} not found`);
  return rows[0].client_id == null ? null : Number(rows[0].client_id);
}

export interface DirectoryCandidate {
  kind: "person" | "user";
  personId?: number | null;
  userId?: number;
  scope_type?: "global" | "client";
  full_name?: string;
  display_name?: string;
  email: string | null;
  org?: string | null;
}

// Central people and users that can be added to the project: active global
// contacts and this project's client's contacts without an active membership,
// and active users whose global person isn't a member yet and who aren't
// linked to an own person of the project. A global person linked to an
// active user is offered once, as the user (with its personId).
export async function directoryCandidates(projectId: number, q: string | undefined, limit: number): Promise<DirectoryCandidate[]> {
  const clientId = await projectClientId(rawPool, projectId);
  const like = q ? likeArg(q) : null;
  const pArgs: unknown[] = [clientId ?? 0, projectId];
  let pWhere = "";
  if (like) { pWhere = " AND (LOWER(p.full_name) LIKE ? OR LOWER(COALESCE(p.email, '')) LIKE ?)"; pArgs.push(like, like); }
  const [people] = await rawPool.query<RowDataPacket[]>(
    `SELECT p.id, p.scope_type, p.full_name, p.email, p.org FROM person p
      WHERE p.archived_at_UTC IS NULL AND p.redacted_at_UTC IS NULL
        AND (p.scope_type = 'global' OR (p.scope_type = 'client' AND p.client_id = ?))
        AND NOT EXISTS (SELECT 1 FROM project_person_member m
                         WHERE m.project_id = ? AND m.person_id = p.id AND m.archived_at_UTC IS NULL)
        AND NOT (p.scope_type = 'global' AND p.user_id IS NOT NULL AND EXISTS
                 (SELECT 1 FROM app_user u WHERE u.id = p.user_id AND u.archived_at_UTC IS NULL AND u.redacted_at_UTC IS NULL))
        ${pWhere}
      ORDER BY p.full_name, p.id LIMIT ${limit}`,
    pArgs,
  );
  const uArgs: unknown[] = [projectId, projectId];
  let uWhere = "";
  if (like) { uWhere = " AND (LOWER(u.display_name) LIKE ? OR LOWER(u.email) LIKE ?)"; uArgs.push(like, like); }
  const [users] = await rawPool.query<RowDataPacket[]>(
    `SELECT u.id, u.display_name, u.email, gp.id AS person_id FROM app_user u
       LEFT JOIN person gp ON gp.global_user_active = u.id
      WHERE u.archived_at_UTC IS NULL AND u.redacted_at_UTC IS NULL
        AND NOT EXISTS (SELECT 1 FROM person op WHERE op.scope_type = 'project' AND op.project_id = ?
                           AND op.user_id = u.id AND op.archived_at_UTC IS NULL)
        AND (gp.id IS NULL OR NOT EXISTS (SELECT 1 FROM project_person_member m
                                           WHERE m.project_id = ? AND m.person_id = gp.id AND m.archived_at_UTC IS NULL))
        ${uWhere}
      ORDER BY u.display_name, u.id LIMIT ${limit}`,
    uArgs,
  );
  const out: (DirectoryCandidate & { sortKey: string })[] = [
    ...people.map((r) => ({
      kind: "person" as const, personId: Number(r.id), scope_type: r.scope_type, full_name: r.full_name,
      email: r.email ?? null, org: r.org ?? null, sortKey: String(r.full_name).toLowerCase(),
    })),
    ...users.map((r) => ({
      kind: "user" as const, userId: Number(r.id), display_name: r.display_name, email: r.email ?? null,
      personId: r.person_id == null ? null : Number(r.person_id), sortKey: String(r.display_name).toLowerCase(),
    })),
  ];
  out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return out.slice(0, limit).map(({ sortKey: _s, ...rest }) => rest);
}

const projectRoutes = new Elysia({ name: "people-directory:project" })
  .use(authPlugin())
  .get("/projects/:projectId/people/directory", async (ctx) => {
    const { params, query, actor } = ctx as unknown as Ctx;
    await requireProjectWrite(actor, params.projectId!);
    const raw = Number(query.limit ?? 10);
    const limit = Math.min(Math.max(Number.isFinite(raw) ? Math.floor(raw) : 10, 1), 50);
    const q = query.q?.trim() || undefined;
    return directoryCandidates(params.projectId!, q, limit);
  }, {
    params: numericParams("projectId"),
    query: t.Object({ q: t.Optional(t.String({ maxLength: 255 })), limit: t.Optional(t.String()) }),
    detail: { tags, summary: "Search central people and users to add to the project (editor or higher)" },
  })
  .post("/projects/:projectId/people/members", async (ctx) => {
    const { params, body, actor, requestId, set } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    await requireProjectWrite(actor, projectId);
    const b = body as { personId?: number; userId?: number };
    if ((b.personId == null) === (b.userId == null)) {
      throw new ValidationError("exactly one of personId or userId is required", { fields: ["personId", "userId"] });
    }
    const res = await withAudit({
      actor, entityType: "project_person_member", action: "create", table: "project_person_member", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        let personId: number;
        if (b.userId != null) {
          const [own] = await conn.query<RowDataPacket[]>(
            `SELECT id FROM person WHERE scope_type = 'project' AND project_id = ? AND user_id = ? AND archived_at_UTC IS NULL LIMIT 1`,
            [projectId, b.userId],
          );
          if (own[0]) throw new ConflictError("already_member", { personId: Number(own[0].id), own: true });
          personId = (await findOrCreateGlobalPersonForUser(conn, b.userId, { actor, requestId, projectId })).personId;
        } else {
          personId = b.personId!;
          const [rows] = await conn.query<RowDataPacket[]>(
            "SELECT scope_type, project_id, client_id, archived_at_UTC FROM person WHERE id = ? FOR UPDATE", [personId],
          );
          const p = rows[0];
          if (!p) throw new ValidationError("personId must reference a central person", { field: "personId", id: personId });
          if (p.scope_type === "project") {
            if (Number(p.project_id) === projectId) throw new ConflictError("already_member", { personId, own: true });
            throw new ValidationError("person_project_scoped", { field: "personId", id: personId });
          }
          if (p.archived_at_UTC != null) throw new ValidationError("person_archived", { field: "personId", id: personId });
          if (p.scope_type === "client" && Number(p.client_id) !== (await projectClientId(conn, projectId))) {
            throw new ValidationError("person_other_client", { field: "personId", id: personId });
          }
        }
        const existing = await activeMembershipId(conn, projectId, personId, true);
        if (existing != null) throw new ConflictError("already_member", { personId, membershipId: existing });
        const id = await insertMembership(conn, projectId, personId);
        return { id, personId };
      },
    });
    set.status = 201;
    return { membershipId: res.id, personId: res.personId };
  }, {
    params: numericParams("projectId"),
    body: t.Object({ personId: t.Optional(t.Integer({ minimum: 1 })), userId: t.Optional(t.Integer({ minimum: 1 })) }),
    detail: { tags, summary: "Add a central person (or a user, via their global person) to the project" },
  })
  .post("/projects/:projectId/people/members/:membershipId/archive", async (ctx) => {
    const { params, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.membershipId!;
    await requireProjectWrite(actor, projectId);
    return withAudit({
      actor, entityType: "project_person_member", entityId: id, action: "archive", table: "project_person_member",
      projectId, requestId,
      run: async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(
          "SELECT archived_at_UTC FROM project_person_member WHERE id = ? AND project_id = ?", [id, projectId],
        );
        if (!rows[0]) throw new NotFoundError(`membership #${id} not found`);
        if (rows[0].archived_at_UTC != null) throw new ConflictError(`membership #${id} is already archived`);
        await assertProjectWritable(conn, projectId);
        await conn.query(
          "UPDATE project_person_member SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?",
          [id],
        );
        const [after] = await conn.query<RowDataPacket[]>("SELECT * FROM project_person_member WHERE id = ?", [id]);
        return after[0]!;
      },
    });
  }, {
    params: numericParams("projectId", "membershipId"),
    detail: { tags, summary: "Remove a central person from the project (existing links stay)" },
  })
  .post("/projects/:projectId/people/:id/promote", async (ctx) => {
    const { params, body, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.id!;
    const scope = (body as { scope: "client" | "global" }).scope;
    await requireProjectWrite(actor, projectId);
    const clientId = await projectClientId(rawPool, projectId);
    if (scope === "global") {
      requireAdmin(actor);
    } else {
      if (clientId == null) throw new ValidationError("project_has_no_client", { field: "scope" });
      if (!isAdmin(actor)) await requireClientAdmin(actor, clientId);
    }
    return withAudit({
      actor, entityType: ENTITY, entityId: id, action: "update", table: "person", projectId, requestId,
      run: async (conn) => {
        const cur = await loadPersonOnProject(conn, projectId, id);
        if (!cur) throw new NotFoundError(`person #${id} not found`);
        if (cur.scope_type !== "project") throw centralPersonError(id, String(cur.scope_type));
        if (cur.archived_at_UTC != null) throw new ConflictError(`person #${id} is archived`);
        await assertProjectWritable(conn, projectId);
        if (scope === "global" && cur.user_id != null) {
          const [dup] = await conn.query<RowDataPacket[]>(
            "SELECT id FROM person WHERE global_user_active = ? FOR UPDATE", [cur.user_id],
          );
          if (dup[0]) throw new ConflictError("duplicate_user_person", { personId: Number(dup[0].id), userId: Number(cur.user_id) });
        }
        await conn.query<ResultSetHeader>(
          `UPDATE person SET scope_type = ?, project_id = NULL, client_id = ?, org = COALESCE(?, org), updated_at_UTC = UTC_TIMESTAMP(6)
            WHERE id = ? AND scope_type = 'project' AND project_id = ?`,
          [scope, scope === "client" ? clientId : null, scope === "global" ? await ownerOrg(conn) : null, id, projectId],
        );
        await insertMembership(conn, projectId, id, { actor, requestId });
        return (await loadPersonOnProject(conn, projectId, id))!;
      },
    });
  }, {
    params: numericParams("projectId", "id"),
    body: t.Object({ scope: t.Union([t.Literal("client"), t.Literal("global")]) }),
    detail: { tags, summary: "Turn an own person into a client or global contact (stays a member of this project)" },
  });

export const peopleDirectoryRoutes = new Elysia({ name: "people-directory" })
  .use(projectRoutes)
  .use(scopeRoutes(GLOBAL))
  .use(scopeRoutes(CLIENT));
