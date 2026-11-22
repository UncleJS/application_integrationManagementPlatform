// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { enqueueDeadLetterReprocess, runFlowInline } from "../../engine/lifecycle.ts";
import { authPlugin, authorizeRow, requireProjectRead } from "../auth.ts";
import { idParams, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { assertMayRunInEnv } from "./run.ts";

export const deadLetterRoutes = new Elysia({ name: "dead-letter" })
  .use(authPlugin())
  .get("/projects/:projectId/dead-letter", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const args: unknown[] = [params.projectId];
    let sql = "SELECT * FROM dead_letter WHERE project_id = ?";
    if (query.archived !== "true") sql += " AND archived_at_UTC IS NULL";
    if (query.flowId != null) { sql += " AND flow_id = ?"; args.push(query.flowId); }
    sql += ` ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    params: projectIdParams,
    query: t.Object({
      flowId: t.Optional(t.Numeric()),
      archived: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["dead-letter"], summary: "List dead letters for a project" },
  })
  .post("/dead-letter/:id/reprocess", async ({ params, query, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "dead_letter", id, "write");
    const inline = query.inline === "true";
    // PROD rule applies to reprocessing too. Check the environment the
    // reprocess will actually run in (same resolution as
    // enqueueDeadLetterReprocess: dead_letter.environment_id, falling back to
    // the original run's), whether or not the original run still exists.
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT e.code FROM dead_letter dl LEFT JOIN flow_run fr ON fr.id = dl.flow_run_id
         JOIN environment e ON e.id = COALESCE(dl.environment_id, fr.environment_id) WHERE dl.id = ?`,
      [id],
    );
    if (envRows[0]) assertMayRunInEnv(actor, String(envRows[0].code));
    const out = await withAudit({
      actor, entityType: "dead_letter", entityId: id, action: "reprocess", table: "dead_letter", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId, { allowLocked: true }); // reprocessing is allowed while locked
        return enqueueDeadLetterReprocess(conn, id, { inline });
      },
    });
    if (!inline) return { jobId: out.jobId, queued: true as const };
    const runId = await runFlowInline(out.jobId);
    const [runRows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow_run WHERE id = ?", [runId]);
    if (!runRows[0]) throw new NotFoundError(`flow_run #${runId} not found`);
    return { jobId: out.jobId, run: runRows[0] };
  }, {
    params: idParams,
    query: t.Object({ inline: t.Optional(t.String()) }),
    detail: { tags: ["dead-letter"], summary: "Reprocess a dead-letter row (queued; ?inline=true runs synchronously)" },
  });
