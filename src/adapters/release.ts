// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Design releases (Phase 2: version and snapshot). A release is a numbered
// snapshot of a project's design, committed to the project's Git target and
// tagged <PROJECT>-v<N>. Releases are created on approval, on lock (when the
// target says so) or explicitly by the integration manager.
//
// Life of a release:
//   1. createRelease builds every file once (design YAML/JSON, rendered
//      Markdown, exported workflows, manifest), stores them in
//      design_release_file and inserts design_release (push_status pending).
//      This step is audited (design_release create).
//   2. pushRelease commits and pushes those exact files (src/adapters/git.ts).
//      Pushes to one target run one at a time. The outcome (pushed / failed,
//      commit SHA, message) is technical state, not audited.
//   3. Failed or pending pushes are retried by the integration manager
//      (POST /design-releases/:id/retry) and in the background every
//      IMP_GIT_RETRY_MINUTES (default 10, 0 = off), at most MAX_AUTO_ATTEMPTS.
//
// Repository layout (one repository per client):
//   projects/<PROJECT>/release.json          manifest: version, trigger, files, workflows
//   projects/<PROJECT>/design/design.yaml    same model as GET …/export.yaml
//   projects/<PROJECT>/design/design.json    same model as GET …/export.json
//   projects/<PROJECT>/docs/design.md        rendered documentation
//   projects/<PROJECT>/workflows/<FLOW>.<ENV>.json   with the execution adapter on
//   (projects/<PROJECT>/src/ belongs to generate and is left alone; see RELEASE_OWNED_PATHS)
import { createHash } from "node:crypto";
import { db, POOL_MAX, type Queryable, type Row } from "../db/client.ts";
import { ConflictError, NotFoundError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import type { Actor } from "../repo/context.ts";
import { withAudit } from "../repo/withAudit.ts";
import { loadDesign } from "../api/export/load.ts";
import { buildDocument } from "../api/export/model.ts";
import { renderMarkdown } from "../api/export/markdown.ts";
import { serializeDesign, toJson, toYaml } from "../api/export/serialize.ts";
import { AdapterError, adapterFor } from "./execution.ts";
import { executionAdapterEnabled } from "./sync.ts";
import { GitError, publishToGit } from "./git.ts";

export const RELEASE_FORMAT_VERSION = 1;
/**
 * What a release owns under projects/<PROJECT>/: replaced on every push. The
 * rest of the project directory (src/, written by generate and merged by
 * review) is never touched by a release.
 */
export const RELEASE_OWNED_PATHS = ["release.json", "design", "docs", "workflows"] as const;
export const RELEASE_TRIGGERS = ["approve", "lock", "manual"] as const;
export type ReleaseTrigger = (typeof RELEASE_TRIGGERS)[number];
const MAX_AUTO_ATTEMPTS = 10;
// Workflows exported per release (one engine call each).
const MAX_WORKFLOWS = 200;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** True when a platform admin has switched Git publishing on. */
export async function gitTargetEnabled(q: Pick<Queryable, "query"> = db): Promise<boolean> {
  const rows = await q.query("SELECT git_target_enabled FROM platform_setting WHERE id = 1");
  return rows[0]?.git_target_enabled === true;
}

/**
 * The Git target a project publishes to: the active target of the project's
 * client, else the active default target (client_id NULL), else null.
 */
export async function resolveGitTarget(q: Pick<Queryable, "query">, projectId: number): Promise<Row | null> {
  const rows = await q.query(
    `SELECT t.* FROM git_target t JOIN project p ON p.id = ?
      WHERE t.archived_at_UTC IS NULL AND (t.client_id = p.client_id OR t.client_id IS NULL)
      ORDER BY (t.client_id IS NULL), t.id LIMIT 1`,
    [projectId],
  );
  return rows[0] ?? null;
}

/** Directory of a project in the repository; stable IDs are PROJ-NN, but stay defensive. */
export function projectPrefix(stableId: string): string {
  return `projects/${stableId.replace(/[^A-Za-z0-9._-]+/g, "_") || "project"}`;
}

export function releaseTag(stableId: string, version: number): string {
  return `${stableId.replace(/[^A-Za-z0-9._-]+/g, "_") || "project"}-v${version}`;
}

const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_") || "x";

interface WorkflowEntry {
  flow: string;
  environment: string;
  target: string;
  workflowId: string;
  workflowName: string | null;
  workflowUpdatedAt_UTC: string | null;
  versionId: string | null;
  file: string | null;
  ok: boolean;
  error: string | null;
}

/** Exports the project's linked workflows (execution adapter on). Never throws for one failed workflow. */
async function exportWorkflows(projectId: number, prefix: string): Promise<{ files: { path: string; content: string }[]; entries: WorkflowEntry[] }> {
  const files: { path: string; content: string }[] = [];
  const entries: WorkflowEntry[] = [];
  if (!(await executionAdapterEnabled())) return { files, entries };
  const links = await db.query(
    `SELECT fi.external_workflow_id, f.stable_id AS flow, e.code AS env, t.name AS target_name,
            t.engine_kind, t.base_url, t.api_key_secret_name, t.archived_at_UTC AS target_archived_UTC,
            t.client_id AS target_client_id, p.client_id AS project_client_id
       FROM flow_implementation fi
       JOIN flow f ON f.id = fi.flow_id
       JOIN project p ON p.id = f.project_id
       JOIN environment e ON e.id = fi.environment_id
       JOIN execution_target t ON t.id = fi.execution_target_id
      WHERE f.project_id = ? AND fi.archived_at_UTC IS NULL AND f.archived_at_UTC IS NULL AND e.archived_at_UTC IS NULL
      ORDER BY f.stable_id, e.ordinal, e.code
      LIMIT ${MAX_WORKFLOWS}`,
    [projectId],
  );
  const used = new Set<string>();
  for (const l of links) {
    const entry: WorkflowEntry = {
      flow: String(l.flow), environment: String(l.env), target: String(l.target_name),
      workflowId: String(l.external_workflow_id), workflowName: null, workflowUpdatedAt_UTC: null,
      versionId: null, file: null, ok: false, error: null,
    };
    try {
      if (l.target_archived_UTC != null) throw new AdapterError("the execution target is archived");
      if (l.target_client_id != null && Number(l.target_client_id) !== Number(l.project_client_id)) {
        throw new AdapterError("the execution target is restricted to another client");
      }
      const w = await adapterFor(l as any).exportWorkflow(entry.workflowId);
      // Two links can map to the same file name (e.g. environments "A B" and
      // "A_B"): number the later ones.
      const base = `${prefix}/workflows/${fileSafe(entry.flow)}.${fileSafe(entry.environment)}`;
      let path = `${base}.json`;
      for (let n = 2; used.has(path); n++) path = `${base}-${n}.json`;
      used.add(path);
      files.push({ path, content: `${JSON.stringify(w.definition, null, 2)}\n` });
      Object.assign(entry, { workflowName: w.name, workflowUpdatedAt_UTC: w.updatedAtUTC, versionId: w.versionId, file: path, ok: true });
    } catch (e) {
      entry.error = e instanceof AdapterError ? clip(e.publicMessage, 300) : "export failed";
    }
    entries.push(entry);
  }
  return { files, entries };
}

async function userName(id: number | null): Promise<string | null> {
  if (id == null) return null;
  const r = (await db.query("SELECT display_name, email FROM app_user WHERE id = ?", [id]))[0];
  return r ? String(r.display_name || r.email) : null;
}

/**
 * Creates release N+1 of a project (audited); the caller pushes it
 * (pushRelease or pushInBackground). Throws 409 when Git publishing is off, the project has no Git
 * target or is archived.
 */
export async function createRelease(opts: {
  actor: Actor; projectId: number; trigger: ReleaseTrigger; note?: string | null; requestId?: string | null;
}): Promise<number> {
  const { actor, projectId, trigger } = opts;
  if (!(await gitTargetEnabled())) throw new ConflictError("git_target_disabled");
  const target = await resolveGitTarget(db, projectId);
  if (!target) throw new ConflictError("no Git target is configured for this project's client (ask a platform admin)", { code: "no_git_target" });

  // One release at a time per project, so a release built from newer state
  // never gets a lower version than one built from older state.
  const id = await serialized(creating, projectId, () => buildAndStore(opts, Number(target.id)));
  // Phase 3: the drift baseline moved; re-check the project's links in the
  // background. Loaded lazily: src/drift/run.ts imports this module.
  void import("../drift/run.ts").then((m) => m.checkProjectInBackground(projectId)).catch(() => {});
  return id;
}

const creating = new Map<number, Promise<unknown>>();

/** Runs fn after the previous call with the same key has settled. */
export function serialized<T>(m: Map<number, Promise<unknown>>, key: number, fn: () => Promise<T>): Promise<T> {
  const run = (m.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  const tail = run.then(() => {}, () => {});
  m.set(key, tail);
  void tail.then(() => { if (m.get(key) === tail) m.delete(key); });
  return run;
}

/** Advisory lock namespaces (first key of pg_try_advisory_xact_lock(int, int)). */
export const LOCK_NS = { generate: 0x494d5047, deploy: 0x494d5044 } as const; // "IMPG", "IMPD"

/**
 * Like serialized(), and also across app instances: fn runs while this
 * process holds a transaction-level PostgreSQL advisory lock on (ns, key).
 * When another instance holds it, `busy()` is thrown instead of waiting (a
 * waiting lock would pin a pool connection). The transaction only carries
 * the lock; fn does its own writes on other connections.
 */
export function serializedLocked<T>(
  m: Map<number, Promise<unknown>>, ns: number, key: number, fn: () => Promise<T>, busy: () => Error,
): Promise<T> {
  return serialized(m, key, () => withLockSlot(() => db.transaction(async (tx) => {
    const got = (await tx.query<{ ok: boolean }>("SELECT pg_try_advisory_xact_lock(?::int, ?::int) AS ok", [ns, key]))[0]?.ok;
    if (got !== true) throw busy();
    return fn();
  })));
}

// Each running serializedLocked() call pins one pool connection (the lock's
// transaction) for the whole operation, while fn needs others. Cap how many
// run at once so they can never take the whole pool (max 20, src/db/client.ts):
// further calls wait here, in memory, without holding a connection.
// Clamped well below the pool size: each holder needs a second connection to
// make progress, so a cap near the pool size could hang every request.
const MAX_LOCK_HOLDERS = Math.min(Math.max(1, Number(process.env.IMP_MAX_CONCURRENT_JOBS ?? 4) || 4), POOL_MAX - 8);
let lockHolders = 0;
const lockWaiters: (() => void)[] = [];
async function withLockSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (lockHolders >= MAX_LOCK_HOLDERS) await new Promise<void>((r) => lockWaiters.push(r));
  else lockHolders++;
  try {
    return await fn();
  } finally {
    const next = lockWaiters.shift();
    if (next) next(); // hand the slot over; lockHolders stays the same
    else lockHolders--;
  }
}

async function buildAndStore(
  opts: { actor: Actor; projectId: number; trigger: ReleaseTrigger; note?: string | null; requestId?: string | null },
  targetId: number,
): Promise<number> {
  const { actor, projectId, trigger } = opts;
  const now = new Date();
  const design = await loadDesign(projectId);
  const stableId = String(design.project.stable_id);
  const prefix = projectPrefix(stableId);
  const model = serializeDesign(design, now);
  const contentFiles = [
    { path: `${prefix}/design/design.yaml`, content: toYaml(model) },
    { path: `${prefix}/design/design.json`, content: toJson(model) },
    { path: `${prefix}/docs/design.md`, content: renderMarkdown(buildDocument(design, now)) },
  ];
  const wf = await exportWorkflows(projectId, prefix);
  contentFiles.push(...wf.files);
  const releasedBy = actor.kind === "user" ? actor.userId : null;
  const releasedByName = await userName(releasedBy);

  const { id } = await withAudit({
    actor, entityType: "design_release", action: "create", table: "design_release", projectId, requestId: opts.requestId,
    run: async (conn) => {
      const p = (await conn.query("SELECT archived_at_UTC, status FROM project WHERE id = ? FOR UPDATE", [projectId]))[0];
      if (!p) throw new NotFoundError(`project #${projectId} not found`);
      if (p.archived_at_UTC != null) throw new ConflictError("project is archived");
      const version = Number((await conn.query(
        "SELECT COALESCE(MAX(version), 0)::int + 1 AS v FROM design_release WHERE project_id = ?", [projectId],
      ))[0]!.v);
      const tag = releaseTag(stableId, version);
      const manifest = {
        formatVersion: RELEASE_FORMAT_VERSION,
        project: stableId,
        projectName: String(design.project.name ?? ""),
        projectStatus: String(p.status),
        version,
        tag,
        trigger,
        note: opts.note?.trim() || null,
        released_UTC: now.toISOString(),
        releasedBy: releasedByName,
        files: contentFiles.map((f) => ({ path: f.path, sha256: sha256(f.content) })),
        workflows: wf.entries,
      };
      const files = [...contentFiles, { path: `${prefix}/release.json`, content: `${JSON.stringify(manifest, null, 2)}\n` }]
        .sort((a, b) => a.path.localeCompare(b.path));
      const contentSha = sha256(files.map((f) => `${f.path}\0${sha256(f.content)}`).join("\n"));
      const releaseId = await conn.insertReturningId(
        `INSERT INTO design_release (project_id, version, trigger, note, git_target_id, tag, path_prefix, workflows_json,
            content_sha256, push_status, released_UTC, released_by, created_at_UTC, updated_at_UTC)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, 'pending', ?, ?, now(), now())`,
        [projectId, version, trigger, manifest.note, targetId, tag, prefix, JSON.stringify(wf.entries),
          contentSha, now, releasedBy],
      );
      for (const f of files) {
        await conn.exec(
          "INSERT INTO design_release_file (design_release_id, path, content, sha256) VALUES (?, ?, ?, ?)",
          [releaseId, f.path, f.content, sha256(f.content)],
        );
      }
      return { id: releaseId };
    },
  });
  return id;
}

/**
 * Creates a release after an approval or lock when Git publishing is on and
 * the project's target asks for it. Never throws: the approval or lock has
 * already been committed, so a failure here is only logged.
 */
export async function maybeAutoRelease(actor: Actor, projectId: number, trigger: "approve" | "lock", requestId?: string | null): Promise<number | null> {
  try {
    if (!(await gitTargetEnabled())) return null;
    const target = await resolveGitTarget(db, projectId);
    if (!target) return null;
    if (trigger === "approve" && target.release_on_approve !== true) return null;
    if (trigger === "lock" && target.release_on_lock !== true) return null;
    const id = await createRelease({ actor, projectId, trigger, requestId });
    pushInBackground(id);
    return id;
  } catch (e) {
    log.warn("automatic design release failed", { projectId, trigger, message: (e as Error)?.message });
    return null;
  }
}

// ── Pushing ─────────────────────────────────────────────────────────────────

export interface PushResult { ok: boolean; status: "pushed" | "failed" | "pending"; message: string; commitSha: string | null }

// One push at a time per Git target (they share a branch).
const queues = new Map<number, Promise<unknown>>();
const inFlight = new Set<number>();
/** Releases waiting in or running in a queue (so the retry does not queue them twice). */
const queued = new Set<number>();

/** Pushes one release now (queued behind other pushes to the same target). */
export async function pushRelease(releaseId: number): Promise<PushResult> {
  const r = (await db.query("SELECT git_target_id FROM design_release WHERE id = ?", [releaseId]))[0];
  if (!r) throw new NotFoundError(`design_release #${releaseId} not found`);
  queued.add(releaseId);
  return serialized(queues, Number(r.git_target_id), () => doPush(releaseId))
    .finally(() => queued.delete(releaseId));
}

export function pushInBackground(releaseId: number): void {
  pushRelease(releaseId).catch((e) => log.warn("design release push failed", { releaseId, message: (e as Error)?.message }));
}

async function recordPush(id: number, status: "pushed" | "failed" | "pending", message: string, sha: string | null): Promise<void> {
  await db.exec(
    `UPDATE design_release SET push_status = ?, push_message = ?, push_attempts = push_attempts + 1, last_push_at_UTC = now(),
            commit_sha = COALESCE(?, commit_sha), pushed_at_UTC = CASE WHEN ? = 'pushed' THEN now() ELSE pushed_at_UTC END,
            updated_at_UTC = now()
      WHERE id = ?`,
    [status, clip(message, 500), sha, status, id],
  );
}

async function doPush(releaseId: number): Promise<PushResult> {
  if (inFlight.has(releaseId)) return { ok: false, status: "pending", message: "a push of this release is already running", commitSha: null };
  inFlight.add(releaseId);
  try {
    const rel = (await db.query(
      `SELECT r.*, p.stable_id, p.name AS project_name, u.display_name AS released_by_name,
              t.remote_url, t.branch, t.username, t.token_secret_name, t.author_name, t.author_email,
              t.archived_at_UTC AS target_archived_UTC
         FROM design_release r
         JOIN project p ON p.id = r.project_id
         JOIN git_target t ON t.id = r.git_target_id
         LEFT JOIN app_user u ON u.id = r.released_by
        WHERE r.id = ?`, [releaseId],
    ))[0];
    if (!rel) throw new NotFoundError(`design_release #${releaseId} not found`);
    if (rel.push_status === "pushed") return { ok: true, status: "pushed", message: "already pushed", commitSha: rel.commit_sha };
    if (!(await gitTargetEnabled())) {
      return { ok: false, status: "pending", message: "Git publishing is switched off; the release stays pending", commitSha: null };
    }
    if (rel.target_archived_UTC != null) {
      await recordPush(releaseId, "failed", "the Git target is archived", null);
      return { ok: false, status: "failed", message: "the Git target is archived", commitSha: null };
    }
    const files = await db.query<{ path: string; content: string }>(
      "SELECT path, content FROM design_release_file WHERE design_release_id = ? ORDER BY path", [releaseId],
    );
    const released = rel.released_UTC instanceof Date ? rel.released_UTC : new Date(String(rel.released_UTC));
    const when = `${released.toISOString().slice(0, 19).replace("T", " ")} UTC`;
    const marker = `IMP-Release: ${rel.tag} ${rel.content_sha256}`;
    const lines = [
      `${rel.stable_id} v${rel.version}: design release (${rel.trigger})`,
      "",
      `Project: ${rel.project_name}`,
      `Released: ${when}${rel.released_by_name ? ` by ${rel.released_by_name}` : ""}`,
    ];
    if (rel.note) lines.push(`Note: ${rel.note}`);
    // A newer release of the project is already on the branch: tag this one
    // without moving the branch, so the branch keeps the newest design.
    const newer = Number((await db.query(
      `SELECT COALESCE(MAX(version), 0)::int AS v FROM design_release
        WHERE project_id = ? AND git_target_id = ? AND version > ? AND push_status = 'pushed'`,
      [rel.project_id, rel.git_target_id, rel.version],
    ))[0]?.v ?? 0);
    if (newer) lines.push(`Tagged only: v${newer} is already on ${rel.branch}`);
    const message = lines.join("\n");
    try {
      const res = await publishToGit(rel as any, {
        prefix: String(rel.path_prefix), replace: RELEASE_OWNED_PATHS.map((p) => `${rel.path_prefix}/${p}`), files, message, tag: String(rel.tag), tagMessage: `${message}\n\n${marker}`, marker,
        updateBranch: !newer,
      });
      const msg = res.alreadyPushed ? `tag ${rel.tag} was already on the remote`
        : newer ? `tagged ${rel.tag} (not on ${rel.branch}: v${newer} is newer)` : `pushed ${rel.tag} to ${rel.branch}`;
      await recordPush(releaseId, "pushed", msg, res.commitSha);
      return { ok: true, status: "pushed", message: msg, commitSha: res.commitSha };
    } catch (e) {
      const msg = e instanceof GitError ? e.message : "push failed";
      if (!(e instanceof GitError)) log.warn("design release push error", { releaseId, message: (e as Error)?.message });
      await recordPush(releaseId, "failed", msg, null);
      return { ok: false, status: "failed", message: msg, commitSha: null };
    }
  } finally {
    inFlight.delete(releaseId);
  }
}

/** Pushes releases that are pending or failed (background retry). */
export async function retryUnpushed(): Promise<void> {
  if (!(await gitTargetEnabled())) return;
  const rows = await db.query(
    `SELECT r.id FROM design_release r JOIN git_target t ON t.id = r.git_target_id
      WHERE r.push_status <> 'pushed' AND r.push_attempts < ? AND t.archived_at_UTC IS NULL
      ORDER BY r.project_id, r.version LIMIT 50`,
    [MAX_AUTO_ATTEMPTS],
  );
  for (const r of rows) {
    if (queued.has(Number(r.id))) continue;
    await pushRelease(Number(r.id)).catch(() => {});
  }
}

export function startReleaseRetry(): void {
  const minutes = Number(process.env.IMP_GIT_RETRY_MINUTES ?? 10);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    log.info("design releases: background retry disabled");
    return;
  }
  const tick = () => {
    retryUnpushed().catch((e) => log.warn("design release retry failed", { message: (e as Error)?.message }));
  };
  // Releases left pending by a restart are pushed shortly after start-up.
  setTimeout(tick, 5_000).unref?.();
  setInterval(tick, Math.max(1, minutes) * 60 * 1000).unref?.();
}
