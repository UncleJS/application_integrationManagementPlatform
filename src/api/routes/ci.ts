// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// CI routes (Phase 3), authenticated ONLY by an API token
// ("Authorization: Bearer imp_…", see api-tokens.ts). Mounted before the
// cookie authPlugin in server.ts, so sessions never reach these routes and
// tokens never reach the cookie routes.
//
//   GET   /ci/projects/:stableId/drift          scope drift:read   stored report
//   POST  /ci/projects/:stableId/drift/check    scope drift:check  fresh check
//                                               (at most once per project per 30 s;
//                                               otherwise the stored report)
// ?failOn=drift (default): ok only when every link is in sync.
// ?failOn=error: only error findings, unreadable workflows and unchecked links fail.
//
//   POST  /ci/projects/:stableId/flows/:flowStableId/deploy   scope deploy:write
//                                               (Phase 4) deploy the merged workflow
//                                               of a flow; at most once per flow and
//                                               environment per 30 s (429 otherwise)
//
// 401 for a missing, unknown, revoked or expired token; 403 for a missing
// scope; 404 for a project that does not exist, is archived or belongs to
// another client than the token's (no existence leak); 409 while drift is off.
//
//   POST  /__test/reset-caches                 TEST ONLY: answers 404 unless the
//                                               process runs with IMP_TEST_HOOKS=1;
//                                               clears every in-memory cache and
//                                               throttle registered in
//                                               src/shared/testHooks.ts
import { Elysia, t } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { ConflictError, ForbiddenError, HttpError, NotFoundError, TooManyRequestsError, UnauthorizedError } from "../../shared/errors.ts";
import type { Actor } from "../../repo/context.ts";
import { checkProject, ciVerdict, driftEnabled, driftSummary, projectCheckSettled } from "../../drift/run.ts";
import { literalUnion } from "../pagination.ts";
import { hashToken, type TokenScope } from "./api-tokens.ts";
import { deployFlow } from "../../deploy/run.ts";
import { deployBody } from "./deploy.ts";
import { sanitizeRequestId } from "../auth.ts";
import { TEST_HOOKS_ENABLED, registerTestReset, runTestResets } from "../../shared/testHooks.ts";

const tags = ["ci"];
const CHECK_INTERVAL_MS = 30_000;
const lastCheck = new Map<number, number>();
const DEPLOY_INTERVAL_MS = 30_000;
const lastDeploy = new Map<string, number>();

/** Forget every throttle (tests only: ids restart when the test DB is reset). */
export function resetCiThrottles(): void {
  lastCheck.clear();
  lastDeploy.clear();
}
registerTestReset(resetCiThrottles);

async function authenticate(request: Request, scope: TokenScope): Promise<Row> {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(imp_[A-Za-z0-9_-]{20,100})\s*$/.exec(h);
  if (!m) throw new UnauthorizedError("api_token_required");
  const tok = (await db.query(
    `SELECT id, name, to_jsonb(scopes) AS scopes, client_id, expires_at_UTC, revoked_at_UTC,
            (last_used_at_UTC IS NULL OR last_used_at_UTC < now() - interval '1 minute') AS touch
       FROM api_token WHERE token_sha256 = ?`,
    [hashToken(m[1]!)],
  ))[0];
  if (!tok || tok.revoked_at_UTC != null) throw new UnauthorizedError("invalid_api_token");
  if (tok.expires_at_UTC != null && new Date(tok.expires_at_UTC).getTime() <= Date.now()) throw new UnauthorizedError("api_token_expired");
  if (tok.touch === true) await db.exec("UPDATE api_token SET last_used_at_UTC = now() WHERE id = ?", [tok.id]);
  const scopes: string[] = Array.isArray(tok.scopes) ? tok.scopes : [];
  if (!scopes.includes(scope)) throw new ForbiddenError(`api token lacks scope ${scope}`);
  return tok;
}

async function projectFor(tok: Row, stableId: string): Promise<{ id: number; stable_id: string; name: string }> {
  const p = (await db.query(
    "SELECT id, stable_id, name, client_id FROM project WHERE stable_id = ? AND archived_at_UTC IS NULL", [stableId],
  ))[0];
  if (!p || (tok.client_id != null && Number(tok.client_id) !== Number(p.client_id))) throw new NotFoundError("project not found");
  return { id: Number(p.id), stable_id: String(p.stable_id), name: String(p.name) };
}

