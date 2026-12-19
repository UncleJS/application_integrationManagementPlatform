// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Optional execution adapter (Phase 1: link and observe). IMP does not run
// anything: it links a flow to the workflow that implements it in an engine
// (n8n) and shows the runs the engine reports, labelled "observed".
//
// Execution targets (engine instances), platform admin only:
//   GET   /admin/execution-targets            ?includeArchived=true
//   POST  /admin/execution-targets
//   PATCH /admin/execution-targets/:id
//   POST  /admin/execution-targets/:id/archive | /restore
//   POST  /admin/execution-targets/:id/test   check URL and API key
// Admins may configure targets while the adapter is off.
//
// Per project and flow (adapter must be on, else 409 execution_adapter_disabled):
//   GET   /projects/:projectId/execution-targets                       integration manager
//   GET   /projects/:projectId/execution-targets/:targetId/workflows   integration manager
//   GET   /flows/:id/implementations          project viewer ({ enabled:false, items:[] } when off)
//   POST  /flows/:id/implementations          integration manager: link a workflow for an environment
//   GET   /flow-implementations/:id/executions  project viewer
//   POST  /flow-implementations/:id/refresh   editor: re-read the engine now
//   POST  /flow-implementations/:id/archive   integration manager: unlink
// Links are implementation metadata, not design: they may be added and
// removed on locked and approved projects (not on archived ones).
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import type { Actor } from "../../repo/context.ts";
import {
  AdapterError, ENGINE_KINDS, adapterFor, assertSecretName, normalizeBaseUrl, readSecret,
} from "../../adapters/execution.ts";
import { N8nAdapter } from "../../adapters/n8n.ts";
import { executionAdapterEnabled, syncImplementation } from "../../adapters/sync.ts";
import { authPlugin, authorizeRow, requireAdmin, requireProjectManage, requireProjectRead } from "../auth.ts";
import { manualThrottle } from "./drift.ts";
import { idParams, literalUnion, numericParams, paginationQuery, pageClause, parsePagination, projectIdParams } from "../pagination.ts";

const tags = ["execution"];
const lastRefresh = new Map<number, number>();

async function requireEnabled(): Promise<void> {
  if (!(await executionAdapterEnabled())) throw new ConflictError("execution_adapter_disabled");
}

/** An engine call failed while serving a request: 502 with a safe message. */
function engineError(e: unknown): never {
  if (e instanceof AdapterError) {
    if (e.status === 404) throw new ValidationError("workflow_not_found", { message: e.publicMessage });
    throw new HttpError(502, "engine_unavailable", { message: e.publicMessage });
  }
  throw e;
}

// ── Targets ─────────────────────────────────────────────────────────────────

const targetBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  engineKind: t.Optional(literalUnion(ENGINE_KINDS)),
  baseUrl: t.String({ minLength: 1, maxLength: 500 }),
  apiKeySecretName: t.String({ minLength: 1, maxLength: 128 }),
  clientId: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
  // Phase 4: the environment (DEV, TEST, ...) this target serves for a flow's first deploy.
  deployEnvCode: t.Optional(t.Union([t.String({ pattern: "^[A-Za-z][A-Za-z0-9_]{0,15}$" }), t.Null()])),
  notes: t.Optional(t.Union([t.String(), t.Null()])),
});
const targetPatch = t.Partial(targetBody);
const envCodeOf = (v: string | null | undefined) => (v?.trim() ? v.trim().toUpperCase() : null);

// Columns safe for any reader (no secret values exist, only the name).
const TARGET_SELECT = `
  SELECT t.id, t.name, t.engine_kind, t.base_url, t.api_key_secret_name, t.client_id, c.name AS client_name, t.deploy_env_code, t.notes,
         t.last_test_at_UTC, t.last_test_ok, t.last_test_message, t.created_at_UTC, t.updated_at_UTC, t.archived_at_UTC,
         (SELECT COUNT(*)::int FROM flow_implementation fi WHERE fi.execution_target_id = t.id AND fi.archived_at_UTC IS NULL) AS link_count
    FROM execution_target t LEFT JOIN client c ON c.id = t.client_id`;

function withSecretState(r: Row): Row {
  return { ...r, secret_configured: readSecret(String(r.api_key_secret_name)) != null };
}

async function loadTarget(q: Pick<Queryable, "query">, id: number): Promise<Row> {
  const r = (await q.query(`${TARGET_SELECT} WHERE t.id = ?`, [id]))[0];
  if (!r) throw new NotFoundError(`execution_target #${id} not found`);
  return withSecretState(r);
}

