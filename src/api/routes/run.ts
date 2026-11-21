// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { enqueueFlow, runFlowInline } from "../../engine/lifecycle.ts";
import type { Actor } from "../../repo/context.ts";
import { authPlugin, authorizeRow } from "../auth.ts";
import { idParams, paginationQuery, parsePagination, pageClause } from "../pagination.ts";

// Runs against PROD additionally need a global admin/editor role (a project
// editor membership alone is not enough).
export function assertMayRunInEnv(actor: Actor, envCode: string): void {
  if (envCode !== "PROD") return;
  if (actor.kind === "system") return;
  if (actor.role !== "admin" && actor.role !== "editor") {
    throw new ForbiddenError("running against PROD requires the global admin or editor role");
  }
}

export const runRoutes = new Elysia({ name: "run" })
  .use(authPlugin())
  .post("/flows/:id/run", async ({ params, query, actor, requestId, set }) => {
    const flowId = params.id;
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    const envCode = (query.env ?? "DEV").toUpperCase();
    const inline = query.inline === "true";
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [projectId, envCode],
    );
    if (!envRows[0]) throw new NotFoundError(`environment ${envCode} not found in this project`);
    assertMayRunInEnv(actor, envCode);
    const environmentId = Number(envRows[0].id);
    const job = await withAudit({
      actor, entityType: "job_queue", action: "run", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId, { allowLocked: true }); // runs are allowed while locked
        const [f] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM flow WHERE id = ? AND project_id = ?", [flowId, projectId]);
        if (!f[0]) throw new NotFoundError(`flow #${flowId} not found`);
        if (f[0].archived_at_UTC != null) throw new ConflictError("flow is archived");
        return enqueueFlow(conn, { projectId, flowId, environmentId, triggerSource: "manual", payload: null, inline });
      },
    });
    if (!inline) { set.status = 202; return { jobId: job.id, queued: true as const }; }
    // Runs only after the enqueue transaction has committed.
    const runId = await runFlowInline(job.id);
    const [runRows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run WHERE id = ?", [runId]);
    return { jobId: job.id, run: runRows[0] };
  }, {
    params: idParams,
    query: t.Object({ env: t.Optional(t.String({ maxLength: 16 })), inline: t.Optional(t.String()) }),
    detail: { tags: ["run"], summary: "Trigger a flow run (queued by default; ?inline=true runs synchronously)" },
  })
  .get("/flows/:id/runs", async ({ params, query, actor }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM flow_run WHERE flow_id = ? ORDER BY started_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["run"], summary: "List recent runs for a flow" } })
  .get("/flow-runs/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "flow_run", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run WHERE id = ?", [params.id]);
    if (!rows[0]) throw new NotFoundError(`flow_run #${params.id} not found`);
    const [steps] = await rawPool.query<RowDataPacket[]>(
      "SELECT * FROM flow_run_step WHERE flow_run_id = ? ORDER BY ordinal ASC, id ASC",
      [params.id],
    );
    return { ...rows[0], steps };
  }, { params: idParams, detail: { tags: ["run"], summary: "Get a flow run with its steps" } })
  .get("/flow-runs/:id/records", async ({ params, query, actor }) => {
    await authorizeRow(actor, "flow_run", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM record_sync_log WHERE flow_run_id = ? ORDER BY recorded_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["run"], summary: "List record_sync_log rows for a flow run" } });
