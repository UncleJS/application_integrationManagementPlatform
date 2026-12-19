// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, type Static, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectStableId } from "../../repo/ids.ts";
import { assertAccountableExists } from "../../repo/raci.ts";
import type { Actor } from "../../repo/context.ts";
import { canExportSql, effectiveClientRank, effectiveProjectRoleSql } from "../../repo/rbac.ts";
import { authPlugin, isAdmin, projectRoleOf, requireProjectManage, requireProjectRead, requireProjectWrite, requireRole } from "../auth.ts";
import { lockedMessage, projectLockState } from "../../repo/scope.ts";
import { type PageParams, literalUnion, parsePagination, pageClause, paginationQuery, projectIdParams } from "../pagination.ts";
import { PROJECT_STATUS } from "../../shared/enums.ts";
import { maybeAutoRelease } from "../../adapters/release.ts";

const projectBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  status: t.Optional(literalUnion(PROJECT_STATUS)),
  problemStatement: t.Optional(t.String()),
  desiredOutcome: t.Optional(t.String()),
  scope: t.Optional(t.String()),
  outOfScope: t.Optional(t.String()),
  clientId: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
});
type ProjectBody = Static<typeof projectBody>;

// PATCH: omitted = unchanged; null clears the nullable text fields. name and
// status are NOT NULL columns, so they accept a value only.
const projectPatchBody = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  status: t.Optional(literalUnion(PROJECT_STATUS)),
  problemStatement: t.Optional(t.Union([t.String(), t.Null()])),
  desiredOutcome: t.Optional(t.Union([t.String(), t.Null()])),
  scope: t.Optional(t.Union([t.String(), t.Null()])),
  outOfScope: t.Optional(t.Union([t.String(), t.Null()])),
  clientId: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
});
type ProjectPatchBody = Static<typeof projectPatchBody>;

const PATCH_COLS: Record<Exclude<keyof ProjectPatchBody, "clientId">, string> = {
  name: "name",
  status: "status",
  problemStatement: "problem_statement",
  desiredOutcome: "desired_outcome",
  scope: "scope",
  outOfScope: "out_of_scope",
};

const DEFAULT_ENVS = [
  { code: "DEV", name: "Development", ordinal: 1 },
  { code: "TEST", name: "Test", ordinal: 2 },
  { code: "STG", name: "Staging", ordinal: 3 },
  { code: "PROD", name: "Production", ordinal: 4 },
];

async function loadProject(conn: Queryable, id: number): Promise<Row | undefined> {
  const rows = await conn.query("SELECT * FROM project WHERE id = ?", [id]);
  return rows[0];
}

// Project rows as the API returns them: the project columns plus client_name,
// system_names (active systems, comma-separated, by name), lock_state
// (admin / integration_manager / approved / NULL) and locked_by_name, the actor's effective role (my_role), can_export (boolean, issue 9) and the integration manager. For a
// non-admin the effective-role join doubles as the visibility filter.
function projectSelect(actor: Actor): { sql: string; params: unknown[] } {
  const base = `SELECT p.*, c.name AS client_name,
                  (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM system s
                    WHERE s.project_id = p.id AND s.archived_at_UTC IS NULL) AS system_names,
                  CASE WHEN p.lock_level IS NOT NULL THEN p.lock_level
                       WHEN p.status = 'approved' THEN 'approved' END AS lock_state,
                  lu.display_name AS locked_by_name,
                  im.user_id AS im_user_id, imu.display_name AS im_display_name`;
  const joins = `LEFT JOIN client c ON c.id = p.client_id
                 LEFT JOIN role_assignment im ON im.project_id = p.id AND im.role = 'integration_manager'
                                                AND im.archived_at_UTC IS NULL
                 LEFT JOIN app_user imu ON imu.id = im.user_id
                 LEFT JOIN app_user lu ON lu.id = p.locked_by_user_id`;
  if (actor.kind === "system" || actor.role === "admin") {
    return { sql: `${base}, 'integration_manager' AS my_role, true AS can_export FROM project p ${joins}`, params: [] };
  }
  const e = effectiveProjectRoleSql(actor.userId);
  const x = canExportSql(actor.userId, "p.id");
  return {
    sql: `${base}, CASE e.rnk WHEN 3 THEN 'integration_manager' WHEN 2 THEN 'editor' ELSE 'viewer' END AS my_role,
                  (${x.sql}) AS can_export
            FROM project p JOIN (${e.sql}) e ON e.project_id = p.id ${joins}`,
    params: [...x.params, ...e.params],
  };
}

