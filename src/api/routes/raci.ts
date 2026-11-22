// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { ensureSingleAccountable } from "../../repo/raci.ts";
import { type ScopedTable, assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { loadRow, setArchived } from "../crud.ts";
import { idParams, pageClause, parsePagination, projectIdParams } from "../pagination.ts";

// work_item_type → table the work_item_id must point into (same project).
const WORK_ITEM_TABLES: Record<string, ScopedTable> = {
  project: "project",
  system: "system",
  endpoint: "endpoint",
  connection: "connection",
  flow: "flow",
  mapping: "data_mapping",
  data_mapping: "data_mapping",
  firewall_rule: "firewall_rule",
  credential_location: "credential_location",
  functional_req: "functional_req",
  non_functional_req: "non_functional_req",
  business_rule: "business_rule",
  open_question: "open_question",
  assumption: "assumption",
  risk: "risk",
};

const raciBody = t.Object({
  workItemType: t.String({ minLength: 1, maxLength: 64 }),
  workItemId: t.Integer({ minimum: 1 }),
  role: t.Union([t.Literal("R"), t.Literal("A"), t.Literal("C"), t.Literal("I")]),
  personId: t.Integer({ minimum: 1 }),
  notes: t.Optional(t.String()),
});
type RaciBody = Static<typeof raciBody>;

export const raciRoutes = new Elysia({ name: "raci" })
  .use(authPlugin())
  .get("/projects/:projectId/raci", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    const args: unknown[] = [projectId];
    // Person name/email joined in so the UI can render assignments directly.
    let sql = "SELECT ra.*, p.full_name, p.email FROM raci_assignment ra JOIN person p ON p.id = ra.person_id WHERE ra.project_id = ?";
    if (query.workItemType) { sql += " AND ra.work_item_type = ?"; args.push(query.workItemType); }
    if (query.workItemId != null) { sql += " AND ra.work_item_id = ?"; args.push(query.workItemId); }
    sql += ` ORDER BY ra.created_at_UTC DESC, ra.id DESC${pageClause(parsePagination(query))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    params: projectIdParams,
    query: t.Object({
      workItemType: t.Optional(t.String({ maxLength: 64 })),
      workItemId: t.Optional(t.Numeric()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["raci"], summary: "List RACI assignments (optionally filtered)" },
  })
  .post("/projects/:projectId/raci", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as RaciBody;
    const itemTable = WORK_ITEM_TABLES[b.workItemType];
    if (!itemTable) {
      throw new ValidationError(`unknown workItemType '${b.workItemType}'`, { allowed: Object.keys(WORK_ITEM_TABLES) });
    }
    return withAudit({
      actor, entityType: "raci_assignment", action: "create", table: "raci_assignment", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        await assertSameProject(conn, itemTable, b.workItemId, projectId, { field: "workItemId" });
        await assertSameProject(conn, "person", b.personId, projectId, { field: "personId" });
        await ensureSingleAccountable(conn, b.workItemType, b.workItemId, b.role);
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO raci_assignment (project_id, work_item_type, work_item_id, role, person_id, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, b.workItemType, b.workItemId, b.role, b.personId, b.notes ?? null],
        );
        return (await loadRow(conn, "raci_assignment", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, body: raciBody, detail: { tags: ["raci"], summary: "Assign RACI (Accountable enforced unique by DB)" } })
  .post("/raci/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "raci_assignment", id, "write");
    return setArchived({ actor, requestId, table: "raci_assignment", entityType: "raci_assignment", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["raci"], summary: "Archive RACI assignment" } })
  .post("/raci/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "raci_assignment", id, "write");
    // Restoring a second Accountable trips the DB unique key → 409 via withAudit.
    return setArchived({ actor, requestId, table: "raci_assignment", entityType: "raci_assignment", id, projectId, archive: false });
  }, { params: idParams, detail: { tags: ["raci"], summary: "Restore RACI assignment" } });
