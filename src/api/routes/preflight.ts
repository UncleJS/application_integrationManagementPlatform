import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { runPreflight } from "../../engine/preflight.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { authPlugin } from "../auth.ts";
import { paginationQuery, parsePagination, pageClause } from "../pagination.ts";

export const preflightRoutes = new Elysia({ name: "preflight" })
  .use(authPlugin())
  .post("/flows/:id/preflight", async ({ params, query, actor }) => {
    const flowId = Number(params.id);
    const envCode = String(query.env ?? "DEV");
    const [flowRows] = await rawPool.query<RowDataPacket[]>("SELECT project_id FROM flow WHERE id = ?", [flowId]);
    const f = flowRows[0];
    if (!f) throw new NotFoundError(`flow #${flowId}`);
    const projectId = f.project_id as number;
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ?", [projectId, envCode],
    );
    const env = envRows[0];
    if (!env) throw new NotFoundError(`environment ${envCode} for project #${projectId}`);
    const report = await runPreflight(projectId, flowId, env.id as number);
    return withAudit({
      actor, entityType: "preflight_report", action: "run",
      run: async (conn) => {
        const [res] = await conn.query(
          `INSERT INTO preflight_report (project_id, flow_id, environment_id, status, detail_json, created_at_UTC)
           VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
          [projectId, flowId, env.id, report.status, JSON.stringify(report)],
        ) as any;
        return { id: res.insertId, ...report };
      },
    });
  }, { query: t.Object({ env: t.Optional(t.String()) }), detail: { tags: ["preflight"], summary: "Run preflight on a flow for an environment" } })
  .get("/flows/:id/preflight-reports", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, project_id, flow_id, environment_id, status, detail_json, created_at_UTC FROM preflight_report WHERE flow_id = ? ORDER BY created_at_UTC DESC${pageClause(parsePagination(query, { default: 50, max: 500 }))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["preflight"], summary: "List recent preflight reports for a flow" } });
