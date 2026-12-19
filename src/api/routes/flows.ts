// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, type Static, t } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { linkRow, loadRow, patchSchema, pickCols, setArchived, unlinkRow, updateRow } from "../crud.ts";
import { idParams, literalUnion, numericParams, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { FLOW_DIRECTION, FLOW_TRIGGER_TYPE } from "../../shared/enums.ts";
import { isCronExpression } from "../../generate/n8nSkeleton.ts";

const flowBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  endpointAId: t.Optional(t.Integer({ minimum: 1 })),
  endpointBId: t.Optional(t.Integer({ minimum: 1 })),
  direction: t.Optional(literalUnion(FLOW_DIRECTION)),
  triggerType: literalUnion(FLOW_TRIGGER_TYPE),
  triggerCron: t.Optional(t.String({ maxLength: 64 })),
  triggerEndpointId: t.Optional(t.Integer({ minimum: 1 })),
  operationTypes: t.Optional(t.String({ maxLength: 64 })),
  deletePropagation: t.Optional(t.Union([t.Literal("none"), t.Literal("soft"), t.Literal("hard")])),
  expectedVolume: t.Optional(t.Integer({ minimum: 0 })),
  orderingNotes: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
type FlowBody = Static<typeof flowBody>;

const linkBody = t.Object({ id: t.Integer({ minimum: 1 }), ordinal: t.Optional(t.Integer({ minimum: 0 })) });

const FLOW_COLS: Record<string, string> = {
  name: "name", endpointAId: "endpoint_a_id", endpointBId: "endpoint_b_id", direction: "direction", triggerType: "trigger_type",
  triggerCron: "trigger_cron", triggerEndpointId: "trigger_endpoint_id",
  operationTypes: "operation_types", deletePropagation: "delete_propagation",
  expectedVolume: "expected_volume", orderingNotes: "ordering_notes", notes: "notes",
};

// Endpoints A and B are the sides `direction` refers to; they must differ.
function assertDistinctEndpoints(a: unknown, b: unknown): void {
  if (a != null && b != null && Number(a) === Number(b)) {
    throw new ValidationError("endpointAId and endpointBId must be different endpoints", { field: "endpointBId" });
  }
}

// trigger_cron is copied into generated n8n workflows: only a plain cron
// expression (5 or 6 fields), stored with single spaces. "" or null clears it.
function normalizeCron(v: string | null | undefined): string | null | undefined {
  if (v == null) return v;
  const c = v.trim().replace(/\s+/g, " ");
  if (c === "") return null;
  if (!isCronExpression(c)) {
    throw new ValidationError("triggerCron must be a cron expression of 5 or 6 fields (digits, * , - / and names such as MON or JAN)", { field: "triggerCron" });
  }
  return c;
}

// operation_types is a comma-separated text column (it was a MariaDB SET, which
// deduplicated and ordered the items itself). Normalise here: trim, lower-case,
// drop duplicates and write the items in canonical order; unknown items are a
// 422 instead of a CHECK violation.
const OPERATION_TYPES = ["create", "read", "update", "delete", "upsert"] as const;
function normalizeOperationTypes(v: string): string {
  const items = v.split(",").map((x) => x.trim().toLowerCase()).filter((x) => x !== "");
  const bad = items.filter((x) => !(OPERATION_TYPES as readonly string[]).includes(x));
  if (bad.length) {
    throw new ValidationError(`operationTypes: unknown operation type(s) ${bad.join(", ")}`, { field: "operationTypes" });
  }
  return OPERATION_TYPES.filter((op) => items.includes(op)).join(",");
}

const connLinkParams = numericParams("id", "connectionId");
const mapLinkParams = numericParams("id", "mappingId");

export const flowRoutes = new Elysia({ name: "flows" })
  .use(authPlugin())
  .get("/projects/:projectId/flows", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const rows = await db.query(
      `SELECT * FROM flow WHERE project_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["flows"], summary: "List flows" } })
  .get("/flows/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    const r = await loadRow(db, "flow", params.id);
    if (!r) throw new NotFoundError(`flow #${params.id} not found`);
    return r;
  }, { params: idParams, detail: { tags: ["flows"], summary: "Get flow" } })
  .post("/projects/:projectId/flows", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as FlowBody;
    const triggerCron = normalizeCron(b.triggerCron);
    return withAudit({
      actor, entityType: "flow", action: "create", table: "flow", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        await assertSameProject(conn, "endpoint", b.triggerEndpointId, projectId, { field: "triggerEndpointId" });
        await assertSameProject(conn, "endpoint", b.endpointAId, projectId, { field: "endpointAId" });
        await assertSameProject(conn, "endpoint", b.endpointBId, projectId, { field: "endpointBId" });
        assertDistinctEndpoints(b.endpointAId, b.endpointBId);
        const stableId = await issueProjectScopedStableId(conn, projectId, "flow");
        const newId = await conn.insertReturningId(
          `INSERT INTO flow (project_id, stable_id, name, endpoint_a_id, endpoint_b_id, direction, trigger_type, trigger_cron, trigger_endpoint_id, operation_types, delete_propagation, expected_volume, ordering_notes, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [projectId, stableId, b.name, b.endpointAId ?? null, b.endpointBId ?? null, b.direction ?? "a_to_b", b.triggerType,
            triggerCron ?? null, b.triggerEndpointId ?? null,
            b.operationTypes != null ? normalizeOperationTypes(b.operationTypes) : "upsert", b.deletePropagation ?? "none",
            b.expectedVolume ?? null, b.orderingNotes ?? null, b.notes ?? null],
        );
        return (await loadRow(conn, "flow", newId)) as Row;
      },
    });
  }, { params: projectIdParams, body: flowBody, detail: { tags: ["flows"], summary: "Create flow (auto-issues FLOW-NN)" } })
  .patch("/flows/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "flow", id, "write");
    const b = body as Partial<FlowBody>;
    const set = pickCols(b as Record<string, unknown>, FLOW_COLS);
    // NOT NULL columns with defaults: null resets to the default.
    if (set.direction === null) set.direction = "a_to_b";
    if (set.operation_types === null) set.operation_types = "upsert";
    else if (typeof set.operation_types === "string") set.operation_types = normalizeOperationTypes(set.operation_types);
    if (set.delete_propagation === null) set.delete_propagation = "none";
    if ("trigger_cron" in set) set.trigger_cron = normalizeCron(set.trigger_cron as string | null) ?? null;
    return updateRow({
      actor, requestId, table: "flow", entityType: "flow", id, projectId, set,
      beforeWrite: async (conn, cur) => {
        await assertSameProject(conn, "endpoint", b.triggerEndpointId, projectId, { field: "triggerEndpointId" });
        await assertSameProject(conn, "endpoint", b.endpointAId, projectId, { field: "endpointAId" });
        await assertSameProject(conn, "endpoint", b.endpointBId, projectId, { field: "endpointBId" });
        // Compare against the stored side when only one of A / B is sent.
        assertDistinctEndpoints(
          "endpoint_a_id" in set ? set.endpoint_a_id : cur.endpoint_a_id,
          "endpoint_b_id" in set ? set.endpoint_b_id : cur.endpoint_b_id,
        );
      },
    });
  }, { params: idParams, body: patchSchema(flowBody), detail: { tags: ["flows"], summary: "Update flow" } })
  .post("/flows/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "flow", id, "write");
    return setArchived({ actor, requestId, table: "flow", entityType: "flow", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["flows"], summary: "Archive flow" } })
  .post("/flows/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "flow", id, "write");
    return setArchived({ actor, requestId, table: "flow", entityType: "flow", id, projectId, archive: false,
      parents: { trigger_endpoint_id: "endpoint", endpoint_a_id: "endpoint", endpoint_b_id: "endpoint" } });
  }, { params: idParams, detail: { tags: ["flows"], summary: "Restore flow" } })
  // ── link tables ─────────────────────────────────────────────────────────
  .get("/flows/:id/connections", async ({ params, query, actor }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    const rows = await db.query(
      `SELECT fc.*, c.stable_id, c.name FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id
        WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL ORDER BY fc.ordinal ASC, fc.id ASC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["flows"], summary: "List connections used by flow" } })
  .post("/flows/:id/connections", async ({ params, body, actor, requestId }) => {
    const flowId = params.id;
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    return linkRow({
      actor, requestId, table: "flow_connection", parentCol: "flow_id", parentTable: "flow", parentId: flowId,
      childCol: "connection_id", childTable: "connection", childId: body.id, ordinal: body.ordinal, projectId,
    });
  }, { params: idParams, body: linkBody, detail: { tags: ["flows"], summary: "Link a connection to a flow" } })
  .post("/flows/:id/connections/:connectionId/archive", async ({ params, actor, requestId }) => {
    const flowId = params.id;
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    return unlinkRow({
      actor, requestId, table: "flow_connection", parentCol: "flow_id", parentTable: "flow", parentId: flowId,
      childCol: "connection_id", childTable: "connection", childId: params.connectionId, projectId,
    });
  }, { params: connLinkParams, detail: { tags: ["flows"], summary: "Unlink (archive) a connection from a flow" } })
  .get("/flows/:id/mappings", async ({ params, query, actor }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    const rows = await db.query(
      `SELECT fm.*, m.stable_id, m.entity FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
        WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL ORDER BY fm.ordinal ASC, fm.id ASC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["flows"], summary: "List mappings used by flow" } })
  .post("/flows/:id/mappings", async ({ params, body, actor, requestId }) => {
    const flowId = params.id;
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    return linkRow({
      actor, requestId, table: "flow_mapping", parentCol: "flow_id", parentTable: "flow", parentId: flowId,
      childCol: "mapping_id", childTable: "data_mapping", childId: body.id, ordinal: body.ordinal, projectId,
    });
  }, { params: idParams, body: linkBody, detail: { tags: ["flows"], summary: "Link a mapping to a flow" } })
  .post("/flows/:id/mappings/:mappingId/archive", async ({ params, actor, requestId }) => {
    const flowId = params.id;
    const projectId = await authorizeRow(actor, "flow", flowId, "write");
    return unlinkRow({
      actor, requestId, table: "flow_mapping", parentCol: "flow_id", parentTable: "flow", parentId: flowId,
      childCol: "mapping_id", childTable: "data_mapping", childId: params.mappingId, projectId,
    });
  }, { params: mapLinkParams, detail: { tags: ["flows"], summary: "Unlink (archive) a mapping from a flow" } });
