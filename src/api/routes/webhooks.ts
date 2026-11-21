// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { createHmac, timingSafeEqual } from "node:crypto";
import { Elysia } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import {
  BadRequestError, ConflictError, ForbiddenError, NotFoundError, PayloadTooLargeError, ServiceUnavailableError,
  UnauthorizedError, ValidationError,
} from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { enqueueFlow } from "../../engine/lifecycle.ts";
import { numericParams } from "../pagination.ts";

// Inbound webhook endpoint (unauthenticated by session; authenticated by HMAC).
//
//   x-imp-signature:   sha256=<hex HMAC-SHA256(secret, envCode + "." + rawBody)>
//   x-imp-environment: environment code (default DEV)
//
// The secret is read from the env var named by endpoint.webhook_secret_env_var,
// falling back to IMP_WEBHOOK_SHARED_SECRET. With neither configured the route
// answers 503 webhook_not_configured. The shared fallback secret is accepted
// only for non-PROD environments: a correctly signed request that targets PROD
// with it answers 403 webhook_prod_requires_endpoint_secret. The body must be
// a non-empty JSON object (otherwise 422). The request only enqueues (202).

export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;
const SECRET_ENV_RE = /^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$/;
const ENV_CODE_RE = /^[A-Za-z0-9_-]{1,16}$/;

async function readBodyCapped(request: Request, max: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new PayloadTooLargeError(`body exceeds ${max} bytes`);
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError(`body exceeds ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface ResolvedWebhookSecret { secret: string; perEndpoint: boolean }

export const WEBHOOK_SHARED_SECRET_VAR = "IMP_WEBHOOK_SHARED_SECRET";

// Pure (env injectable for unit tests): the endpoint's own secret wins; the
// shared fallback is flagged so the caller can refuse it for PROD. An endpoint
// that names IMP_WEBHOOK_SHARED_SECRET itself still uses the shared secret.
export function resolveWebhookSecret(
  envVarName: string | null, env: Record<string, string | undefined> = process.env,
): ResolvedWebhookSecret | null {
  if (envVarName && envVarName !== WEBHOOK_SHARED_SECRET_VAR && SECRET_ENV_RE.test(envVarName)) {
    const v = env[envVarName];
    if (v) return { secret: v, perEndpoint: true };
  }
  const shared = env[WEBHOOK_SHARED_SECRET_VAR];
  return shared ? { secret: shared, perEndpoint: false } : null;
}

// The caller chooses the environment (x-imp-environment), so whoever holds the
// shared fallback secret must not be able to push into PROD.
export function assertWebhookSecretAllowedForEnv(resolved: ResolvedWebhookSecret, envCode: string): void {
  if (envCode === "PROD" && !resolved.perEndpoint) {
    throw new ForbiddenError("webhook_prod_requires_endpoint_secret");
  }
}

export function webhookSignature(secret: string, envCode: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${envCode}.${rawBody}`).digest("hex");
}

function signatureMatches(header: string | null, expectedHex: string): boolean {
  if (!header) return false;
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!m) return false;
  const got = Buffer.from(m[1]!.toLowerCase(), "hex");
  const want = Buffer.from(expectedHex, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export const webhookRoutes = new Elysia({ name: "webhooks" })
  .post("/webhooks/:projectId/:endpointId", async ({ params, request, set }) => {
    const { projectId, endpointId } = params;
    const envCode = (request.headers.get("x-imp-environment") ?? "DEV").trim().toUpperCase();
    if (!ENV_CODE_RE.test(envCode)) throw new BadRequestError("invalid x-imp-environment header");

    const [epRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, mechanism, webhook_secret_env_var FROM endpoint
        WHERE id = ? AND project_id = ? AND archived_at_UTC IS NULL`,
      [endpointId, projectId],
    );
    const ep = epRows[0];
    if (!ep || ep.mechanism !== "webhook") throw new NotFoundError("webhook endpoint not found");

    const resolved = resolveWebhookSecret((ep.webhook_secret_env_var as string | null) ?? null);
    if (!resolved) throw new ServiceUnavailableError("webhook_not_configured");

    const rawBody = await readBodyCapped(request, WEBHOOK_MAX_BODY_BYTES);
    if (!signatureMatches(request.headers.get("x-imp-signature"), webhookSignature(resolved.secret, envCode, rawBody))) {
      throw new UnauthorizedError("invalid webhook signature");
    }
    assertWebhookSecretAllowedForEnv(resolved, envCode);

    if (rawBody.trim() === "") throw new ValidationError("webhook body is empty; expected a JSON object");
    let payload: unknown;
    try { payload = JSON.parse(rawBody); } catch { throw new BadRequestError("body is not valid JSON"); }
    if (payload == null || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length === 0) {
      throw new ValidationError("webhook body must be a non-empty JSON object");
    }

    const [projRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT archived_at_UTC FROM project WHERE id = ?", [projectId],
    );
    if (!projRows[0]) throw new NotFoundError("webhook endpoint not found");
    if (projRows[0].archived_at_UTC != null) throw new ConflictError("project is archived");

    const [flowRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT id FROM flow
        WHERE project_id = ? AND trigger_endpoint_id = ? AND trigger_type = 'webhook' AND archived_at_UTC IS NULL
        ORDER BY id ASC LIMIT 2`,
      [projectId, endpointId],
    );
    if (!flowRows[0]) throw new NotFoundError(`no webhook flow bound to endpoint #${endpointId}`);
    if (flowRows.length > 1) throw new ConflictError(`more than one webhook flow is bound to endpoint #${endpointId}`);
    const flowId = Number(flowRows[0].id);

    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [projectId, envCode],
    );
    if (!envRows[0]) throw new NotFoundError(`environment ${envCode} not found in this project`);
    const environmentId = Number(envRows[0].id);

    const job = await withAudit({
      actor: { kind: "system", label: `webhook:endpoint#${endpointId}` },
      entityType: "job_queue", action: "run", projectId, requestId: null,
      run: async (conn) => enqueueFlow(conn, {
        projectId, flowId, environmentId, triggerSource: "webhook", payload,
      }),
    });
    set.status = 202;
    return { jobId: job.id, queued: true as const };
  }, {
    params: numericParams("projectId", "endpointId"),
    // Raw body is read (and size-capped) by the handler so the HMAC covers the exact bytes.
    parse: "none",
    detail: { tags: ["webhooks"], summary: "Inbound webhook (HMAC-signed) → enqueues the bound flow (202)" },
  });
