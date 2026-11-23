// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// API tokens for CI (Phase 3), platform admin only:
//   GET   /admin/api-tokens              ?includeRevoked=true
//   POST  /admin/api-tokens              create; the token is in the answer ONCE
//   POST  /admin/api-tokens/:id/revoke   (audited as archive)
// A token is "imp_" + 32 random bytes (base64url). Only its SHA-256 is stored,
// plus the first characters (token_prefix) so admins can tell tokens apart.
// Tokens only work on /api/v1/ci/... (ci.ts), never on cookie routes.
import { Elysia, t } from "elysia";
import { createHash, randomBytes } from "node:crypto";
import { db, type Queryable, type Row } from "../../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { authPlugin, requireAdmin } from "../auth.ts";
import { idParams } from "../pagination.ts";

const tags = ["ci"];
export const TOKEN_SCOPES = ["drift:read", "drift:check", "deploy:write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
const PREFIX_LEN = 12;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function newToken(): string {
  return `imp_${randomBytes(32).toString("base64url")}`;
}

const TOKEN_SELECT = `
  SELECT k.id, k.name, k.token_prefix, to_jsonb(k.scopes) AS scopes, k.client_id, c.name AS client_name, k.notes,
         k.created_by, COALESCE(u.display_name, u.email) AS created_by_name, k.created_at_UTC,
         k.expires_at_UTC, k.last_used_at_UTC, k.revoked_at_UTC
    FROM api_token k
    LEFT JOIN client c ON c.id = k.client_id
    LEFT JOIN app_user u ON u.id = k.created_by`;

async function loadToken(q: Pick<Queryable, "query">, id: number): Promise<Row> {
  const r = (await q.query(`${TOKEN_SELECT} WHERE k.id = ?`, [id]))[0];
  if (!r) throw new NotFoundError(`api_token #${id} not found`);
  return r;
}

const createBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  scopes: t.Array(t.Union(TOKEN_SCOPES.map((s) => t.Literal(s))), { minItems: 1, maxItems: TOKEN_SCOPES.length }),
  clientId: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
  // Full ISO 8601 UTC (…Z); null = never expires.
  expiresAtUTC: t.Optional(t.Union([t.String({ maxLength: 40 }), t.Null()])),
  notes: t.Optional(t.Union([t.String({ maxLength: 2000 }), t.Null()])),
});

export const apiTokenRoutes = new Elysia({ name: "api-tokens" })
  .use(authPlugin())
  .get("/admin/api-tokens", async ({ actor, query }) => {
    requireAdmin(actor);
    const all = query.includeRevoked === "true";
    return db.query(`${TOKEN_SELECT} ${all ? "" : "WHERE k.revoked_at_UTC IS NULL"} ORDER BY k.revoked_at_UTC NULLS FIRST, lower(k.name)`);
  }, { query: t.Object({ includeRevoked: t.Optional(t.String()) }), detail: { tags, summary: "API tokens for CI (platform admin)" } })
  .post("/admin/api-tokens", async ({ actor, body, requestId }) => {
    requireAdmin(actor);
    const name = body.name.trim();
    if (!name) throw new ValidationError("name is required");
    let expires: Date | null = null;
    if (body.expiresAtUTC) {
      expires = new Date(body.expiresAtUTC);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(body.expiresAtUTC) || Number.isNaN(expires.getTime())) {
        throw new ValidationError("expiresAtUTC must be an ISO 8601 date-time such as 2027-01-31T00:00:00Z");
      }
      if (expires.getTime() <= Date.now()) throw new ValidationError("expiresAtUTC must be in the future");
    }
    const scopes = [...new Set(body.scopes)];
    const token = newToken();
    const created = await withAudit({
      actor, entityType: "api_token", action: "create", table: "api_token", projectId: null, requestId,
      run: async (conn) => {
        if (body.clientId != null) {
          const c = (await conn.query("SELECT archived_at_UTC FROM client WHERE id = ?", [body.clientId]))[0];
          if (!c) throw new ValidationError("client not found", { field: "clientId" });
          if (c.archived_at_UTC != null) throw new ConflictError("client is archived");
        }
        const dup = await conn.query("SELECT 1 FROM api_token WHERE lower(name) = lower(?) AND revoked_at_UTC IS NULL", [name]);
        if (dup.length) throw new ConflictError("an active API token with this name already exists");
        const id = await conn.insertReturningId(
          `INSERT INTO api_token (name, token_prefix, token_sha256, scopes, client_id, notes, created_by, created_at_UTC, updated_at_UTC, expires_at_UTC)
           VALUES (?, ?, ?, ARRAY[?]::text[], ?, ?, ?, now(), now(), ?)`,
          [name, token.slice(0, PREFIX_LEN), hashToken(token), scopes, body.clientId ?? null, body.notes ?? null,
            actor.kind === "user" ? actor.userId : null, expires],
        );
        return { id };
      },
    });
    // The only time the token is returned.
    return { ...(await loadToken(db, created.id)), token };
  }, { body: createBody, detail: { tags, summary: "Create an API token (platform admin); the token is shown once" } })
  .post("/admin/api-tokens/:id/revoke", async ({ actor, params, requestId }) => {
    requireAdmin(actor);
    await withAudit({
      actor, entityType: "api_token", entityId: params.id, action: "archive", table: "api_token", projectId: null, requestId,
      run: async (conn) => {
        const r = (await conn.query("SELECT revoked_at_UTC FROM api_token WHERE id = ?", [params.id]))[0];
        if (!r) throw new NotFoundError(`api_token #${params.id} not found`);
        if (r.revoked_at_UTC != null) throw new ConflictError("token is already revoked");
        await conn.exec("UPDATE api_token SET revoked_at_UTC = now(), updated_at_UTC = now() WHERE id = ?", [params.id]);
      },
    });
    return loadToken(db, params.id);
  }, { params: idParams, detail: { tags, summary: "Revoke an API token (platform admin); it stops working at once" } });
