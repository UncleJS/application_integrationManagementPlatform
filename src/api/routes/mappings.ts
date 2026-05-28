import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { MAPPING_DIRECTION, UNIQUE_KEY_STRATEGY, UNMAPPED_POLICY } from "../../shared/enums.ts";

const mappingBody = t.Object({
  entity: t.String({ minLength: 1, maxLength: 128 }),
  sourceEndpointId: t.Number(),
  targetEndpointId: t.Number(),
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
  ordinal: t.Optional(t.Number()),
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

export const mappingRoutes = new Elysia({ name: "mappings" })
  .use(authPlugin())
  .get("/projects/:projectId/mappings", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM data_mapping WHERE project_id = ? ORDER BY id${pageClause(parsePagination(query))}`,
      [Number(params.projectId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["mappings"], summary: "List mappings" } })
  .get("/mappings/:id", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM data_mapping WHERE id = ?", [Number(params.id)]);
    if (!rows[0]) throw new NotFoundError(`mapping #${params.id}`);
    return rows[0];
  }, { detail: { tags: ["mappings"], summary: "Get mapping" } })
  .post("/projects/:projectId/mappings", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "data_mapping", action: "create", table: "data_mapping",
      run: async (conn) => {
        const stableId = await issueProjectScopedStableId(conn, projectId, "mapping");
        const b = body as MappingBody;
        const enumLookups = b.enumLookupsJson != null ? JSON.stringify(b.enumLookupsJson) : null;
        const [res] = await conn.query(
          `INSERT INTO data_mapping (project_id, stable_id, entity, source_endpoint_id, target_endpoint_id, direction, unique_key_strategy, source_unique_field, target_unique_field, unmapped_field_policy, enum_lookups_json, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, stableId, b.entity, b.sourceEndpointId, b.targetEndpointId,
            b.direction ?? "one_way", b.uniqueKeyStrategy ?? "source_field",
            b.sourceUniqueField ?? null, b.targetUniqueField ?? null,
            b.unmappedFieldPolicy ?? "ignore", enumLookups, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM data_mapping WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: mappingBody, detail: { tags: ["mappings"], summary: "Create mapping (auto-issues MAP-NN)" } })
  .patch("/mappings/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "data_mapping", entityId: id, action: "update", table: "data_mapping",
      run: async (conn) => {
        const map: Record<string, string> = {
          entity: "entity", sourceEndpointId: "source_endpoint_id", targetEndpointId: "target_endpoint_id",
          direction: "direction", uniqueKeyStrategy: "unique_key_strategy",
          sourceUniqueField: "source_unique_field", targetUniqueField: "target_unique_field",
          unmappedFieldPolicy: "unmapped_field_policy", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<MappingBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (Object.prototype.hasOwnProperty.call(b, "enumLookupsJson")) {
          sets.push("`enum_lookups_json` = ?"); vals.push(JSON.stringify(b.enumLookupsJson));
        }
        if (sets.length) await conn.query(`UPDATE data_mapping SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM data_mapping WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`mapping #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(mappingBody), detail: { tags: ["mappings"], summary: "Update mapping" } })
  .post("/mappings/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "data_mapping", entityId: id, action: "archive", table: "data_mapping",
      run: async (conn) => {
        await conn.query("UPDATE data_mapping SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM data_mapping WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["mappings"], summary: "Archive mapping" } })
  .post("/mappings/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "data_mapping", entityId: id, action: "restore", table: "data_mapping",
      run: async (conn) => {
        await conn.query("UPDATE data_mapping SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM data_mapping WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["mappings"], summary: "Restore mapping" } })
  .get("/mappings/:id/field-rules", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM field_rule WHERE mapping_id = ? ORDER BY ordinal, id${pageClause(parsePagination(query))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["field-rules"], summary: "List field rules of a mapping" } })
  .post("/mappings/:id/field-rules", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const mappingId = Number(params.id);
    return withAudit({
      actor, entityType: "field_rule", action: "create", table: "field_rule",
      run: async (conn) => {
        const b = body as Static<typeof fieldRuleBody>;
        const args = b.transformArgs != null ? JSON.stringify(b.transformArgs) : null;
        const [res] = await conn.query(
          `INSERT INTO field_rule (mapping_id, ordinal, source_field, source_type, target_field, target_type, transform, transform_args, required, default_if_empty, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [mappingId, b.ordinal ?? 0, b.sourceField, b.sourceType ?? null,
            b.targetField, b.targetType ?? null, b.transform ?? "copy", args,
            !!b.required, b.defaultIfEmpty ?? null, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM field_rule WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: fieldRuleBody, detail: { tags: ["field-rules"], summary: "Add a field rule to a mapping" } })
  .patch("/field-rules/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "field_rule", entityId: id, action: "update", table: "field_rule",
      run: async (conn) => {
        const map: Record<string, string> = {
          ordinal: "ordinal", sourceField: "source_field", sourceType: "source_type",
          targetField: "target_field", targetType: "target_type",
          transform: "transform", required: "required", defaultIfEmpty: "default_if_empty", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<Static<typeof fieldRuleBody>>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (Object.prototype.hasOwnProperty.call(b, "transformArgs")) {
          sets.push("`transform_args` = ?"); vals.push(JSON.stringify(b.transformArgs));
        }
        if (sets.length) await conn.query(`UPDATE field_rule SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM field_rule WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`field_rule #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(fieldRuleBody), detail: { tags: ["field-rules"], summary: "Update field rule" } })
  .post("/field-rules/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "field_rule", entityId: id, action: "archive", table: "field_rule",
      run: async (conn) => {
        await conn.query("UPDATE field_rule SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM field_rule WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["field-rules"], summary: "Archive field rule" } });