async function assertClient(q: Pick<Queryable, "query">, clientId: number | null | undefined): Promise<void> {
  if (clientId == null) return;
  const r = (await q.query("SELECT archived_at_UTC FROM client WHERE id = ?", [clientId]))[0];
  if (!r) throw new ValidationError("clientId must reference a client", { field: "clientId" });
  if (r.archived_at_UTC != null) throw new ValidationError("clientId references an archived client", { field: "clientId" });
}

// A target the project may use: active, and for every client or the project's own.
async function usableTarget(q: Pick<Queryable, "query">, targetId: number, projectId: number): Promise<Row> {
  const r = (await q.query(
    `SELECT t.* FROM execution_target t JOIN project p ON p.id = ?
      WHERE t.id = ? AND t.archived_at_UTC IS NULL AND (t.client_id IS NULL OR t.client_id = p.client_id)`,
    [projectId, targetId],
  ))[0];
  if (!r) throw new ValidationError("executionTargetId must reference an active execution target available to this project", { field: "executionTargetId" });
  return r;
}

// ── Implementations ─────────────────────────────────────────────────────────

const IMPL_SELECT = `
  SELECT fi.id, fi.flow_id, fi.environment_id, e.code AS environment_code, e.name AS environment_name,
         fi.execution_target_id, t.name AS target_name, t.engine_kind, t.base_url,
         t.archived_at_UTC AS target_archived_at_UTC,
         fi.external_workflow_id, fi.external_url, fi.workflow_name, fi.workflow_active, fi.workflow_updated_at_UTC,
         fi.linked_UTC, fi.linked_by, u.display_name AS linked_by_name,
         fi.last_sync_at_UTC, fi.last_sync_ok, fi.last_sync_message,
         lo.external_execution_id AS last_execution_id, lo.status AS last_execution_status,
         lo.started_at_UTC AS last_execution_started_at_UTC, lo.finished_at_UTC AS last_execution_finished_at_UTC,
         lo.error_summary AS last_execution_error,
         (SELECT COUNT(*)::int FROM execution_observation o WHERE o.flow_implementation_id = fi.id
             AND o.status = 'success' AND o.started_at_UTC >= now() - interval '7 days') AS success_count_7d,
         (SELECT COUNT(*)::int FROM execution_observation o WHERE o.flow_implementation_id = fi.id
             AND o.status = 'error' AND o.started_at_UTC >= now() - interval '7 days') AS error_count_7d
    FROM flow_implementation fi
    JOIN environment e ON e.id = fi.environment_id
    JOIN execution_target t ON t.id = fi.execution_target_id
    LEFT JOIN app_user u ON u.id = fi.linked_by
    LEFT JOIN LATERAL (
      SELECT o.* FROM execution_observation o WHERE o.flow_implementation_id = fi.id
       ORDER BY o.started_at_UTC DESC NULLS LAST, o.id DESC LIMIT 1) lo ON TRUE`;

function engineUrls(kind: string, base: string): N8nAdapter | null {
  // URL building only; no key needed.
  return kind === "n8n" ? new N8nAdapter(base, "") : null;
}

function presentImpl(r: Row): Row {
  const { base_url, ...rest } = r;
  const urls = engineUrls(String(r.engine_kind), String(base_url));
  return {
    ...rest,
    last_execution_url: r.last_execution_id && urls ? urls.executionUrl(String(r.external_workflow_id), String(r.last_execution_id)) : null,
    observed_in: r.engine_kind,
  };
}

async function loadImpl(id: number): Promise<Row> {
  const r = (await db.query(`${IMPL_SELECT} WHERE fi.id = ?`, [id]))[0];
  if (!r) throw new NotFoundError(`flow_implementation #${id} not found`);
  return presentImpl(r);
}

const linkBody = t.Object({
  environmentId: t.Integer({ minimum: 1 }),
  executionTargetId: t.Integer({ minimum: 1 }),
  externalWorkflowId: t.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" }),
});

const workflowsQuery = t.Object({
  search: t.Optional(t.String({ maxLength: 255 })),
  cursor: t.Optional(t.String({ maxLength: 2048 })),
});

const archivedQuery = t.Object({ includeArchived: t.Optional(t.String()) });

function userId(actor: Actor): number | null {
  return actor.kind === "user" ? actor.userId : null;
}

