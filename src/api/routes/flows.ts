import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { FLOW_DIRECTION, FLOW_TRIGGER_TYPE } from "../../shared/enums.ts";

const flowBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  direction: t.Optional(literalUnion(FLOW_DIRECTION)),
  triggerType: literalUnion(FLOW_TRIGGER_TYPE),
  triggerCron: t.Optional(t.String({ maxLength: 64 })),
  triggerEndpointId: t.Optional(t.Number()),
  operationTypes: t.Optional(t.String({ maxLength: 64 })),
  deletePropagation: t.Optional(t.Union([t.Literal("none"), t.Literal("soft"), t.Literal("hard")])),
  expectedVolume: t.Optional(t.Number()),
  orderingNotes: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
type FlowBody = Static<typeof flowBody>;

const linkBody = t.Object({ id: t.Number(), ordinal: t.Optional(t.Number()) });

export const flowRoutes = new Elysia({ name: "flows" })
  .use(authPlugin())
  .get("/projects/:projectId/flows", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM flow WHERE project_id = ? ORDER BY id${pageClause(parsePagination(query))}`,
      [Number(params.projectId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["flows"], summary: "List flows" } })
  .get("/flows/:id", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM flow WHERE id = ?", [Number(params.id)]);
    if (!rows[0]) throw new NotFoundError(`flow #${params.id}`);
    return rows[0];
  }, { detail: { tags: ["flows"], summary: "Get flow" } })
  .post("/projects/:projectId/flows", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "flow", action: "create", table: "flow",
      run: async (conn) => {
        const stableId = await issueProjectScopedStableId(conn, projectId, "flow");
        const b = body as FlowBody;
        const [res] = await conn.query(
          `INSERT INTO flow (project_id, stable_id, name, direction, trigger_type, trigger_cron, trigger_endpoint_id, operation_types, delete_propagation, expected_volume, ordering_notes, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, stableId, b.name, b.direction ?? "a_to_b", b.triggerType,
            b.triggerCron ?? null, b.triggerEndpointId ?? null,
            b.operationTypes ?? "upsert", b.deletePropagation ?? "none",
            b.expectedVolume ?? null, b.orderingNotes ?? null, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: flowBody, detail: { tags: ["flows"], summary: "Create flow (auto-issues FLOW-NN)" } })
  .patch("/flows/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "flow", entityId: id, action: "update", table: "flow",
      run: async (conn) => {
        const map: Record<string, string> = {
          name: "name", direction: "direction", triggerType: "trigger_type",
          triggerCron: "trigger_cron", triggerEndpointId: "trigger_endpoint_id",
          operationTypes: "operation_types", deletePropagation: "delete_propagation",
          expectedVolume: "expected_volume", orderingNotes: "ordering_notes", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<FlowBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (sets.length) await conn.query(`UPDATE flow SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`flow #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(flowBody), detail: { tags: ["flows"], summary: "Update flow" } })
  .post("/flows/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "flow", entityId: id, action: "archive", table: "flow",
      run: async (conn) => {
        await conn.query("UPDATE flow SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["flows"], summary: "Archive flow" } })
  .post("/flows/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "flow", entityId: id, action: "restore", table: "flow",
      run: async (conn) => {
        await conn.query("UPDATE flow SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["flows"], summary: "Restore flow" } })
  // ── link tables ─────────────────────────────────────────────────────────
  .get("/flows/:id/connections", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT fc.*, c.stable_id, c.name FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL ORDER BY fc.ordinal${pageClause(parsePagination(query))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["flows"], summary: "List connections used by flow" } })
  .post("/flows/:id/connections", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const flowId = Number(params.id);
    return withAudit({
      actor, entityType: "flow_connection", action: "create", table: "flow_connection",
      run: async (conn) => {
        const b = body as Static<typeof linkBody>;
        await conn.query(
          `INSERT INTO flow_connection (flow_id, connection_id, ordinal, created_at_UTC) VALUES (?, ?, ?, UTC_TIMESTAMP(6))
           ON DUPLICATE KEY UPDATE ordinal = VALUES(ordinal), archived_at_UTC = NULL`,
          [flowId, b.id, b.ordinal ?? 0],
        );
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow_connection WHERE flow_id = ? AND connection_id = ?", [flowId, b.id]);
        return out[0];
      },
    });
  }, { body: linkBody, detail: { tags: ["flows"], summary: "Link a connection to a flow" } })
  .get("/flows/:id/mappings", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT fm.*, m.stable_id, m.entity FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL ORDER BY fm.ordinal${pageClause(parsePagination(query))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["flows"], summary: "List mappings used by flow" } })
  .post("/flows/:id/mappings", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const flowId = Number(params.id);
    return withAudit({
      actor, entityType: "flow_mapping", action: "create", table: "flow_mapping",
      run: async (conn) => {
        const b = body as Static<typeof linkBody>;
        await conn.query(
          `INSERT INTO flow_mapping (flow_id, mapping_id, ordinal, created_at_UTC) VALUES (?, ?, ?, UTC_TIMESTAMP(6))
           ON DUPLICATE KEY UPDATE ordinal = VALUES(ordinal), archived_at_UTC = NULL`,
          [flowId, b.id, b.ordinal ?? 0],
        );
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM flow_mapping WHERE flow_id = ? AND mapping_id = ?", [flowId, b.id]);
        return out[0];
      },
    });
  }, { body: linkBody, detail: { tags: ["flows"], summary: "Link a mapping to a flow" } });