// Visible projects, optionally limited to one client (null = unassigned).
export async function listProjects(
  actor: Actor, opts: { clientId?: number | null; page: PageParams },
): Promise<Row[]> {
  const s = projectSelect(actor);
  const args = [...s.params];
  let where = "";
  if (opts.clientId === null) where = " WHERE p.client_id IS NULL";
  else if (opts.clientId !== undefined) { where = " WHERE p.client_id = ?"; args.push(opts.clientId); }
  const rows = await db.query(
    `${s.sql}${where} ORDER BY p.created_at_UTC DESC, p.id DESC${pageClause(opts.page)}`, args,
  );
  return rows;
}

async function loadProjectView(actor: Actor, id: number): Promise<Row> {
  const s = projectSelect(actor);
  const rows = await db.query(`${s.sql} WHERE p.id = ?`, [...s.params, id]);
  if (!rows[0]) throw new NotFoundError(`project #${id} not found`);
  return rows[0];
}

// A project's client must exist and be active.
async function assertClientUsable(conn: Queryable, clientId: number): Promise<void> {
  const rows = await conn.query("SELECT archived_at_UTC FROM client WHERE id = ?", [clientId]);
  if (!rows[0]) throw new ValidationError("clientId must reference an existing client", { field: "clientId" });
  if (rows[0].archived_at_UTC != null) throw new ValidationError("clientId references an archived client", { field: "clientId" });
}

async function clientRank(actor: Actor, clientId: number): Promise<number> {
  if (actor.kind === "system" || actor.role === "admin") return 3;
  return effectiveClientRank(actor.userId, clientId);
}

// Moving a project between clients: platform admin, or client_admin on each
// client involved. Moving out of / into "Unassigned" additionally needs the
// project's integration manager role on the unassigned side. `from` is the
// project's current client_id (read inside the write transaction by the caller,
// or loaded here for an early check).
async function assertMayMoveProject(
  actor: Actor, projectId: number, target: number | null, from?: number | null,
): Promise<void> {
  if (isAdmin(actor) || actor.kind === "system") return;
  if (from === undefined) {
    const rows = await db.query("SELECT client_id FROM project WHERE id = ?", [projectId]);
    from = rows[0]?.client_id == null ? null : Number(rows[0].client_id);
  }
  if (from === target) return;
  for (const side of [from, target]) {
    const ok = side == null
      ? (await projectRoleOf(actor, projectId)) === "integration_manager"
      : (await clientRank(actor, side)) >= 3;
    if (!ok) throw new ForbiddenError("moving a project needs the client_admin role on both clients (or platform admin)");
  }
}

