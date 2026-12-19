// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, type Static, t } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { NotFoundError, PayloadTooLargeError, ValidationError } from "../../shared/errors.ts";
import { buildTransformForMapping } from "../../mapping/load.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { assertParentWritable, assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { loadRow, patchSchema, pickCols, setArchived, updateRow } from "../crud.ts";
import { idParams, literalUnion, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { MAPPING_DIRECTION, UNIQUE_KEY_STRATEGY, UNMAPPED_POLICY } from "../../shared/enums.ts";

const mappingBody = t.Object({
  entity: t.String({ minLength: 1, maxLength: 128 }),
  sourceEndpointId: t.Integer({ minimum: 1 }),
  targetEndpointId: t.Integer({ minimum: 1 }),
  direction: t.Optional(literalUnion(MAPPING_DIRECTION)),
  uniqueKeyStrategy: t.Optional(literalUnion(UNIQUE_KEY_STRATEGY)),
  sourceUniqueField: t.Optional(t.String({ maxLength: 255 })),
  targetUniqueField: t.Optional(t.String({ maxLength: 255 })),
  unmappedFieldPolicy: t.Optional(literalUnion(UNMAPPED_POLICY)),
  enumLookupsJson: t.Optional(t.Any()),
  notes: t.Optional(t.String()),
});
type MappingBody = Static<typeof mappingBody>;

const fieldRuleBody = t.Object({
  ordinal: t.Optional(t.Integer({ minimum: 0 })),
  sourceField: t.String({ minLength: 1, maxLength: 255 }),
  sourceType: t.Optional(t.String({ maxLength: 64 })),
  targetField: t.String({ minLength: 1, maxLength: 255 }),
  targetType: t.Optional(t.String({ maxLength: 64 })),
  transform: t.Optional(t.String({ maxLength: 64 })),
  transformArgs: t.Optional(t.Any()),
  required: t.Optional(t.Boolean()),
  defaultIfEmpty: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});

const MAPPING_COLS: Record<string, string> = {
  entity: "entity", sourceEndpointId: "source_endpoint_id", targetEndpointId: "target_endpoint_id",
  direction: "direction", uniqueKeyStrategy: "unique_key_strategy",
  sourceUniqueField: "source_unique_field", targetUniqueField: "target_unique_field",
  unmappedFieldPolicy: "unmapped_field_policy", enumLookupsJson: "enum_lookups_json", notes: "notes",
};

const FIELD_RULE_COLS: Record<string, string> = {
  ordinal: "ordinal", sourceField: "source_field", sourceType: "source_type",
  targetField: "target_field", targetType: "target_type", transform: "transform",
  transformArgs: "transform_args", required: "required", defaultIfEmpty: "default_if_empty", notes: "notes",
};

// Mapping preview: a sample source record run through the active rules.
// record is validated in the handler: t.Record lets Elysia coerce a string into an object.
const previewBody = t.Object({ record: t.Unknown() });
const PREVIEW_MAX_BYTES = 64 * 1024;

// field_rule has no project_id; scope through its parent mapping.
const FIELD_RULE_SCOPE = "mapping_id IN (SELECT id FROM data_mapping WHERE project_id = ?)";

export const mappingRoutes = new Elysia({ name: "mappings" })
  .use(authPlugin())
  .get("/projects/:projectId/mappings", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const rows = await db.query(
      `SELECT * FROM data_mapping WHERE project_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["mappings"], summary: "List mappings" } })
  .get("/mappings/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "data_mapping", params.id, "read");
    const r = await loadRow(db, "data_mapping", params.id);
    if (!r) throw new NotFoundError(`data_mapping #${params.id} not found`);
    return r;
  }, { params: idParams, detail: { tags: ["mappings"], summary: "Get mapping" } })
  .post("/projects/:projectId/mappings", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as MappingBody;
    return withAudit({
      actor, entityType: "data_mapping", action: "create", table: "data_mapping", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        await assertSameProject(conn, "endpoint", b.sourceEndpointId, projectId, { field: "sourceEndpointId" });
        await assertSameProject(conn, "endpoint", b.targetEndpointId, projectId, { field: "targetEndpointId" });
        const stableId = await issueProjectScopedStableId(conn, projectId, "mapping");
        const enumLookups = b.enumLookupsJson != null ? JSON.stringify(b.enumLookupsJson) : null;
        const newId = await conn.insertReturningId(
          `INSERT INTO data_mapping (project_id, stable_id, entity, source_endpoint_id, target_endpoint_id, direction, unique_key_strategy, source_unique_field, target_unique_field, unmapped_field_policy, enum_lookups_json, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [projectId, stableId, b.entity, b.sourceEndpointId, b.targetEndpointId,
            b.direction ?? "one_way", b.uniqueKeyStrategy ?? "source_field",
            b.sourceUniqueField ?? null, b.targetUniqueField ?? null,
            b.unmappedFieldPolicy ?? "ignore", enumLookups, b.notes ?? null],
        );
        return (await loadRow(conn, "data_mapping", newId)) as Row;
      },
    });
  }, { params: projectIdParams, body: mappingBody, detail: { tags: ["mappings"], summary: "Create mapping (auto-issues MAP-NN)" } })
  .patch("/mappings/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "data_mapping", id, "write");
    const b = body as Partial<MappingBody>;
    return updateRow({
      actor, requestId, table: "data_mapping", entityType: "data_mapping", id, projectId,
      set: pickCols(b as Record<string, unknown>, MAPPING_COLS),
      beforeWrite: async (conn) => {
        await assertSameProject(conn, "endpoint", b.sourceEndpointId, projectId, { field: "sourceEndpointId" });
        await assertSameProject(conn, "endpoint", b.targetEndpointId, projectId, { field: "targetEndpointId" });
      },
    });
  }, { params: idParams, body: patchSchema(mappingBody), detail: { tags: ["mappings"], summary: "Update mapping" } })
  .post("/mappings/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "data_mapping", id, "write");
    return setArchived({ actor, requestId, table: "data_mapping", entityType: "data_mapping", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["mappings"], summary: "Archive mapping" } })
  .post("/mappings/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "data_mapping", id, "write");
    return setArchived({ actor, requestId, table: "data_mapping", entityType: "data_mapping", id, projectId, archive: false,
      parents: { source_endpoint_id: "endpoint", target_endpoint_id: "endpoint" } });
  }, { params: idParams, detail: { tags: ["mappings"], summary: "Restore mapping" } })
  .post("/mappings/:id/preview", async ({ params, body, actor }) => {
    await authorizeRow(actor, "data_mapping", params.id, "read");
    // Read-only: no withAudit, no writes, so it also works on locked projects.
    const record = (body as Static<typeof previewBody>).record as Record<string, unknown>;
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      throw new ValidationError("record must be a JSON object");
    }
    if (new TextEncoder().encode(JSON.stringify(record)).length > PREVIEW_MAX_BYTES) {
      throw new PayloadTooLargeError("preview record exceeds 64 KiB");
    }
    const built = await buildTransformForMapping(params.id);
    const r = built.apply(record);
    return r.ok
      ? { ok: true, out: r.out, warnings: built.warnings }
      : { ok: false, errors: r.errors, warnings: built.warnings };
  }, {
    params: idParams, body: previewBody,
    detail: { tags: ["mappings"], summary: "Preview a mapping: run a sample record through its active field rules (writes nothing)" },
  })
  .get("/mappings/:id/field-rules", async ({ params, query, actor }) => {
    await authorizeRow(actor, "data_mapping", params.id, "read");
    // Rules apply in ordinal order; that is the meaningful list order here.
    const rows = await db.query(
      `SELECT * FROM field_rule WHERE mapping_id = ? ORDER BY ordinal ASC, id ASC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["field-rules"], summary: "List field rules of a mapping" } })
  .post("/mappings/:id/field-rules", async ({ params, body, actor, requestId }) => {
    const mappingId = params.id;
    const projectId = await authorizeRow(actor, "data_mapping", mappingId, "write");
    const b = body as Static<typeof fieldRuleBody>;
    return withAudit({
      actor, entityType: "field_rule", action: "create", table: "field_rule", projectId, requestId,
      run: async (conn) => {
        await assertParentWritable(conn, "data_mapping", mappingId);
        const args = b.transformArgs != null ? JSON.stringify(b.transformArgs) : null;
        const newId = await conn.insertReturningId(
          `INSERT INTO field_rule (mapping_id, ordinal, source_field, source_type, target_field, target_type, transform, transform_args, required, default_if_empty, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [mappingId, b.ordinal ?? 0, b.sourceField, b.sourceType ?? null,
            b.targetField, b.targetType ?? null, b.transform ?? "copy", args,
            !!b.required, b.defaultIfEmpty ?? null, b.notes ?? null],
        );
        return (await loadRow(conn, "field_rule", newId)) as Row;
      },
    });
  }, { params: idParams, body: fieldRuleBody, detail: { tags: ["field-rules"], summary: "Add a field rule to a mapping" } })
  .patch("/field-rules/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "field_rule", id, "write");
    const set = pickCols(body as Record<string, unknown>, FIELD_RULE_COLS);
    // NOT NULL columns with defaults: null resets to the default.
    if (set.ordinal === null) set.ordinal = 0;
    if (set.transform === null) set.transform = "copy";
    if (set.required === null) set.required = false;
    return updateRow({
      actor, requestId, table: "field_rule", entityType: "field_rule", id, projectId, set, scopeSql: FIELD_RULE_SCOPE,
      beforeWrite: async (conn, cur) => { await assertParentWritable(conn, "data_mapping", Number(cur.mapping_id)); },
    });
  }, { params: idParams, body: patchSchema(fieldRuleBody), detail: { tags: ["field-rules"], summary: "Update field rule" } })
  .post("/field-rules/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "field_rule", id, "write");
    return setArchived({ actor, requestId, table: "field_rule", entityType: "field_rule", id, projectId, archive: true, scopeSql: FIELD_RULE_SCOPE });
  }, { params: idParams, detail: { tags: ["field-rules"], summary: "Archive field rule" } })
  .post("/field-rules/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "field_rule", id, "write");
    return setArchived({ actor, requestId, table: "field_rule", entityType: "field_rule", id, projectId, archive: false, scopeSql: FIELD_RULE_SCOPE, parents: { mapping_id: "data_mapping" } });
  }, { params: idParams, detail: { tags: ["field-rules"], summary: "Restore field rule" } });
