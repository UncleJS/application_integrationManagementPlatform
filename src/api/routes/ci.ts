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
// 401 for a missing, unknown, revoked or expired token; 403 for a missing
// scope; 404 for a project that does not exist, is archived or belongs to
// another client than the token's (no existence leak); 409 while drift is off.
import { Elysia, t } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "../../shared/errors.ts";
import type { Actor } from "../../repo/context.ts";
import { checkProject, ciVerdict, driftEnabled, driftSummary, projectCheckSettled } from "../../drift/run.ts";
import { literalUnion } from "../pagination.ts";
import { hashToken, type TokenScope } from "./api-tokens.ts";

const tags = ["ci"];
const CHECK_INTERVAL_MS = 30_000;
const lastCheck = new Map<number, number>();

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
  }, { params, query, detail: { tags, summary: "Run a drift check of a project now (API token, scope drift:check)" } });