export const executionRoutes = new Elysia({ name: "execution" })
  .use(authPlugin())
  // ── Targets (platform admin) ──────────────────────────────────────────────
  .get("/admin/execution-targets", async ({ actor, query }) => {
    requireAdmin(actor);
    const all = query.includeArchived === "true";
    const rows = await db.query(
      `${TARGET_SELECT}${all ? "" : " WHERE t.archived_at_UTC IS NULL"} ORDER BY t.archived_at_UTC NULLS FIRST, lower(t.name), t.id`,
    );
    return rows.map(withSecretState);
  }, { query: archivedQuery, detail: { tags, summary: "List execution targets (platform admin)" } })
  .post("/admin/execution-targets", async ({ actor, body, requestId }) => {
    requireAdmin(actor);
    const baseUrl = normalizeBaseUrl(body.baseUrl);
    assertSecretName(body.apiKeySecretName);
    const created = await withAudit({
      actor, entityType: "execution_target", action: "create", table: "execution_target", projectId: null, requestId,
      run: async (conn) => {
        await assertClient(conn, body.clientId);
        const id = await conn.insertReturningId(
          `INSERT INTO execution_target (name, engine_kind, base_url, api_key_secret_name, client_id, deploy_env_code, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [body.name.trim(), body.engineKind ?? "n8n", baseUrl, body.apiKeySecretName, body.clientId ?? null, envCodeOf(body.deployEnvCode),
            body.notes ?? null],
        );
        return { id };
      },
    });
    return loadTarget(db, created.id);
  }, { body: targetBody, detail: { tags, summary: "Create an execution target (platform admin); the API key stays in .env" } })
  .patch("/admin/execution-targets/:id", async ({ actor, params, body, requestId }) => {
    requireAdmin(actor);
    const set: string[] = [];
    const args: unknown[] = [];
    if (body.name !== undefined) { set.push("name = ?"); args.push(body.name.trim()); }
    if (body.engineKind !== undefined) { set.push("engine_kind = ?"); args.push(body.engineKind); }
    if (body.baseUrl !== undefined) { set.push("base_url = ?"); args.push(normalizeBaseUrl(body.baseUrl)); }
    if (body.apiKeySecretName !== undefined) { assertSecretName(body.apiKeySecretName); set.push("api_key_secret_name = ?"); args.push(body.apiKeySecretName); }
    if (body.clientId !== undefined) { set.push("client_id = ?"); args.push(body.clientId); }
    if (body.deployEnvCode !== undefined) { set.push("deploy_env_code = ?"); args.push(envCodeOf(body.deployEnvCode)); }
    if (body.notes !== undefined) { set.push("notes = ?"); args.push(body.notes); }
    await withAudit({
      actor, entityType: "execution_target", entityId: params.id, action: "update", table: "execution_target",
      projectId: null, requestId,
      run: async (conn) => {
        const cur = (await conn.query("SELECT archived_at_UTC, client_id FROM execution_target WHERE id = ?", [params.id]))[0];
        if (!cur) throw new NotFoundError(`execution_target #${params.id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError("execution target is archived");
        // Only a changed client is checked, so a target of a since-archived
        // client can still be renamed without widening it to every client.
        if (body.clientId !== undefined && body.clientId !== cur.client_id) await assertClient(conn, body.clientId);
        if (set.length) {
          await conn.exec(`UPDATE execution_target SET ${set.join(", ")}, updated_at_UTC = now() WHERE id = ?`, [...args, params.id]);
        }
        return { id: params.id };
      },
    });
    return loadTarget(db, params.id);
  }, { params: idParams, body: targetPatch, detail: { tags, summary: "Update an execution target (platform admin)" } })
  .post("/admin/execution-targets/:id/archive", async ({ actor, params, requestId }) => {
    requireAdmin(actor);
    await setTargetArchived(actor, params.id, true, requestId);
    return loadTarget(db, params.id);
  }, { params: idParams, detail: { tags, summary: "Archive an execution target; its links stop syncing" } })
  .post("/admin/execution-targets/:id/restore", async ({ actor, params, requestId }) => {
    requireAdmin(actor);
    await setTargetArchived(actor, params.id, false, requestId);
    return loadTarget(db, params.id);
  }, { params: idParams, detail: { tags, summary: "Restore an archived execution target" } })
  .post("/admin/execution-targets/:id/test", async ({ actor, params }) => {
    requireAdmin(actor);
    const target = await loadTarget(db, params.id);
    let res: { ok: boolean; message: string };
    try {
      res = await adapterFor(target as any).testConnection();
    } catch (e) {
      res = { ok: false, message: e instanceof AdapterError ? e.message : "connection test failed" };
    }
    // Last result is a cache shown in the list; not audited.
    await db.exec(
      "UPDATE execution_target SET last_test_at_UTC = now(), last_test_ok = ?, last_test_message = ? WHERE id = ?",
      [res.ok, res.message.slice(0, 500), params.id],
    );
    return { ...res, target: await loadTarget(db, params.id) };
  }, { params: idParams, detail: { tags, summary: "Test connection: check the URL and API key of an execution target" } })
  // ── Per project ───────────────────────────────────────────────────────────
  .get("/projects/:projectId/execution-targets", async ({ actor, params }) => {
    await requireProjectManage(actor, params.projectId);
    await requireEnabled();
    const rows = await db.query(
      `SELECT t.id, t.name, t.engine_kind, t.base_url, t.client_id FROM execution_target t JOIN project p ON p.id = ?
        WHERE t.archived_at_UTC IS NULL AND (t.client_id IS NULL OR t.client_id = p.client_id)
        ORDER BY lower(t.name), t.id`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, detail: { tags, summary: "Execution targets this project may link to (integration manager)" } })
  .get("/projects/:projectId/execution-targets/:targetId/workflows", async ({ actor, params, query }) => {
    await requireProjectManage(actor, params.projectId);
    await requireEnabled();
    const target = await usableTarget(db, params.targetId, params.projectId);
    try {
      return await adapterFor(target as any).listWorkflows({ search: query.search, cursor: query.cursor });
    } catch (e) { engineError(e); }
  }, {
    params: numericParams("projectId", "targetId"), query: workflowsQuery,
    detail: { tags, summary: "Workflows on an execution target, for picking the one that implements a flow" },
  })
  // ── Flow implementations ──────────────────────────────────────────────────
  .get("/flows/:id/implementations", async ({ actor, params }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    if (!(await executionAdapterEnabled())) return { enabled: false, items: [] };
    const rows = await db.query(
      `${IMPL_SELECT} WHERE fi.flow_id = ? AND fi.archived_at_UTC IS NULL ORDER BY e.ordinal, lower(e.code), fi.id`,
      [params.id],
    );
    return { enabled: true, items: rows.map(presentImpl) };
  }, { params: idParams, detail: { tags, summary: "Workflows linked to a flow, per environment, with the last observed run" } })
  .post("/flows/:id/implementations", async ({ actor, params, body, requestId }) => {
    const projectId = await authorizeRow(actor, "flow", params.id, "write");
    await requireProjectManage(actor, projectId);
    await requireEnabled();
    const target = await usableTarget(db, body.executionTargetId, projectId);
    let wf;
    try { wf = await adapterFor(target as any).getWorkflow(body.externalWorkflowId); } catch (e) { engineError(e); }
    const created = await withAudit({
      actor, entityType: "flow_implementation", action: "create", table: "flow_implementation", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId, { allowLocked: true });
        const f = (await conn.query("SELECT archived_at_UTC FROM flow WHERE id = ?", [params.id]))[0];
        if (f?.archived_at_UTC != null) throw new ConflictError("flow is archived");
        await assertSameProject(conn, "environment", body.environmentId, projectId, { field: "environmentId" });
        const dup = await conn.query(
          "SELECT id FROM flow_implementation WHERE flow_id = ? AND environment_id = ? AND archived_at_UTC IS NULL",
          [params.id, body.environmentId],
        );
        if (dup[0]) throw new ConflictError("this flow already has a linked workflow in that environment; unlink it first", { id: dup[0].id });
        const id = await conn.insertReturningId(
          `INSERT INTO flow_implementation (flow_id, environment_id, execution_target_id, external_workflow_id, external_url,
             workflow_name, workflow_active, workflow_updated_at_UTC, linked_UTC, linked_by, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, now(), ?, now(), now())`,
          [params.id, body.environmentId, body.executionTargetId, wf!.id, wf!.url.slice(0, 1000), wf!.name.slice(0, 255),
            wf!.active, wf!.updatedAtUTC, userId(actor)],
        );
        return { id };
      },
    });
    const sync = await syncImplementation(created.id, actor);
    return { ...(await loadImpl(created.id)), sync };
  }, { params: idParams, body: linkBody, detail: { tags, summary: "Link the workflow that implements a flow in one environment (integration manager)" } })
  .get("/flow-implementations/:id/executions", async ({ actor, params, query }) => {
    const projectId = await authorizeRow(actor, "flow_implementation", params.id, "read");
    await requireProjectRead(actor, projectId);
    await requireEnabled();
    const impl = (await db.query(
      `SELECT fi.external_workflow_id, t.engine_kind, t.base_url FROM flow_implementation fi
         JOIN execution_target t ON t.id = fi.execution_target_id WHERE fi.id = ?`, [params.id],
    ))[0]!;
    const urls = engineUrls(String(impl.engine_kind), String(impl.base_url));
    const rows = await db.query(
      `SELECT id, external_execution_id, status, mode, started_at_UTC, finished_at_UTC, error_summary, observed_at_UTC
         FROM execution_observation WHERE flow_implementation_id = ?
        ORDER BY started_at_UTC DESC NULLS LAST, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows.map((r) => ({
      ...r,
      url: urls ? urls.executionUrl(String(impl.external_workflow_id), String(r.external_execution_id)) : null,
    }));
  }, { params: idParams, query: paginationQuery, detail: { tags, summary: "Observed runs of a linked workflow (cached from the engine)" } })
  .post("/flow-implementations/:id/refresh", async ({ actor, params }) => {
    await authorizeRow(actor, "flow_implementation", params.id, "write");
    await requireEnabled();
    const cur = (await db.query(
      `SELECT fi.archived_at_UTC, f.archived_at_UTC AS flow_archived_UTC, p.archived_at_UTC AS project_archived_UTC
         FROM flow_implementation fi JOIN flow f ON f.id = fi.flow_id JOIN project p ON p.id = f.project_id
        WHERE fi.id = ?`, [params.id],
    ))[0];
    if (cur?.archived_at_UTC != null) throw new ConflictError("this link is archived");
    if (cur?.flow_archived_UTC != null || cur?.project_archived_UTC != null) {
      throw new ConflictError("the flow or its project is archived");
    }
    // At most once per IMP_MANUAL_REFRESH_THROTTLE_MS per link (see drift.ts):
    // a throttled refresh answers the stored state without calling the engine.
    const slot = manualThrottle(lastRefresh, params.id);
    if (!slot) {
      return { ...(await loadImpl(params.id)), sync: { ok: false, throttled: true, message: "refreshed moments ago; try again in a few seconds" } };
    }
    let sync;
    try { sync = await syncImplementation(params.id, actor); } catch (e) { slot(false); throw e; }
    return { ...(await loadImpl(params.id)), sync };
  }, { params: idParams, detail: { tags, summary: "Re-read the workflow state and runs from the engine now (editor; throttled per link)" } })
  .post("/flow-implementations/:id/archive", async ({ actor, params, requestId }) => {
    const projectId = await authorizeRow(actor, "flow_implementation", params.id, "write");
    await requireProjectManage(actor, projectId);
    await requireEnabled();
    await withAudit({
      actor, entityType: "flow_implementation", entityId: params.id, action: "archive", table: "flow_implementation",
      projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId, { allowLocked: true });
        const r = await conn.exec(
          "UPDATE flow_implementation SET archived_at_UTC = now(), updated_at_UTC = now() WHERE id = ? AND archived_at_UTC IS NULL",
          [params.id],
        );
        if (r.count === 0) throw new ConflictError("this link is already archived");
        return { id: params.id };
      },
    });
    return loadImpl(params.id);
  }, { params: idParams, detail: { tags, summary: "Unlink (archive) a workflow from a flow (integration manager)" } });

async function setTargetArchived(actor: Actor, id: number, archive: boolean, requestId: string | null): Promise<void> {
  await withAudit({
    actor, entityType: "execution_target", entityId: id, action: archive ? "archive" : "restore", table: "execution_target",
    projectId: null, requestId,
    run: async (conn) => {
      const cur = (await conn.query("SELECT archived_at_UTC FROM execution_target WHERE id = ?", [id]))[0];
      if (!cur) throw new NotFoundError(`execution_target #${id} not found`);
      if (archive === (cur.archived_at_UTC != null)) {
        throw new ConflictError(archive ? "execution target is already archived" : "execution target is not archived");
      }
      await conn.exec(
        `UPDATE execution_target SET archived_at_UTC = ${archive ? "now()" : "NULL"}, updated_at_UTC = now() WHERE id = ?`,
        [id],
      );
      return { id };
    },
  });
}
