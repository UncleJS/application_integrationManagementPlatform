// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Phase 4: deploy a merged workflow skeleton to the n8n target of one
// environment. Called from the UI (integration manager) and from CI (API
// token with scope deploy:write); the n8n API keys never leave IMP.
//
//   1. Gates: deploy is on; flow and project are active; any environment
//      but DEV needs an approved or locked project (409 deploy_requires_approval).
//   2. The workflow files are read from the Git target's branch at a commit
//      that is on that branch (default: its head). Only merged, reviewed
//      files can deploy; callers never send workflow JSON.
//   3. Checks: n8n workflow shape, no secret-looking values, every base URL
//      placeholder resolved from the environment's documented base URL in
//      the latest design release.
//   4. Target: the flow's active link in that environment, else the target
//      whose deploy_env_code is the environment (409 no_deploy_target).
//   5. The error workflow is created or updated first and set as the main
//      workflow's settings.errorWorkflow; the main workflow is updated
//      (linked) or created and linked; it is activated when asked.
//   6. Every attempt is a workflow_deployment row (audited, create); a
//      successful one is followed by a sync and a drift check (via deploy).
import { db, type Row } from "../db/client.ts";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import type { Actor } from "../repo/context.ts";
import { withAudit } from "../repo/withAudit.ts";
import { assertProjectWritable, projectLockState } from "../repo/scope.ts";
import { AdapterError, adapterFor, type ExecutionAdapter, type WorkflowDefinition } from "../adapters/execution.ts";
import { LOCK_NS, resolveGitTarget, serializedLocked } from "../adapters/release.ts";
import { GitError, readFromBranch } from "../adapters/git.ts";
import { findSecretLikeValues } from "../adapters/workflowExport.ts";
import { syncImplementation } from "../adapters/sync.ts";
import { checkImplementation, latestRelease } from "../drift/run.ts";
import { BASE_URL_TOKEN, resolveBaseUrls } from "../generate/n8nSkeleton.ts";
import { deployEnabled, sourcePaths } from "../generate/run.ts";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const running = new Map<number, Promise<unknown>>();
type Obj = Record<string, any>;

export interface DeployRequest {
  actor: Actor;
  via: "ui" | "ci";
  flowId: number;
  envCode: string;
  commitSha?: string | null;
  activate?: boolean;
  requestId?: string | null;
}

export interface DeployResult {
  id: number;
  status: "ok";
  environment: string;
  commitSha: string;
  workflowId: string;
  errorWorkflowId: string;
  workflowUrl: string;
  activated: boolean;
  activationError: string | null;
  flowImplementationId: number;
  created: boolean;
  sync: { ok: boolean; message: string } | null;
}

/** Parse and check one workflow file; returns the n8n definition or a reason. */
export function parseWorkflowFile(text: string | null, label: string): WorkflowDefinition {
  if (text == null) throw new ValidationError(`${label} is not in the repository at that commit`, { code: "source_missing" });
  let w: Obj;
  try { w = JSON.parse(text); } catch { throw new ValidationError(`${label} is not valid JSON`, { code: "source_invalid" }); }
  if (!w || typeof w !== "object" || Array.isArray(w)) throw new ValidationError(`${label} is not a workflow object`, { code: "source_invalid" });
  if (!Array.isArray(w.nodes) || w.nodes.length === 0 || w.nodes.length > 500) throw new ValidationError(`${label} needs 1 to 500 nodes`, { code: "source_invalid" });
  if (!w.connections || typeof w.connections !== "object" || Array.isArray(w.connections)) {
    throw new ValidationError(`${label} has no connections object`, { code: "source_invalid" });
  }
  const names = new Set<string>();
  for (const n of w.nodes) {
    if (!n || typeof n !== "object" || typeof n.name !== "string" || !n.name || typeof n.type !== "string" || !n.type) {
      throw new ValidationError(`${label}: every node needs a name and a type`, { code: "source_invalid" });
    }
    if (names.has(n.name)) throw new ValidationError(`${label}: node name ${JSON.stringify(n.name)} is used twice`, { code: "source_invalid" });
    names.add(n.name);
    if (n.credentials != null) {
      if (typeof n.credentials !== "object" || Array.isArray(n.credentials)) throw new ValidationError(`${label}: node ${n.name} has invalid credentials`, { code: "source_invalid" });
      for (const c of Object.values(n.credentials as Obj)) {
        const keys = c && typeof c === "object" ? Object.keys(c) : ["?"];
        if (keys.some((k) => k !== "id" && k !== "name")) {
          throw new ValidationError(`${label}: node ${n.name} may refer to credentials by id and name only`, { code: "source_secret" });
        }
      }
    }
  }
  // The whole node (parameters, notes, pinned values, …), not only its
  // parameters; credential references were checked above.
  const secrets = [
    ...w.nodes.flatMap((n: Obj) => {
      const { credentials: _credentials, ...rest } = n;
      return findSecretLikeValues(rest, String(n.name));
    }),
    ...(w.settings && typeof w.settings === "object" ? findSecretLikeValues(w.settings, "settings") : []),
  ];
  if (secrets.length > 0) {
    throw new ValidationError(`${label} holds values that look like secrets (${secrets.slice(0, 5).join(", ")}); use n8n credentials`, { code: "source_secret", paths: secrets });
  }
  const settings = w.settings && typeof w.settings === "object" && !Array.isArray(w.settings) ? { ...w.settings } : {};
  return {
    name: typeof w.name === "string" && w.name.trim() ? w.name.trim().slice(0, 128) : label,
    nodes: w.nodes, connections: w.connections, settings,
  };
}