export const projectRoutes = new Elysia({ name: "projects" })
  .use(authPlugin())
  .get("/projects", async ({ query, actor }) => {
    // Returns archived rows too (the UI filters by default), restricted to
    // the projects the actor can see.
    let clientId: number | null | undefined;
    if (query.clientId === "none") clientId = null;
    else if (query.clientId != null && query.clientId !== "") {
      clientId = Number(query.clientId);
      if (!Number.isInteger(clientId) || clientId < 1) throw new ValidationError("clientId must be a positive integer or 'none'");
    }
    return listProjects(actor, { clientId, page: parsePagination(query) });
  }, {
    query: t.Object({ clientId: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["projects"], summary: "List visible projects (including archived); ?clientId=<id>|none" },
  })
  .get("/projects/:projectId", async ({ params, actor }) => {
    const id = params.projectId;
    await requireProjectRead(actor, id);
    return loadProjectView(actor, id);
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Get project" } })
  .post("/projects", async ({ body, actor, requestId }) => {
    requireRole(actor, "admin", "editor");
    const b = body as ProjectBody;
    // Inside a client, a non-admin also needs client_admin or editor there.
    if (b.clientId != null && !isAdmin(actor) && (await clientRank(actor, b.clientId)) < 2) {
      throw new ForbiddenError("creating a project in this client needs the client_admin or editor role there");
    }
    const created = await withAudit({
      actor, entityType: "project", action: "create", table: "project", requestId,
      run: async (conn) => {
        if (b.status === "approved") {
          // A brand-new project has no RACI yet, so it can't start approved.
          throw new ValidationError("RACI: a new project has no Accountable person, so it cannot be created as approved");
        }
        if (b.clientId != null) await assertClientUsable(conn, b.clientId);
        const stableId = await issueProjectStableId(conn);
        const projectId = await conn.insertReturningId(
          `INSERT INTO project (stable_id, client_id, name, status, problem_statement, desired_outcome, scope, out_of_scope, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [
            stableId,
            b.clientId ?? null,
            b.name,
            b.status ?? "draft",
            b.problemStatement ?? null,
            b.desiredOutcome ?? null,
            b.scope ?? null,
            b.outOfScope ?? null,
          ],
        );
        for (const env of DEFAULT_ENVS) {
          await conn.exec(
            `INSERT INTO environment (project_id, code, name, ordinal, created_at_UTC, updated_at_UTC)
             VALUES (?, ?, ?, ?, now(), now())`,
            [projectId, env.code, env.name, env.ordinal],
          );
        }
        await conn.exec(
          `INSERT INTO error_handling_policy (project_id, created_at_UTC, updated_at_UTC) VALUES (?, now(), now())`,
          [projectId],
        );
        // The creator becomes the integration manager (admins bypass grants,
        // but recording it keeps access if the admin role is later removed).
        // An admin or client_admin can appoint someone else afterwards.
        if (actor.kind === "user") {
          await conn.exec(
            `INSERT INTO role_assignment (principal_type, user_id, scope_type, project_id, role, granted_by_user_id,
                                          created_at_UTC, updated_at_UTC)
             VALUES ('user', ?, 'project', ?, 'integration_manager', ?, now(), now())`,
            [actor.userId, projectId, actor.userId],
          );
        }
        return (await loadProject(conn, projectId)) as Row;
      },
    });
    return loadProjectView(actor, Number(created.id));
  }, { body: projectBody, detail: { tags: ["projects"], summary: "Create project (auto-issues PROJ-NN, seeds 4 environments + default error policy)" } })
  .patch("/projects/:projectId", async ({ params, body, actor, requestId }) => {
    const id = params.projectId;
    await requireProjectWrite(actor, id);
    const b = body as ProjectPatchBody;
    // Early check for a clearer error; repeated inside the transaction against
    // the locked row.
    if (b.clientId !== undefined) await assertMayMoveProject(actor, id, b.clientId);
    let becameApproved = false;
    await withAudit({
      actor, entityType: "project", entityId: id, action: "update", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const cur = await loadProject(conn, id);
        if (!cur) throw new NotFoundError(`project #${id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError("project is archived");
        if (b.clientId !== undefined) {
          await assertMayMoveProject(actor, id, b.clientId, cur.client_id == null ? null : Number(cur.client_id));
        }
        const lock = projectLockState(cur);
        if (lock === "admin" || lock === "integration_manager") throw new ConflictError(lockedMessage(lock), { lockState: lock });
        if (lock === "approved") {
          // Approved = locked. The only change allowed is moving the status
          // back out of approved, by the integration manager (or an admin).
          const fields = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
          if (fields.length !== 1 || fields[0] !== "status" || b.status === "approved") {
            throw new ConflictError(lockedMessage(lock), { lockState: lock });
          }
          if ((await projectRoleOf(actor, id)) !== "integration_manager") {
            throw new ForbiddenError("moving a project out of approved needs the integration manager role (or platform admin)");
          }
        }
        const set: Record<string, unknown> = {};
        for (const [k, col] of Object.entries(PATCH_COLS) as Array<[Exclude<keyof ProjectPatchBody, "clientId">, string]>) {
          if (b[k] !== undefined) set[col] = b[k];
        }
        if (b.clientId !== undefined && (b.clientId ?? null) !== (cur.client_id == null ? null : Number(cur.client_id))) {
          if (b.clientId != null) await assertClientUsable(conn, b.clientId);
          set.client_id = b.clientId;
        }
        if (set.status === "approved" && cur.status !== "approved") {
          // Approving locks the design and may release it: the integration
          // manager's decision (or a platform admin's), like moving it back out.
          if ((await projectRoleOf(actor, id)) !== "integration_manager") {
            throw new ForbiddenError("approving a project needs the integration manager role (or platform admin)");
          }
          await assertAccountableExists(conn, "project", id);
          becameApproved = true;
        }
        const cols = Object.keys(set);
        if (cols.length > 0) {
          const assigns = cols.map((c) => `"${c}" = ?`).join(",");
          await conn.exec(
            `UPDATE project SET ${assigns}, updated_at_UTC = now() WHERE id = ?`,
            [...cols.map((c) => set[c]), id],
          );
        }
        return (await loadProject(conn, id)) as Row;
      },
    });
    // Design release on approval (optional Git target); runs after the commit, never fails the request.
    if (becameApproved) void maybeAutoRelease(actor, id, "approve", requestId);
    return loadProjectView(actor, id);
  }, { params: projectIdParams, body: projectPatchBody, detail: { tags: ["projects"], summary: "Update project" } })
  .post("/projects/:projectId/lock", async ({ params, body, actor, requestId }) => {
    const id = params.projectId;
    await requireProjectManage(actor, id);
    const level = isAdmin(actor) ? "admin" : "integration_manager";
    await withAudit({
      actor, entityType: "project", entityId: id, action: "lock", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const cur = await loadProject(conn, id);
        if (!cur) throw new NotFoundError(`project #${id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError("project is archived");
        // An admin may raise an integration-manager lock to an admin lock;
        // anything else that is already locked is a conflict.
        if (cur.lock_level === "admin" || (cur.lock_level != null && level !== "admin")) {
          throw new ConflictError(lockedMessage(cur.lock_level), { lockState: cur.lock_level });
        }
        await conn.exec(
          `UPDATE project SET lock_level = ?, locked_UTC = now(), locked_by_user_id = ?, lock_reason = ?,
                  updated_at_UTC = now() WHERE id = ?`,
          [level, actor.kind === "user" ? actor.userId : null, body?.reason?.trim() || null, id],
        );
        return (await loadProject(conn, id)) as Row;
      },
    });
    // Design release on lock (optional Git target); runs after the commit, never fails the request.
    void maybeAutoRelease(actor, id, "lock", requestId);
    return loadProjectView(actor, id);
  }, {
    params: projectIdParams,
    body: t.Optional(t.Object({ reason: t.Optional(t.String({ maxLength: 500 })) })),
    detail: { tags: ["projects"], summary: "Lock project against design edits (integration manager or admin; an admin lock can only be removed by an admin)" },
  })
  .post("/projects/:projectId/unlock", async ({ params, actor, requestId }) => {
    const id = params.projectId;
    await requireProjectManage(actor, id);
    await withAudit({
      actor, entityType: "project", entityId: id, action: "unlock", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const cur = await loadProject(conn, id);
        if (!cur) throw new NotFoundError(`project #${id} not found`);
        if (cur.lock_level == null) throw new ConflictError(`project #${id} is not locked`);
        if (cur.lock_level === "admin" && !isAdmin(actor)) {
          throw new ForbiddenError("project is locked by an admin; only an admin can unlock it");
        }
        await conn.exec(
          `UPDATE project SET lock_level = NULL, locked_UTC = NULL, locked_by_user_id = NULL, lock_reason = NULL,
                  updated_at_UTC = now() WHERE id = ?`,
          [id],
        );
        return (await loadProject(conn, id)) as Row;
      },
    });
    return loadProjectView(actor, id);
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Remove a manual lock (an approved project stays locked until its status changes)" } })
  .post("/projects/:projectId/archive", async ({ params, actor, requestId }) => {
    requireRole(actor, "admin");
    const id = params.projectId;
    return withAudit({
      actor, entityType: "project", entityId: id, action: "archive", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const res = await conn.exec(
          "UPDATE project SET archived_at_UTC = now(), updated_at_UTC = now() WHERE id = ? AND archived_at_UTC IS NULL",
          [id],
        );
        if (res.count === 0) {
          if (!(await loadProject(conn, id))) throw new NotFoundError(`project #${id} not found`);
          throw new ConflictError(`project #${id} is already archived`);
        }
        return (await loadProject(conn, id)) as Row;
      },
    });
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Archive project (admin)" } })
  .post("/projects/:projectId/restore", async ({ params, actor, requestId }) => {
    requireRole(actor, "admin");
    const id = params.projectId;
    return withAudit({
      actor, entityType: "project", entityId: id, action: "restore", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const res = await conn.exec(
          "UPDATE project SET archived_at_UTC = NULL, updated_at_UTC = now() WHERE id = ? AND archived_at_UTC IS NOT NULL",
          [id],
        );
        if (res.count === 0) {
          if (!(await loadProject(conn, id))) throw new NotFoundError(`project #${id} not found`);
          throw new ConflictError(`project #${id} is not archived`);
        }
        return (await loadProject(conn, id)) as Row;
      },
    });
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Restore project (admin)" } })
  .get("/projects/:projectId/environments", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    // Environments are a short, ordered pipeline (DEV → PROD); ordinal order
    // is the meaningful one, with id as the stable tiebreak.
    const rows = await db.query(
      `SELECT * FROM environment WHERE project_id = ? ORDER BY ordinal ASC, id ASC${pageClause(parsePagination(query))}`,
      [projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["environments"], summary: "List environments for a project" } });
