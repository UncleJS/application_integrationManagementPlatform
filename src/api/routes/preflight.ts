// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { runPreflight } from "../../engine/preflight.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { authPlugin, authorizeRow } from "../auth.ts";
import { idParams, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { assertMayRunInEnv } from "./run.ts";

export const preflightRoutes = new Elysia({ name: "preflight" })
  .use(authPlugin())
  .post("/flows/:id/preflight", async ({ params, query, actor, requestId }) => {
    const flowId = params.id;
    // Preflight probes live systems, so it needs project editor (like a run).
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    const envCode = (query.env ?? "DEV").toUpperCase();
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [projectId, envCode],
    );
    const env = envRows[0];
    if (!env) throw new NotFoundError(`environment ${envCode} not found in this project`);
    assertMayRunInEnv(actor, envCode);
    const environmentId = Number(env.id);
    const report = await runPreflight(projectId, flowId, environmentId);
    return withAudit({
      actor, entityType: "preflight_report", action: "run", projectId, requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO preflight_report (project_id, flow_id, environment_id, status, detail_json, created_at_UTC)
           VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
          [projectId, flowId, environmentId, report.status, JSON.stringify(report)],
        );
        return { id: res.insertId, ...report };
      },
    });
  }, {
    params: idParams,
    query: t.Object({ env: t.Optional(t.String({ maxLength: 16 })) }),
    detail: { tags: ["preflight"], summary: "Run preflight on a flow for an environment" },
  })
  .get("/flows/:id/preflight-reports", async ({ params, query, actor }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, project_id, flow_id, environment_id, status, detail_json, created_at_UTC
         FROM preflight_report WHERE flow_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["preflight"], summary: "List recent preflight reports for a flow" } });