async function recordAttempt(actor: Actor, f: {
  projectId: number; flowId: number; environmentId: number; targetId?: number | null; implId?: number | null;
  commitSha?: string | null; sourcePath?: string | null; workflowId?: string | null; errorWorkflowId?: string | null;
  activated?: boolean; status: "ok" | "failed" | "refused"; message: string | null; via: "ui" | "ci"; requestId?: string | null;
}): Promise<number> {
  const { id } = await withAudit({
    actor, entityType: "workflow_deployment", action: "create", table: "workflow_deployment", projectId: f.projectId, requestId: f.requestId,
    run: async (conn) => ({
      id: await conn.insertReturningId(
        `INSERT INTO workflow_deployment (project_id, flow_id, environment_id, execution_target_id, flow_implementation_id, commit_sha,
            source_path, workflow_id, error_workflow_id, activated, status, message, deployed_via, deployed_by, deployed_by_label, deployed_at_UTC)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now())`,
        [f.projectId, f.flowId, f.environmentId, f.targetId ?? null, f.implId ?? null, f.commitSha ?? null, f.sourcePath ?? null,
          f.workflowId ?? null, f.errorWorkflowId ?? null, f.activated === true, f.status,
          f.message == null ? null : clip(f.message, 500), f.via,
          actor.kind === "user" ? actor.userId : null, actor.kind === "system" ? clip(actor.label, 255) : null],
      ),
    }),
  });
  return id;
}

const engineMessage = (e: unknown) => (e instanceof AdapterError ? e.publicMessage : "the engine call failed");

