import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { parsePagination, pageClause } from "../pagination.ts";

export const reconcileRoutes = new Elysia({ name: "reconcile" })
  .get("/projects/:projectId/reconciliations", async ({ params, query }) => {
    const args: unknown[] = [Number(params.projectId)];
    let sql = "SELECT * FROM reconciliation_report WHERE project_id = ?";
    if (query.flowId) { sql += " AND flow_id = ?"; args.push(Number(query.flowId)); }
    sql += ` ORDER BY created_at_UTC DESC${pageClause(parsePagination(query, { default: 200, max: 2000 }))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    query: t.Object({
      flowId: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["reconcile"], summary: "List recent reconciliation reports" },
  });
