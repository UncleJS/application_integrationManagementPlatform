// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueEndpointLocalSeq } from "../../repo/ids.ts";
import { assertParentWritable } from "../../repo/scope.ts";
import { authPlugin, authorizeRow } from "../auth.ts";
import { loadRow, patchSchema, pickCols, setArchived, updateRow, upsertOverlay } from "../crud.ts";
import { idParams, literalUnion, numericParams, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { ENDPOINT_MECHANISM, ENDPOINT_PAGINATION_MODEL } from "../../shared/enums.ts";

export const WEBHOOK_SECRET_ENV_VAR_PATTERN = "^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$";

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
  // Webhook endpoints: JSONPath of the record version (a changed version is processed again).
  versionJsonpath: t.Optional(t.String({ maxLength: 255 })),
  // Name of the env var holding this webhook endpoint's HMAC secret (never the value).
  webhookSecretEnvVar: t.Optional(t.String({ maxLength: 128, pattern: WEBHOOK_SECRET_ENV_VAR_PATTERN })),
  notes: t.Optional(t.String()),
});
type EndpointBody = Static<typeof endpointBody>;

const overlayBody = t.Object({
  environmentId: t.Integer({ minimum: 1 }),
  baseUrl: t.Optional(t.String({ maxLength: 512 })),
  notes: t.Optional(t.String()),
});

const ENDPOINT_COLS: Record<string, string> = {
  name: "name", purpose: "purpose", mechanism: "mechanism", operation: "operation",
  pathOrResource: "path_or_resource", authMethodOverride: "auth_method_override",
  rateLimitNotes: "rate_limit_notes", paginationModel: "pagination_model",
  deltaSupported: "delta_supported", deltaField: "delta_field",
  idempotencyKeyJsonpath: "idempotency_key_jsonpath", versionJsonpath: "version_jsonpath", webhookSecretEnvVar: "webhook_secret_env_var", notes: "notes",
};

const systemIdParams = numericParams("systemId");
const endpointOverlayParams = numericParams("id", "overlayId");

// Owning-project check for endpoint_env_overlay (no project_id column).
const ENDPOINT_OVERLAY_SCOPE = "endpoint_id IN (SELECT id FROM endpoint WHERE project_id = ?)";

// Resolve an overlay for a write: the caller must be able to write its
// project, and the overlay must belong to the endpoint in the URL.
async function authorizeEndpointOverlay(actor: Parameters<typeof authorizeRow>[0], endpointId: number, overlayId: number): Promise<number> {
  const projectId = await authorizeRow(actor, "endpoint_env_overlay", overlayId, "write");
  const [rows] = await rawPool.query<RowDataPacket[]>(
    "SELECT endpoint_id FROM endpoint_env_overlay WHERE id = ?", [overlayId],
  );
  if (!rows[0] || Number(rows[0].endpoint_id) !== endpointId) {
    throw new NotFoundError(`endpoint_env_overlay #${overlayId} not found on endpoint #${endpointId}`);
  }
  return projectId;
}

