import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueEndpointLocalSeq } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { ENDPOINT_MECHANISM, ENDPOINT_PAGINATION_MODEL } from "../../shared/enums.ts";

const endpointBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  purpose: t.Optional(t.String()),
  mechanism: literalUnion(ENDPOINT_MECHANISM),
  operation: t.Optional(t.String({ maxLength: 32 })),
  pathOrResource: t.Optional(t.String({ maxLength: 512 })),
  authMethodOverride: t.Optional(t.String({ maxLength: 64 })),
  rateLimitNotes: t.Optional(t.String()),
  paginationModel: t.Optional(literalUnion(ENDPOINT_PAGINATION_MODEL)),
  deltaSupported: t.Optional(t.Boolean()),
  deltaField: t.Optional(t.String({ maxLength: 128 })),
  idempotencyKeyJsonpath: t.Optional(t.String({ maxLength: 512 })),
  notes: t.Optional(t.String()),
});
type EndpointBody = Static<typeof endpointBody>;

const overlayBody = t.Object({
  environmentId: t.Number(),
  baseUrl: t.Optional(t.String({ maxLength: 512 })),
  notes: t.Optional(t.String()),
});

export const endpointRoutes = new Elysia({ name: "endpoints" })
  .use(authPlugin())
  .get("/systems/:systemId/endpoints", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM endpoint WHERE system_id = ? ORDER BY local_seq${pageClause(parsePagination(query))}`,
      [Number(params.systemId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["endpoints"], summary: "List endpoints in a system" } })
  .get("/endpoints/:id", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM endpoint WHERE id = ?", [Number(params.id)]);
    if (!rows[0]) throw new NotFoundError(`endpoint #${params.id}`);
    return rows[0];
  }, { detail: { tags: ["endpoints"], summary: "Get endpoint" } })
  .post("/systems/:systemId/endpoints", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const systemId = Number(params.systemId);
    return withAudit({
      actor, entityType: "endpoint", action: "create", table: "endpoint",
      run: async (conn) => {
        const [sysRows] = await conn.query<RowDataPacket[]>("SELECT project_id, stable_id FROM `system` WHERE id = ?", [systemId]);
        if (!sysRows[0]) throw new NotFoundError(`system #${systemId}`);
        const projectId = sysRows[0].project_id as number;
        const sysStableId = String(sysRows[0].stable_id);
        const localSeq = await issueEndpointLocalSeq(conn, projectId, systemId);
        const b = body as EndpointBody;
        const [res] = await conn.query(
          `INSERT INTO endpoint (system_id, project_id, local_seq, system_stable_id, name, purpose, mechanism, operation, path_or_resource, auth_method_override, rate_limit_notes, pagination_model, delta_supported, delta_field, idempotency_key_jsonpath, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            systemId, projectId, localSeq, sysStableId,
            b.name, b.purpose ?? null, b.mechanism, b.operation ?? null,
            b.pathOrResource ?? null, b.authMethodOverride ?? null, b.rateLimitNotes ?? null,
            b.paginationModel ?? null, !!b.deltaSupported, b.deltaField ?? null,
            b.idempotencyKeyJsonpath ?? null, b.notes ?? null,
          ],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM endpoint WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: endpointBody, detail: { tags: ["endpoints"], summary: "Create endpoint (auto-issues SYS-X.E1/E2/…)" } })
  .patch("/endpoints/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "endpoint", entityId: id, action: "update", table: "endpoint",
      run: async (conn) => {
        const map: Record<string, string> = {
          name: "name", purpose: "purpose", mechanism: "mechanism", operation: "operation",
          pathOrResource: "path_or_resource", authMethodOverride: "auth_method_override",
          rateLimitNotes: "rate_limit_notes", paginationModel: "pagination_model",
          deltaSupported: "delta_supported", deltaField: "delta_field",
          idempotencyKeyJsonpath: "idempotency_key_jsonpath", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<EndpointBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (sets.length) await conn.query(`UPDATE endpoint SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM endpoint WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`endpoint #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(endpointBody), detail: { tags: ["endpoints"], summary: "Update endpoint" } })
  .post("/endpoints/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "endpoint", entityId: id, action: "archive", table: "endpoint",
      run: async (conn) => {
        await conn.query("UPDATE endpoint SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM endpoint WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["endpoints"], summary: "Archive endpoint" } })
  .post("/endpoints/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "endpoint", entityId: id, action: "restore", table: "endpoint",
      run: async (conn) => {
        await conn.query("UPDATE endpoint SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM endpoint WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["endpoints"], summary: "Restore endpoint" } })
  .get("/endpoints/:id/overlays", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM endpoint_env_overlay WHERE endpoint_id = ?${pageClause(parsePagination(query))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["endpoints"], summary: "List environment overlays for an endpoint" } })
  .post("/endpoints/:id/overlays", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const endpointId = Number(params.id);
    return withAudit({
      actor, entityType: "endpoint_env_overlay", action: "create", table: "endpoint_env_overlay",
      run: async (conn) => {
        const b = body as Static<typeof overlayBody>;
        const [res] = await conn.query(
          `INSERT INTO endpoint_env_overlay (endpoint_id, environment_id, base_url, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))
           ON DUPLICATE KEY UPDATE base_url = VALUES(base_url), notes = VALUES(notes), updated_at_UTC = UTC_TIMESTAMP(6)`,
          [endpointId, b.environmentId, b.baseUrl ?? null, b.notes ?? null],
        ) as any;
        const id = res.insertId || 0;
        const [out] = await conn.query<RowDataPacket[]>(
          "SELECT * FROM endpoint_env_overlay WHERE endpoint_id = ? AND environment_id = ?",
          [endpointId, b.environmentId],
        );
        return out[0] ?? { id };
      },
    });
  }, { body: overlayBody, detail: { tags: ["endpoints"], summary: "Upsert an environment overlay for an endpoint" } });
