// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectStableId } from "../../repo/ids.ts";
import { assertAccountableExists } from "../../repo/raci.ts";
import { authPlugin, requireProjectRead, requireProjectWrite, requireRole, visibleProjectsFilter } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { PROJECT_STATUS } from "../../shared/enums.ts";

const projectBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  status: t.Optional(literalUnion(PROJECT_STATUS)),
  problemStatement: t.Optional(t.String()),
  desiredOutcome: t.Optional(t.String()),
  scope: t.Optional(t.String()),
  outOfScope: t.Optional(t.String()),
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
});
type ProjectPatchBody = Static<typeof projectPatchBody>;

const PATCH_COLS: Record<keyof ProjectPatchBody, string> = {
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

async function loadProject(conn: { query: typeof rawPool.query }, id: number): Promise<RowDataPacket | undefined> {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [id]);
  return rows[0];
}

export const projectRoutes = new Elysia({ name: "projects" })
  .use(authPlugin())
  .get("/projects", async ({ query, actor }) => {
    // Returns archived rows too (the UI filters by default), restricted to
    // the projects the actor can see.
    const page = parsePagination(query);
    const f = visibleProjectsFilter(actor, "id");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM project WHERE ${f.sql} ORDER BY created_at_UTC DESC, id DESC${pageClause(page)}`,
      f.params,
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["projects"], summary: "List visible projects (including archived)" } })
  .get("/projects/:projectId", async ({ params, actor }) => {
    const id = params.projectId;
    await requireProjectRead(actor, id);
    const r = await loadProject(rawPool, id);
    if (!r) throw new NotFoundError(`project #${id} not found`);
    return r;
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Get project" } })
  .post("/projects", async ({ body, actor, requestId }) => {
    requireRole(actor, "admin", "editor");
    const b = body as ProjectBody;
    return withAudit({
      actor, entityType: "project", action: "create", table: "project", requestId,
      run: async (conn) => {
        if (b.status === "approved") {
          // A brand-new project has no RACI yet, so it can't start approved.
          throw new ValidationError("RACI: a new project has no Accountable person, so it cannot be created as approved");
        }
        const stableId = await issueProjectStableId(conn);
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO project (stable_id, name, status, problem_statement, desired_outcome, scope, out_of_scope, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            stableId,
            b.name,
            b.status ?? "draft",
            b.problemStatement ?? null,
            b.desiredOutcome ?? null,
            b.scope ?? null,
            b.outOfScope ?? null,
          ],
        );
        const projectId = res.insertId;
        for (const env of DEFAULT_ENVS) {
          await conn.query(
            `INSERT INTO environment (project_id, code, name, ordinal, created_at_UTC, updated_at_UTC)
             VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
            [projectId, env.code, env.name, env.ordinal],
          );
        }
        await conn.query(
          `INSERT INTO error_handling_policy (project_id, created_at_UTC, updated_at_UTC) VALUES (?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId],
        );
        // The creator becomes a project editor (admins bypass membership, but
        // recording it keeps access if the admin role is later removed).
        if (actor.kind === "user") {
          await conn.query(
            `INSERT INTO project_member (project_id, user_id, role, created_at_UTC, updated_at_UTC)
             VALUES (?, ?, 'editor', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
            [projectId, actor.userId],
          );
        }
        return (await loadProject(conn, projectId)) as RowDataPacket;
      },
    });
  }, { body: projectBody, detail: { tags: ["projects"], summary: "Create project (auto-issues PROJ-NN, seeds 4 environments + default error policy)" } })
  .patch("/projects/:projectId", async ({ params, body, actor, requestId }) => {
    const id = params.projectId;
    await requireProjectWrite(actor, id);
    const b = body as ProjectPatchBody;
    return withAudit({
      actor, entityType: "project", entityId: id, action: "update", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const cur = await loadProject(conn, id);
        if (!cur) throw new NotFoundError(`project #${id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError("project is archived");
        const set: Record<string, unknown> = {};
        for (const [k, col] of Object.entries(PATCH_COLS) as Array<[keyof ProjectPatchBody, string]>) {
          if (b[k] !== undefined) set[col] = b[k];
        }
        if (set.status === "approved" && cur.status !== "approved") {
          await assertAccountableExists(conn, "project", id);
        }
        const cols = Object.keys(set);
        if (cols.length > 0) {
          const assigns = cols.map((c) => `\`${c}\` = ?`).join(",");
          await conn.query(
            `UPDATE project SET ${assigns}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
            [...cols.map((c) => set[c]), id],
          );
        }
        return (await loadProject(conn, id)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, body: projectPatchBody, detail: { tags: ["projects"], summary: "Update project" } })
  .post("/projects/:projectId/archive", async ({ params, actor, requestId }) => {
    requireRole(actor, "admin");
    const id = params.projectId;
    return withAudit({
      actor, entityType: "project", entityId: id, action: "archive", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          "UPDATE project SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND archived_at_UTC IS NULL",
          [id],
        );
        if (res.affectedRows === 0) {
          if (!(await loadProject(conn, id))) throw new NotFoundError(`project #${id} not found`);
          throw new ConflictError(`project #${id} is already archived`);
        }
        return (await loadProject(conn, id)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Archive project (admin)" } })
  .post("/projects/:projectId/restore", async ({ params, actor, requestId }) => {
    requireRole(actor, "admin");
    const id = params.projectId;
    return withAudit({
      actor, entityType: "project", entityId: id, action: "restore", table: "project", projectId: id, requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          "UPDATE project SET archived_at_UTC = NULL, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND archived_at_UTC IS NOT NULL",
          [id],
        );
        if (res.affectedRows === 0) {
          if (!(await loadProject(conn, id))) throw new NotFoundError(`project #${id} not found`);
          throw new ConflictError(`project #${id} is not archived`);
        }
        return (await loadProject(conn, id)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Restore project (admin)" } })
  .get("/projects/:projectId/environments", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    // Environments are a short, ordered pipeline (DEV → PROD); ordinal order
    // is the meaningful one, with id as the stable tiebreak.
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM environment WHERE project_id = ? ORDER BY ordinal ASC, id ASC${pageClause(parsePagination(query))}`,
      [projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["environments"], summary: "List environments for a project" } });
