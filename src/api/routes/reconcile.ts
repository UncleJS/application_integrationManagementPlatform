// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";
import { parsePagination, pageClause, projectIdParams } from "../pagination.ts";

export const reconcileRoutes = new Elysia({ name: "reconcile" })
  .use(authPlugin())
  .get("/projects/:projectId/reconciliations", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const args: unknown[] = [params.projectId];
    let sql = "SELECT * FROM reconciliation_report WHERE project_id = ?";
    if (query.flowId != null) { sql += " AND flow_id = ?"; args.push(query.flowId); }
    sql += ` ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    params: projectIdParams,
    query: t.Object({
      flowId: t.Optional(t.Numeric()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["reconcile"], summary: "List recent reconciliation reports" },
  });