export const endpointRoutes = new Elysia({ name: "endpoints" })
  .use(authPlugin())
  .get("/systems/:systemId/endpoints", async ({ params, query, actor }) => {
    await authorizeRow(actor, "system", params.systemId, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM endpoint WHERE system_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.systemId],
    );
    return rows;
  }, { params: systemIdParams, query: paginationQuery, detail: { tags: ["endpoints"], summary: "List endpoints in a system" } })
  .get("/endpoints/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "endpoint", params.id, "read");
    const r = await loadRow(rawPool, "endpoint", params.id);
    if (!r) throw new NotFoundError(`endpoint #${params.id} not found`);
    return r;
  }, { params: idParams, detail: { tags: ["endpoints"], summary: "Get endpoint" } })
  .post("/systems/:systemId/endpoints", async ({ params, body, actor, requestId }) => {
    const systemId = params.systemId;
    const projectId = await authorizeRow(actor, "system", systemId, "write");
    const b = body as EndpointBody;
    return withAudit({
      actor, entityType: "endpoint", action: "create", table: "endpoint", projectId, requestId,
      run: async (conn) => {
        await assertParentWritable(conn, "system", systemId);
        const [sysRows] = await conn.query<RowDataPacket[]>("SELECT stable_id FROM `system` WHERE id = ? AND project_id = ?", [systemId, projectId]);
        if (!sysRows[0]) throw new NotFoundError(`system #${systemId} not found`);
        const sysStableId = String(sysRows[0].stable_id);
        const localSeq = await issueEndpointLocalSeq(conn, projectId, systemId);
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO endpoint (system_id, project_id, local_seq, system_stable_id, name, purpose, mechanism, operation, path_or_resource, auth_method_override, rate_limit_notes, pagination_model, delta_supported, delta_field, idempotency_key_jsonpath, version_jsonpath, webhook_secret_env_var, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            systemId, projectId, localSeq, sysStableId,
            b.name, b.purpose ?? null, b.mechanism, b.operation ?? null,
            b.pathOrResource ?? null, b.authMethodOverride ?? null, b.rateLimitNotes ?? null,
            b.paginationModel ?? null, !!b.deltaSupported, b.deltaField ?? null,
            b.idempotencyKeyJsonpath ?? null, b.versionJsonpath ?? null, b.webhookSecretEnvVar ?? null, b.notes ?? null,
          ],
        );
        return (await loadRow(conn, "endpoint", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: systemIdParams, body: endpointBody, detail: { tags: ["endpoints"], summary: "Create endpoint (auto-issues SYS-X.E1/E2/…)" } })
  .patch("/endpoints/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "endpoint", id, "write");
    const set = pickCols(body as Record<string, unknown>, ENDPOINT_COLS);
    if (set.delta_supported === null) set.delta_supported = false;
    return updateRow({
      actor, requestId, table: "endpoint", entityType: "endpoint", id, projectId, set,
      beforeWrite: async (conn, cur) => { await assertParentWritable(conn, "system", Number(cur.system_id)); },
    });
  }, { params: idParams, body: patchSchema(endpointBody), detail: { tags: ["endpoints"], summary: "Update endpoint" } })
  .post("/endpoints/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "endpoint", id, "write");
    return setArchived({ actor, requestId, table: "endpoint", entityType: "endpoint", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["endpoints"], summary: "Archive endpoint" } })
  .post("/endpoints/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "endpoint", id, "write");
    return setArchived({ actor, requestId, table: "endpoint", entityType: "endpoint", id, projectId, archive: false });
  }, { params: idParams, detail: { tags: ["endpoints"], summary: "Restore endpoint" } })
  .get("/endpoints/:id/overlays", async ({ params, query, actor }) => {
    await authorizeRow(actor, "endpoint", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM endpoint_env_overlay WHERE endpoint_id = ? AND archived_at_UTC IS NULL ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["endpoints"], summary: "List environment overlays for an endpoint" } })
  .post("/endpoints/:id/overlays", async ({ params, body, actor, requestId }) => {
    const endpointId = params.id;
    const projectId = await authorizeRow(actor, "endpoint", endpointId, "write");
    const b = body as Static<typeof overlayBody>;
    return upsertOverlay({
      actor, requestId, table: "endpoint_env_overlay", entityType: "endpoint_env_overlay",
      parentCol: "endpoint_id", parentTable: "endpoint", parentId: endpointId, projectId,
      environmentId: b.environmentId,
      values: { base_url: b.baseUrl ?? null, notes: b.notes ?? null },
    });
  }, { params: idParams, body: overlayBody, detail: { tags: ["endpoints"], summary: "Upsert an environment overlay for an endpoint" } })
  .post("/endpoints/:id/overlays/:overlayId/archive", async ({ params, actor, requestId }) => {
    const projectId = await authorizeEndpointOverlay(actor, params.id, params.overlayId);
    await assertParentWritable(rawPool, "endpoint", params.id);
    return setArchived({
      actor, requestId, table: "endpoint_env_overlay", entityType: "endpoint_env_overlay", id: params.overlayId, projectId,
      archive: true, scopeSql: ENDPOINT_OVERLAY_SCOPE,
    });
  }, { params: endpointOverlayParams, detail: { tags: ["endpoints"], summary: "Remove (archive) an environment overlay from an endpoint" } });