export async function deployFlow(req: DeployRequest): Promise<DeployResult> {
  if (!(await deployEnabled())) throw new ConflictError("deploy_disabled");
  const flow = (await db.query("SELECT id, stable_id, project_id, archived_at_UTC FROM flow WHERE id = ?", [req.flowId]))[0];
  if (!flow) throw new NotFoundError(`flow #${req.flowId} not found`);
  const projectId = Number(flow.project_id);
  const project = (await db.query("SELECT id, stable_id, status, lock_level, client_id, archived_at_UTC FROM project WHERE id = ?", [projectId]))[0]!;
  if (flow.archived_at_UTC != null) throw new ConflictError("flow is archived");
  if (project.archived_at_UTC != null) throw new ConflictError("project is archived");
  const envCode = req.envCode.trim().toUpperCase();
  const env = (await db.query(
    "SELECT id, code FROM environment WHERE project_id = ? AND lower(code) = lower(?) AND archived_at_UTC IS NULL", [projectId, envCode],
  ))[0];
  if (!env) throw new ValidationError(`environment ${envCode} is not defined in this project`, { field: "environment" });

  return serializedLocked(running, LOCK_NS.deploy, Number(flow.id), async () => {
    const base = { projectId, flowId: Number(flow.id), environmentId: Number(env.id), via: req.via, requestId: req.requestId };
    const refuse = async (status: number, message: string, details: Obj, extra: Obj = {}): Promise<never> => {
      await recordAttempt(req.actor, { ...base, ...extra, status: "refused", message });
      throw new HttpError(status, message, details);
    };
    if (String(env.code).toUpperCase() !== "DEV" && !projectLockState(project)) {
      await refuse(409, "deploy_requires_approval", { message: `deploying to ${env.code} needs an approved or locked project; DEV is always allowed` });
    }

    // ── Merged source from Git ─────────────────────────────────────────────
    const gitTarget = await resolveGitTarget(db, projectId);
    if (!gitTarget) await refuse(409, "no_git_target", { message: "no Git target is configured for this project's client" });
    const paths = sourcePaths(String(project.stable_id), String(flow.stable_id));
    let read: Awaited<ReturnType<typeof readFromBranch>>;
    try {
      read = await readFromBranch(gitTarget as any, req.commitSha ?? null, [paths.workflow, paths.errorWorkflow]);
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      return refuse(422, "source_unavailable", { message: e.message }, { commitSha: req.commitSha ?? null, sourcePath: paths.workflow });
    }
    const at = { commitSha: read.commitSha, sourcePath: paths.workflow };

    let main: WorkflowDefinition, errWf: WorkflowDefinition;
    try {
      main = parseWorkflowFile(read.files[paths.workflow] ?? null, paths.workflow);
      errWf = parseWorkflowFile(read.files[paths.errorWorkflow] ?? null, paths.errorWorkflow);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      return refuse(422, "source_rejected", { message: e.message, ...(e.details as Obj) }, at);
    }

    // ── Base URLs of this environment ─────────────────────────────────────
    const release = await latestRelease(projectId);
    if (!release?.design) return refuse(409, "no_release", { message: "the project has no design release to take base URLs from" }, at);
    const missing = [...resolveBaseUrls(main as Obj, release.design, String(env.code)), ...resolveBaseUrls(errWf as Obj, release.design, String(env.code))];
    if (missing.length > 0) {
      return refuse(422, "base_url_missing", {
        message: `no documented base URL in ${env.code} for ${[...new Set(missing)].join(", ")} (release ${release.tag})`, endpoints: [...new Set(missing)],
      }, at);
    }
    const leftover = JSON.stringify([main.nodes, errWf.nodes]).match(BASE_URL_TOKEN);
    if (leftover) return refuse(422, "base_url_missing", { message: `unresolved placeholder ${leftover[0]}` }, at);

    // ── Target ────────────────────────────────────────────────────────────
    const link = (await db.query(
      `SELECT fi.id, fi.external_workflow_id, t.* , fi.id AS impl_id, fi.linked_via, t.id AS target_id
         FROM flow_implementation fi JOIN execution_target t ON t.id = fi.execution_target_id
        WHERE fi.flow_id = ? AND fi.environment_id = ? AND fi.archived_at_UTC IS NULL`,
      [flow.id, env.id],
    ))[0];
    let target: Row;
    if (link) {
      if (link.archived_at_UTC != null) return refuse(409, "no_deploy_target", { message: "the linked execution target is archived" }, at);
      if (link.client_id != null && Number(link.client_id) !== Number(project.client_id)) {
        return refuse(409, "no_deploy_target", { message: "the linked execution target is not available to this project" }, at);
      }
      target = link;
    } else {
      const t = (await db.query(
        `SELECT t.*, t.id AS target_id FROM execution_target t
          WHERE t.archived_at_UTC IS NULL AND upper(t.deploy_env_code) = upper(?) AND (t.client_id IS NULL OR t.client_id = ?)
          ORDER BY (t.client_id IS NULL), t.id LIMIT 1`,
        [env.code, project.client_id],
      ))[0];
      if (!t) return refuse(409, "no_deploy_target", { message: `no execution target serves ${env.code} for this project (set "deploy environment" on a target, or link a workflow first)` }, at);
      target = t;
    }
    const targetId = Number(target.target_id);
    // Only a workflow IMP deployed for this flow is ever overwritten: a link
    // to a hand-made workflow (linked on the Implementation tab) is refused
    // before anything in n8n changes. IMP's own are a link a deploy made
    // (even one that failed or stopped after linking), and a workflow a
    // successful deploy of this flow recorded for this environment and target.
    if (link) {
      const owned = link.linked_via === "deploy" || (await db.query(
        `SELECT 1 AS ok FROM workflow_deployment
          WHERE flow_id = ? AND environment_id = ? AND execution_target_id = ? AND workflow_id = ? AND status = 'ok' LIMIT 1`,
        [flow.id, env.id, targetId, String(link.external_workflow_id)],
      ))[0];
      if (!owned) {
        return refuse(409, "linked_workflow_not_deployed", {
          message: `the linked workflow ${String(link.external_workflow_id)} was not deployed by IMP, so it is not overwritten; unlink it on the Implementation tab to deploy a new workflow next to it`,
        }, { ...at, targetId });
      }
    }
    let adapter: ExecutionAdapter;
    try { adapter = adapterFor(target as any); } catch (e) {
      return refuse(409, "no_deploy_target", { message: engineMessage(e) }, { ...at, targetId });
    }

    // ── Upsert in n8n ─────────────────────────────────────────────────────
    // Once n8n has been changed, every outcome is recorded with the ids it
    // created, and the main workflow is linked before it is activated, so a
    // failed attempt never leaves untracked copies and a retry reuses them.
    let errorWorkflowId: string | null = null;
    let workflowId: string | null = link ? String(link.external_workflow_id) : null;
    let implId: number | null = link ? Number(link.impl_id) : null;
    let activated = false;
    let activationError: string | null = null;
    let created = false;
    let errorCreated = false;
    try {
      const prev = (await db.query(
        `SELECT status, flow_implementation_id, workflow_id, error_workflow_id FROM workflow_deployment
          WHERE flow_id = ? AND environment_id = ? AND execution_target_id = ?
            AND (workflow_id IS NOT NULL OR error_workflow_id IS NOT NULL)
          ORDER BY id DESC LIMIT 1`,
        [flow.id, env.id, targetId],
      ))[0];
      const reuse = async (id: string, def: WorkflowDefinition) => {
        try { return await adapter.updateWorkflow(id, def); } catch (e) {
          if (e instanceof AdapterError && e.status === 404) return null;
          throw e;
        }
      };
      if (prev?.error_workflow_id) errorWorkflowId = (await reuse(String(prev.error_workflow_id), errWf))?.id ?? null;
      if (!errorWorkflowId) { errorWorkflowId = (await adapter.createWorkflow(errWf)).id; errorCreated = true; }
      main.settings = { ...(main.settings ?? {}), errorWorkflow: errorWorkflowId };
      let wf;
      if (workflowId) {
        wf = await reuse(workflowId, main);
        if (!wf) {
          throw new HttpError(409, "linked_workflow_missing", {
            message: `the linked workflow ${workflowId} no longer exists in n8n; unlink it on the Implementation tab, then deploy again`,
          });
        }
      } else {
        // A failed earlier attempt may have created the main workflow without linking it
        // (never a workflow that was linked and later unlinked on purpose).
        if (prev?.status === "failed" && prev.flow_implementation_id == null && prev.workflow_id) wf = await reuse(String(prev.workflow_id), main);
        if (!wf) { wf = await adapter.createWorkflow(main); created = true; }
      }
      workflowId = wf.id;

      if (implId == null) {
        const linked = wf;
        const ins = await withAudit<{ id: number }>({
          actor: req.actor, entityType: "flow_implementation", action: "create", table: "flow_implementation", projectId, requestId: req.requestId,
          run: async (conn) => {
            await assertProjectWritable(conn, projectId, { allowLocked: true });
            const dup = await conn.query(
              "SELECT id FROM flow_implementation WHERE flow_id = ? AND environment_id = ? AND archived_at_UTC IS NULL", [flow.id, env.id],
            );
            if (dup[0]) throw new ConflictError("this flow got a linked workflow in that environment meanwhile", { id: dup[0].id });
            return {
              id: await conn.insertReturningId(
                `INSERT INTO flow_implementation (flow_id, environment_id, execution_target_id, external_workflow_id, external_url,
                   workflow_name, workflow_active, workflow_updated_at_UTC, linked_UTC, linked_by, linked_via, created_at_UTC, updated_at_UTC)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, now(), ?, 'deploy', now(), now())`,
                [flow.id, env.id, targetId, linked.id, linked.url.slice(0, 1000), linked.name.slice(0, 255), linked.active,
                  linked.updatedAtUTC, req.actor.kind === "user" ? req.actor.userId : null],
              ),
            };
          },
        }).catch(async (e) => {
          // Another deploy linked a workflow meanwhile: remove what this
          // attempt created, so no untracked copy stays in n8n (best effort).
          if (e instanceof ConflictError) {
            const drop = [...(created ? [linked.id] : []), ...(errorCreated && errorWorkflowId ? [errorWorkflowId] : [])];
            for (const id of drop) {
              try {
                await adapter.deleteWorkflow(id);
                if (id === workflowId) workflowId = null;
                if (id === errorWorkflowId) errorWorkflowId = null;
              } catch (de) {
                log.warn("could not delete orphan workflow after a link conflict", { flowId: flow.id, workflowId: id, message: (de as Error)?.message });
              }
            }
          }
          throw e;
        });
        implId = ins.id;
      }

      // The definition is deployed and linked; n8n refusing to activate it
      // (e.g. a credential still to pick) is reported, not a failed deploy.
      if (req.activate) {
        try { await adapter.setWorkflowActive(wf.id, true); activated = true; } catch (e) {
          if (!(e instanceof AdapterError)) throw e;
          activationError = e.publicMessage;
          log.warn("activate after deploy failed", { flowId: flow.id, env: env.code, workflowId: wf.id, message: e.message });
        }
      }
      const msg = `${created ? "created" : "updated"} workflow ${wf.id} in ${env.code}${activated ? " and activated it" : ""} from ${read.commitSha.slice(0, 12)}`
        + (activationError ? `; activation failed: ${activationError} (finish the workflow in n8n, then activate it)` : "");
      const id = await recordAttempt(req.actor, {
        ...base, ...at, targetId, implId, workflowId: wf.id, errorWorkflowId, activated, status: "ok", message: msg,
      });
      let sync: DeployResult["sync"] = null;
      try {
        const s = await syncImplementation(implId, req.actor);
        sync = { ok: s.ok, message: s.message };
        await checkImplementation(implId, req.actor, "deploy");
      } catch (e) {
        log.warn("sync after deploy failed", { implId, message: (e as Error)?.message });
      }
      return {
        id, status: "ok", environment: String(env.code), commitSha: read.commitSha, workflowId: wf.id, errorWorkflowId: errorWorkflowId!,
        workflowUrl: wf.url, activated, activationError, flowImplementationId: implId, created, sync,
      };
    } catch (e) {
      const detail = e instanceof HttpError ? (e.details as { message?: unknown } | undefined)?.message : null;
      const message = e instanceof HttpError ? (typeof detail === "string" ? detail : e.message) : engineMessage(e);
      log.warn("deploy failed", { flowId: flow.id, env: env.code, workflowId, errorWorkflowId, message: (e as Error)?.message });
      await recordAttempt(req.actor, {
        ...base, ...at, targetId, implId, workflowId, errorWorkflowId, activated, status: "failed",
        message: `${message}${errorWorkflowId && !workflowId ? ` (error workflow ${errorWorkflowId} was created)` : ""}`,
      });
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, "engine_unavailable", { message });
    }
  }, () => new ConflictError("deploy_in_progress", { code: "deploy_in_progress", message: "another deploy of this flow is running; try again shortly" }));
}

const DEPLOY_SELECT = `
  SELECT d.id, d.flow_id, f.stable_id AS flow_stable_id, f.name AS flow_name, d.environment_id, e.code AS environment_code,
         d.execution_target_id, t.name AS target_name, d.flow_implementation_id, d.commit_sha, d.source_path,
         d.workflow_id, d.error_workflow_id, d.activated, d.status, d.message, d.deployed_via,
         COALESCE(u.display_name, d.deployed_by_label) AS deployed_by_name, d.deployed_at_UTC
    FROM workflow_deployment d
    JOIN flow f ON f.id = d.flow_id
    JOIN environment e ON e.id = d.environment_id
    LEFT JOIN execution_target t ON t.id = d.execution_target_id
    LEFT JOIN app_user u ON u.id = d.deployed_by`;

export function listDeployments(where: { flowId?: number; projectId?: number }, limit = 100): Promise<Row[]> {
  const [col, val] = where.flowId != null ? ["d.flow_id", where.flowId] : ["d.project_id", where.projectId];
  return db.query(`${DEPLOY_SELECT} WHERE ${col} = ? ORDER BY d.id DESC LIMIT ${Math.min(Math.max(limit, 1), 500)}`, [val]);
}
