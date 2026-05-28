import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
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

const DEFAULT_ENVS = [
  { code: "DEV", name: "Development", ordinal: 1 },
  { code: "TEST", name: "Test", ordinal: 2 },
  { code: "STG", name: "Staging", ordinal: 3 },
  { code: "PROD", name: "Production", ordinal: 4 },
];

export const projectRoutes = new Elysia({ name: "projects" })
  .use(authPlugin())
  .get("/projects", async ({ query }) => {
    // Return ALL rows including archived; the UI filters by default. Lets
    // the same list endpoint feed both an "active" view and an
    // "include archived" toggle without a query-param dance.
    const page = parsePagination(query);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM project ORDER BY id DESC${pageClause(page)}`,
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["projects"], summary: "List projects (including archived)" } })
  .get("/projects/:projectId", async ({ params }) => {
    const id = Number(params.projectId);
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [id]);
    const r = rows[0];
    if (!r) throw new NotFoundError(`project #${id} not found`);
    return r;
  }, { detail: { tags: ["projects"], summary: "Get project" } })
  .post("/projects", async ({ body, actor }) => {
    requireRole(actor, "admin", "editor");
    const b = body as ProjectBody;
    return withAudit({
      actor, entityType: "project", action: "create", table: "project",
      run: async (conn) => {
        const stableId = await issueProjectStableId(conn);
        const [res] = await conn.query(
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
        ) as any;
        const projectId = res.insertId as number;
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
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [projectId]);
        return out[0];
      },
    });
  }, { body: projectBody, detail: { tags: ["projects"], summary: "Create project (auto-issues PROJ-NN, seeds 4 environments + default error policy)" } })
  .patch("/projects/:projectId", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.projectId);
    return withAudit({
      actor, entityType: "project", entityId: id, action: "update", table: "project",
      run: async (conn) => {
        const set: Record<string, unknown> = {};
        const b = body as Partial<ProjectBody>;
        if (b.name != null) set["name"] = b.name;
        if (b.status != null) set["status"] = b.status;
        if (b.problemStatement !== undefined) set["problem_statement"] = b.problemStatement;
        if (b.desiredOutcome !== undefined) set["desired_outcome"] = b.desiredOutcome;
        if (b.scope !== undefined) set["scope"] = b.scope;
        if (b.outOfScope !== undefined) set["out_of_scope"] = b.outOfScope;
        const cols = Object.keys(set);
        if (cols.length > 0) {
          const assigns = cols.map((c) => `\`${c}\` = ?`).join(",");
          await conn.query(
            `UPDATE project SET ${assigns}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
            [...cols.map((c) => set[c]), id],
          );
        }
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`project #${id} not found`);
        return out[0];
      },
    });
  }, { body: t.Partial(projectBody), detail: { tags: ["projects"], summary: "Update project" } })
  .post("/projects/:projectId/archive", async ({ params, actor }) => {
    requireRole(actor, "admin");
    const id = Number(params.projectId);
    return withAudit({
      actor, entityType: "project", entityId: id, action: "archive", table: "project",
      run: async (conn) => {
        await conn.query("UPDATE project SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["projects"], summary: "Archive project (admin)" } })
  .post("/projects/:projectId/restore", async ({ params, actor }) => {
    requireRole(actor, "admin");
    const id = Number(params.projectId);
    return withAudit({
      actor, entityType: "project", entityId: id, action: "restore", table: "project",
      run: async (conn) => {
        await conn.query("UPDATE project SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM project WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["projects"], summary: "Restore project (admin)" } })
  .get("/projects/:projectId/environments", async ({ params }) => {
    const projectId = Number(params.projectId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      "SELECT * FROM environment WHERE project_id = ? ORDER BY ordinal", [projectId],
    );
    return rows;
  }, { detail: { tags: ["environments"], summary: "List environments for a project" } });
