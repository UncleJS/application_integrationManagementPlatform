import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { reprocessDeadLetter } from "../../engine/lifecycle.ts";
import { authPlugin } from "../auth.ts";
import { parsePagination, pageClause } from "../pagination.ts";

export const deadLetterRoutes = new Elysia({ name: "dead-letter" })
  .use(authPlugin())
  .get("/projects/:projectId/dead-letter", async ({ params, query }) => {
    const args: unknown[] = [Number(params.projectId)];
    let sql = "SELECT * FROM dead_letter WHERE project_id = ?";
    if (query.archived !== "true") sql += " AND archived_at_UTC IS NULL";
    if (query.flowId) { sql += " AND flow_id = ?"; args.push(Number(query.flowId)); }
    sql += ` ORDER BY created_at_UTC DESC${pageClause(parsePagination(query, { default: 500, max: 5000 }))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    query: t.Object({
      flowId: t.Optional(t.String()),
      archived: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["dead-letter"], summary: "List dead letters for a project" },
  })
  .post("/dead-letter/:id/reprocess", async ({ params, actor }) => {
    const id = Number(params.id);
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM dead_letter WHERE id = ?", [id]);
    if (!rows[0]) throw new NotFoundError(`dead_letter #${id}`);
    return withAudit({
      actor, entityType: "dead_letter", entityId: id, action: "reprocess",
      run: async () => {
        const newRunId = await reprocessDeadLetter(id);
        return { id, reprocessedRunId: newRunId };
      },
    });
  }, { detail: { tags: ["dead-letter"], summary: "Reprocess a dead-letter row (idempotency-key short-circuits successful sinks)" } });
