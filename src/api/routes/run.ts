import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { enqueueFlow, runFlowInline } from "../../engine/lifecycle.ts";
import { authPlugin } from "../auth.ts";
import { paginationQuery, parsePagination, pageClause } from "../pagination.ts";

export const runRoutes = new Elysia({ name: "run" })
  .use(authPlugin())
  .post("/flows/:id/run", async ({ params, query, actor }) => {
    const flowId = Number(params.id);
    const envCode = String(query.env ?? "DEV");
    const inline = String(query.inline ?? "true") === "true";  // for tests / on-demand demos
    const [flowRows] = await rawPool.query<RowDataPacket[]>("SELECT project_id FROM flow WHERE id = ?", [flowId]);
    if (!flowRows[0]) throw new NotFoundError(`flow #${flowId}`);
    const projectId = flowRows[0].project_id as number;
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ?", [projectId, envCode],
    );
    if (!envRows[0]) throw new NotFoundError(`environment ${envCode}`);
    const envId = envRows[0].id as number;
    const job = await withAudit({
      actor, entityType: "job_queue", action: "run",
      run: async (conn) => {
        return enqueueFlow(conn, { projectId, flowId, environmentId: envId, triggerSource: "manual", payload: null });
      },
    });
    if (inline) {
      const runId = await runFlowInline(job.id);
      const [runRows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run WHERE id = ?", [runId]);
      return { jobId: job.id, run: runRows[0] };
    }
    return { jobId: job.id, queued: true };
  }, { query: t.Object({ env: t.Optional(t.String()), inline: t.Optional(t.String()) }), detail: { tags: ["run"], summary: "Trigger a flow run; ?inline=true runs synchronously (for tests / on-demand)" } })
  .get("/flows/:id/runs", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM flow_run WHERE flow_id = ? ORDER BY started_at_UTC DESC${pageClause(parsePagination(query, { default: 50, max: 500 }))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["run"], summary: "List recent runs for a flow" } })
  .get("/flow-runs/:id", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run WHERE id = ?", [Number(params.id)]);
    if (!rows[0]) throw new NotFoundError(`flow_run #${params.id}`);
    const [steps] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run_step WHERE flow_run_id = ? ORDER BY ordinal", [Number(params.id)]);
    return { ...rows[0], steps };
  }, { detail: { tags: ["run"], summary: "Get a flow run with its steps" } })
  .get("/flow-runs/:id/records", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM record_sync_log WHERE flow_run_id = ? ORDER BY id DESC${pageClause(parsePagination(query, { default: 1000, max: 10000 }))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["run"], summary: "List record_sync_log rows for a flow run" } });
