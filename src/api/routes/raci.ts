// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, type Static, t } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { canonicalRaciType, ensureSingleAccountable, raciTypeSpellings } from "../../repo/raci.ts";
import { type ScopedTable, assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { loadRow, setArchived } from "../crud.ts";
import { idParams, pageClause, parsePagination, projectIdParams } from "../pagination.ts";

// work_item_type → table the work_item_id must point into (same project).
// "mapping" is an alias of "data_mapping"; it is stored as data_mapping.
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
  userId: t.Integer({ minimum: 1 }),
  notes: t.Optional(t.String()),
});
type RaciBody = Static<typeof raciBody>;

export const raciRoutes = new Elysia({ name: "raci" })
  .use(authPlugin())
  .get("/projects/:projectId/raci", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    const args: unknown[] = [projectId];
    // User name/email joined in so the UI can render assignments directly.
    let sql = "SELECT ra.*, p.display_name, p.email FROM raci_assignment ra JOIN app_user p ON p.id = ra.user_id WHERE ra.project_id = ?";
    if (query.workItemType) { sql += " AND ra.work_item_type IN (?)"; args.push(raciTypeSpellings(query.workItemType)); }
    if (query.workItemId != null) { sql += " AND ra.work_item_id = ?"; args.push(query.workItemId); }
    sql += ` ORDER BY ra.created_at_UTC DESC, ra.id DESC${pageClause(parsePagination(query))}`;
    const rows = await db.query(sql, args);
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
    const workItemType = canonicalRaciType(b.workItemType);
    if (!itemTable) {
      throw new ValidationError(`unknown workItemType '${b.workItemType}'`, { allowed: Object.keys(WORK_ITEM_TABLES) });
    }
    return withAudit({
      actor, entityType: "raci_assignment", action: "create", table: "raci_assignment", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        await assertSameProject(conn, itemTable, b.workItemId, projectId, { field: "workItemId" });
        await assertSameProject(conn, "member", b.userId, projectId, { field: "userId" });
        await ensureSingleAccountable(conn, workItemType, b.workItemId, b.role);
        const newId = await conn.insertReturningId(
          `INSERT INTO raci_assignment (project_id, work_item_type, work_item_id, role, user_id, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, now(), now())`,
          [projectId, workItemType, b.workItemId, b.role, b.userId, b.notes ?? null],
        );
        return (await loadRow(conn, "raci_assignment", newId)) as Row;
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
    // A row stored under an alias spelling (e.g. "mapping") is not covered by
    // that key against the canonical one, so check across spellings first.
    const cur = (await db.query("SELECT work_item_type, work_item_id, role, archived_at_UTC FROM raci_assignment WHERE id = ?", [id]))[0];
    if (!cur) throw new NotFoundError(`raci_assignment #${id} not found`);
    if (cur.role === "A" && cur.archived_at_UTC != null) {
      const other = await db.query(
        `SELECT 1 FROM raci_assignment WHERE work_item_type IN (?) AND work_item_id = ? AND role = 'A'
            AND archived_at_UTC IS NULL AND id <> ? LIMIT 1`,
        [raciTypeSpellings(String(cur.work_item_type)), cur.work_item_id, id],
      );
      if (other[0]) throw new ConflictError(`RACI: ${cur.work_item_type}#${cur.work_item_id} already has an Accountable; archive it first`);
    }
    return setArchived({ actor, requestId, table: "raci_assignment", entityType: "raci_assignment", id, projectId, archive: false });
  }, { params: idParams, detail: { tags: ["raci"], summary: "Restore RACI assignment" } });