const params = t.Object({ stableId: t.String({ minLength: 1, maxLength: 32 }) });
const query = t.Object({ failOn: t.Optional(literalUnion(["drift", "error"] as const)) });

async function report(project: { id: number; stable_id: string; name: string }, failOn: "drift" | "error", extra: Record<string, unknown> = {}) {
  const s = await driftSummary(project.id);
  // No user names or e-mails for token holders.
  const items = s.items.map(({ checked_by_name: _drop, ...i }) => i);
  return { project: project.stable_id, projectName: project.name, ok: ciVerdict(s, failOn), failOn, ...extra, ...s, items };
}

export const ciRoutes = new Elysia({ name: "ci" })
  .get("/ci/projects/:stableId/drift", async ({ request, params, query }) => {
    const tok = await authenticate(request, "drift:read");
    const project = await projectFor(tok, params.stableId);
    if (!(await driftEnabled())) throw new ConflictError("drift_check_disabled");
    return report(project, query.failOn ?? "drift");
  }, { params, query, detail: { tags, summary: "Stored drift report of a project (API token, scope drift:read)" } })
  .post("/ci/projects/:stableId/drift/check", async ({ request, params, query }) => {
    const tok = await authenticate(request, "drift:check");
    const project = await projectFor(tok, params.stableId);
    if (!(await driftEnabled())) throw new ConflictError("drift_check_disabled");
    const last = lastCheck.get(project.id) ?? 0;
    if (Date.now() - last < CHECK_INTERVAL_MS) {
      // Wait for a check that is still running, so the answer is never older than it.
      await projectCheckSettled(project.id);
      return report(project, query.failOn ?? "drift", { checked: 0, throttled: true });
    }
    lastCheck.set(project.id, Date.now());
    const actor: Actor = { kind: "system", label: `ci:${String(tok.name).slice(0, 100)}` };
    let checked: number;
    try { checked = await checkProject(project.id, actor, "ci"); }
    catch (e) { lastCheck.delete(project.id); throw e; }
    return report(project, query.failOn ?? "drift", { checked, throttled: false });
  }, { params, query, detail: { tags, summary: "Run a drift check of a project now (API token, scope drift:check)" } })
  .post("/ci/projects/:stableId/flows/:flowStableId/deploy", async ({ request, params, body }) => {
    const tok = await authenticate(request, "deploy:write");
    const requestId = sanitizeRequestId(request.headers.get("x-request-id"));
    const project = await projectFor(tok, params.stableId);
    const flow = (await db.query(
      "SELECT id FROM flow WHERE project_id = ? AND stable_id = ? AND archived_at_UTC IS NULL", [project.id, params.flowStableId],
    ))[0];
    if (!flow) throw new NotFoundError("flow not found");
    const key = `${flow.id}/${body.environment.toUpperCase()}`;
    const last = lastDeploy.get(key) ?? 0;
    if (Date.now() - last < DEPLOY_INTERVAL_MS) {
      throw new TooManyRequestsError("deploy_throttled", { retryAfterSeconds: Math.ceil((DEPLOY_INTERVAL_MS - (Date.now() - last)) / 1000) });
    }
    lastDeploy.set(key, Date.now());
    const actor: Actor = { kind: "system", label: `ci:${String(tok.name).slice(0, 100)}` };
    let res;
    try {
      res = await deployFlow({
        actor, via: "ci", flowId: Number(flow.id), envCode: body.environment, commitSha: body.commitSha ?? null,
        activate: body.activate === true, requestId,
      });
    } catch (e) {
      // A refused deploy (e.g. run before the merge landed) may retry at once;
      // an engine failure keeps the throttle so n8n is not hammered.
      if (e instanceof HttpError && e.status < 500) lastDeploy.delete(key);
      throw e;
    }
    return { project: project.stable_id, flow: params.flowStableId, ok: true, ...res };
  }, {
    params: t.Object({ stableId: t.String({ minLength: 1, maxLength: 32 }), flowStableId: t.String({ minLength: 1, maxLength: 32 }) }),
    body: deployBody,
    detail: { tags, summary: "Deploy the merged workflow of a flow to an environment (API token, scope deploy:write)" },
  })
  // Test-only hook (see the header). Lives here because the CI routes are
  // mounted before the cookie authPlugin; without IMP_TEST_HOOKS=1 it is a 404
  // like any unknown route.
  .post("/__test/reset-caches", () => {
    if (!TEST_HOOKS_ENABLED) throw new NotFoundError("not_found");
    return { ok: true, resets: runTestResets() };
  }, { detail: { hide: true } });
