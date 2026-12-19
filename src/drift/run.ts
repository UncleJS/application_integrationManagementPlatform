// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Drift check runner (Phase 3). Compares each active flow implementation link
// with the project's LATEST design release and stores the result in
// flow_drift (one row per link, overwritten on every check).
//
// When it runs:
//   - after every successful execution sync of a link (background and Refresh),
//   - in the background after a design release is created (the baseline moved),
//   - on "Check now" (flow or project) and from CI (/api/v1/ci/...).
// Only while both optional adapters are on (execution adapter and Git
// publishing); otherwise nothing is checked and the routes say so.
//
// flow_drift is a cache of engine-derived state like execution_observation,
// so it is not audited. Messages stored here are shown to project viewers and
// use AdapterError.publicMessage (no configuration details).
import { db, type Row } from "../db/client.ts";
import { log } from "../shared/log.ts";
import { registerTestReset } from "../shared/testHooks.ts";
import type { Actor } from "../repo/context.ts";
import { AdapterError, adapterFor } from "../adapters/execution.ts";
import { executionAdapterEnabled } from "../adapters/sync.ts";
import { gitTargetEnabled } from "../adapters/release.ts";
import { compareFlow, type DriftFinding, type DriftReport, type DriftStatus, type ReleasePin } from "./compare.ts";

export const DRIFT_VIA = ["sync", "manual", "ci", "release", "deploy"] as const;
export type DriftVia = (typeof DRIFT_VIA)[number];
const MAX_LINKS = 200;
const DRIFT_ACTOR: Actor = { kind: "system", label: "drift-check" };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Both optional adapters must be on: the check needs a linked workflow and a release. */
export async function driftEnabled(): Promise<boolean> {
  const [a, b] = await Promise.all([executionAdapterEnabled(), gitTargetEnabled()]);
  return a && b;
}

// ── Baseline: the project's newest design release ───────────────────────────

export interface ReleaseBaseline {
  id: number;
  version: number;
  tag: string;
  releasedUTC: string;
  design: Record<string, any> | null;
  manifest: Record<string, any> | null;
}

// Release content never changes, so parsed files are cached. The key is the
// release id AND its content hash: an id seen again with other content (a
// restored or reset database restarting its identity) never returns stale data.
const releaseCache = new Map<string, { design: Record<string, any> | null; manifest: Record<string, any> | null }>();
const RELEASE_CACHE_MAX = 20;
registerTestReset(() => releaseCache.clear());

function parseJson(text: unknown): Record<string, any> | null {
  if (typeof text !== "string") return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

export async function latestReleaseRow(projectId: number): Promise<Row | null> {
  const rows = await db.query(
    `SELECT id, version, tag, path_prefix, content_sha256, released_UTC FROM design_release
      WHERE project_id = ? ORDER BY version DESC LIMIT 1`,
    [projectId],
  );
  return rows[0] ?? null;
}

export async function latestRelease(projectId: number): Promise<ReleaseBaseline | null> {
  const r = await latestReleaseRow(projectId);
  if (!r) return null;
  const id = Number(r.id);
  const cacheKey = `${id}:${String(r.content_sha256)}`;
  let parsed = releaseCache.get(cacheKey);
  if (!parsed) {
    const prefix = String(r.path_prefix);
    const files = await db.query<{ path: string; content: string }>(
      "SELECT path, content FROM design_release_file WHERE design_release_id = ? AND path IN (?)",
      [id, [`${prefix}/design/design.json`, `${prefix}/release.json`]],
    );
    const byPath = new Map(files.map((f) => [f.path, f.content] as const));
    parsed = { design: parseJson(byPath.get(`${prefix}/design/design.json`)), manifest: parseJson(byPath.get(`${prefix}/release.json`)) };
    if (releaseCache.size >= RELEASE_CACHE_MAX) releaseCache.delete(releaseCache.keys().next().value!);
    releaseCache.set(cacheKey, parsed);
  }
  return {
    id, version: Number(r.version), tag: String(r.tag),
    releasedUTC: r.released_UTC instanceof Date ? r.released_UTC.toISOString() : String(r.released_UTC),
    ...parsed,
  };
}

// ── Checking ────────────────────────────────────────────────────────────────

interface Outcome {
  status: DriftStatus;
  findings: DriftFinding[];
  counts: DriftReport["counts"];
  message: string | null;
  workflowVersionId: string | null;
}

const failed = (message: string): Outcome => ({
  status: "error", findings: [], counts: { error: 0, warning: 0, info: 0 }, message: clip(message, 500), workflowVersionId: null,
});

async function store(implId: number, release: ReleaseBaseline | null, o: Outcome, actor: Actor, via: DriftVia): Promise<void> {
  await db.exec(
    `INSERT INTO flow_drift (flow_implementation_id, design_release_id, release_version, workflow_version_id, status,
         error_count, warning_count, info_count, findings_json, message, checked_at_UTC, checked_by, checked_via)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, now(), ?, ?)
     ON CONFLICT (flow_implementation_id) DO UPDATE SET
       design_release_id = EXCLUDED.design_release_id, release_version = EXCLUDED.release_version,
       workflow_version_id = EXCLUDED.workflow_version_id, status = EXCLUDED.status,
       error_count = EXCLUDED.error_count, warning_count = EXCLUDED.warning_count, info_count = EXCLUDED.info_count,
       findings_json = EXCLUDED.findings_json, message = EXCLUDED.message, checked_at_UTC = now(),
       checked_by = EXCLUDED.checked_by, checked_via = EXCLUDED.checked_via
     -- A slow check against an older release never overwrites a newer result.
     WHERE flow_drift.release_version IS NULL OR EXCLUDED.release_version IS NULL
        OR EXCLUDED.release_version >= flow_drift.release_version`,
    [implId, release?.id ?? null, release?.version ?? null, o.workflowVersionId, o.status,
      o.counts.error, o.counts.warning, o.counts.info, JSON.stringify(o.findings), o.message,
      actor.kind === "user" ? actor.userId : null, via],
  );
}

/**
 * Check one link and store the result. Returns false when the link is not
 * checkable (archived link, flow or project, or drift check switched off);
 * engine and release problems are stored as status "error" and return true.
 */
export async function checkImplementation(implId: number, actor: Actor, via: DriftVia, opts: { skipEnabledCheck?: boolean } = {}): Promise<boolean> {
  if (!opts.skipEnabledCheck && !(await driftEnabled())) return false;
  const rows = await db.query(
    `SELECT fi.id, fi.external_workflow_id, fi.archived_at_UTC, f.stable_id AS flow_stable_id, f.project_id,
            f.archived_at_UTC AS flow_archived_UTC, p.archived_at_UTC AS project_archived_UTC, p.client_id AS project_client_id,
            e.code AS env_code, t.client_id AS target_client_id, t.engine_kind, t.base_url, t.api_key_secret_name,
            t.archived_at_UTC AS target_archived_UTC
       FROM flow_implementation fi
       JOIN flow f ON f.id = fi.flow_id
       JOIN project p ON p.id = f.project_id
       JOIN environment e ON e.id = fi.environment_id
       JOIN execution_target t ON t.id = fi.execution_target_id
      WHERE fi.id = ?`,
    [implId],
  );
  const impl = rows[0];
  if (!impl || impl.archived_at_UTC != null || impl.flow_archived_UTC != null || impl.project_archived_UTC != null) return false;

  const release = await latestRelease(Number(impl.project_id));
  if (!release) {
    await store(implId, null, {
      status: "no_release", findings: [], counts: { error: 0, warning: 0, info: 0 },
      message: "The project has no design release yet; release the design to compare it with the workflow.", workflowVersionId: null,
    }, actor, via);
    return true;
  }
  if (!release.design) {
    await store(implId, release, failed(`Design release ${release.tag} has no readable design.json.`), actor, via);
    return true;
  }
  if (impl.target_archived_UTC != null) {
    await store(implId, release, failed("the execution target is archived"), actor, via);
    return true;
  }
  if (impl.target_client_id != null && Number(impl.target_client_id) !== Number(impl.project_client_id)) {
    await store(implId, release, failed("the execution target is no longer available to this project"), actor, via);
    return true;
  }

  const flowRef = String(impl.flow_stable_id);
  const envCode = String(impl.env_code);
  let facts;
  try {
    facts = await adapterFor(impl as any).describeForDrift(String(impl.external_workflow_id));
  } catch (e) {
    const message = e instanceof AdapterError ? e.publicMessage : "the workflow could not be read";
    if (!(e instanceof AdapterError)) log.warn("drift check failed", { implId, message: (e as Error)?.message });
    await store(implId, release, failed(message), actor, via);
    return true;
  }
  const wfs: Record<string, any>[] = Array.isArray(release.manifest?.workflows) ? release.manifest!.workflows : [];
  const entry = wfs.find((w) => w?.flow === flowRef && w?.environment === envCode);
  const pin: ReleasePin | null = entry ? { versionId: entry.versionId ?? null, workflowId: entry.workflowId ?? null } : null;
  // A pin for another workflow (link changed after the release) says nothing about this one.
  const usablePin = pin && (pin.workflowId == null || pin.workflowId === String(impl.external_workflow_id)) ? pin : null;
  const report = compareFlow(release.design, flowRef, envCode, facts, usablePin);
  await store(implId, release, { ...report, message: null, workflowVersionId: facts.versionId }, actor, via);
  return true;
}

/** Check every active link of one flow. */
export async function checkFlow(flowId: number, actor: Actor, via: DriftVia): Promise<number> {
  if (!(await driftEnabled())) return 0;
  const links = await db.query<{ id: number }>(
    `SELECT fi.id FROM flow_implementation fi JOIN environment e ON e.id = fi.environment_id
      WHERE fi.flow_id = ? AND fi.archived_at_UTC IS NULL AND e.archived_at_UTC IS NULL ORDER BY e.ordinal, e.code`,
    [flowId],
  );
  let n = 0;
  for (const l of links) if (await checkImplementation(Number(l.id), actor, via, { skipEnabledCheck: true })) n++;
  return n;
}

// Project checks run one at a time per project: a later call waits for the
// running one and then checks again, so it always sees the newest state.
const projectRuns = new Map<number, Promise<unknown>>();

/** Check every active link of a project (at most MAX_LINKS). Returns the number checked. */
export function checkProject(projectId: number, actor: Actor, via: DriftVia): Promise<number> {
  const run = (projectRuns.get(projectId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!(await driftEnabled())) return 0;
    const links = await db.query<{ id: number }>(
      `SELECT fi.id FROM flow_implementation fi
         JOIN flow f ON f.id = fi.flow_id AND f.archived_at_UTC IS NULL
         JOIN environment e ON e.id = fi.environment_id AND e.archived_at_UTC IS NULL
        WHERE f.project_id = ? AND fi.archived_at_UTC IS NULL
        ORDER BY f.stable_id, e.ordinal, e.code LIMIT ${MAX_LINKS}`,
      [projectId],
    );
    let n = 0;
    for (const l of links) if (await checkImplementation(Number(l.id), actor, via, { skipEnabledCheck: true })) n++;
    return n;
  });
  const tail = run.then(() => {}, () => {});
  projectRuns.set(projectId, tail);
  void tail.then(() => { if (projectRuns.get(projectId) === tail) projectRuns.delete(projectId); });
  return run;
}

/** Resolves when the project check running now (if any) has finished. Never throws. */
export async function projectCheckSettled(projectId: number): Promise<void> {
  await (projectRuns.get(projectId) ?? Promise.resolve()).catch(() => {});
}

/** Fire-and-forget project check (after a release). Never throws. */
export function checkProjectInBackground(projectId: number): void {
  checkProject(projectId, DRIFT_ACTOR, "release").catch((e) =>
    log.warn("background drift check failed", { projectId, message: (e as Error)?.message }));
}

/** Drift check after a successful sync of one link. Never throws. */
export async function checkAfterSync(implId: number, actor: Actor): Promise<void> {
  try {
    await checkImplementation(implId, actor, "sync");
  } catch (e) {
    log.warn("drift check after sync failed", { implId, message: (e as Error)?.message });
  }
}

// ── Reading stored results ──────────────────────────────────────────────────

export interface DriftItem {
  implementation_id: number;
  flow_id: number;
  flow_stable_id: string;
  flow_name: string;
  environment: string;
  workflow_id: string;
  workflow_name: string | null;
  workflow_url: string | null;
  status: DriftStatus | "unchecked";
  error_count: number;
  warning_count: number;
  info_count: number;
  findings: DriftFinding[];
  message: string | null;
  release_version: number | null;
  /** Checked against an older release than the newest one. */
  stale: boolean;
  checked_at_UTC: string | null;
  checked_via: DriftVia | null;
  checked_by_name: string | null;
}

export type OverallStatus = DriftStatus | "unchecked";

export interface DriftSummary {
  release: { id: number; version: number; tag: string; released_UTC: string } | null;
  status: OverallStatus;
  counts: { error: number; warning: number; info: number };
  items: DriftItem[];
  /** More than MAX_LINKS active links: the rest are not checked or listed. */
  truncated: boolean;
}

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/** Stored results for a project's (or one flow's) active links, against the latest release. */
export async function driftSummary(projectId: number, flowId?: number): Promise<DriftSummary> {
  const rel = await latestReleaseRow(projectId);
  const latestVersion = rel ? Number(rel.version) : null;
  const rows = await db.query(
    `SELECT fi.id AS implementation_id, f.id AS flow_id, f.stable_id AS flow_stable_id, f.name AS flow_name,
            e.code AS environment, fi.external_workflow_id AS workflow_id, fi.workflow_name, fi.external_url AS workflow_url,
            d.status, d.error_count, d.warning_count, d.info_count, d.findings_json, d.message, d.release_version,
            d.checked_at_UTC, d.checked_via, COALESCE(u.display_name, u.email) AS checked_by_name
       FROM flow_implementation fi
       JOIN flow f ON f.id = fi.flow_id AND f.archived_at_UTC IS NULL
       JOIN environment e ON e.id = fi.environment_id AND e.archived_at_UTC IS NULL
       LEFT JOIN flow_drift d ON d.flow_implementation_id = fi.id
       LEFT JOIN app_user u ON u.id = d.checked_by
      WHERE f.project_id = ? AND fi.archived_at_UTC IS NULL ${flowId != null ? "AND f.id = ?" : ""}
      ORDER BY f.stable_id, e.ordinal, e.code LIMIT ${MAX_LINKS + 1}`,
    flowId != null ? [projectId, flowId] : [projectId],
  );
  const truncated = rows.length > MAX_LINKS;
  const items: DriftItem[] = rows.slice(0, MAX_LINKS).map((r) => {
    const rv = r.release_version == null ? null : Number(r.release_version);
    return {
      implementation_id: Number(r.implementation_id), flow_id: Number(r.flow_id),
      flow_stable_id: String(r.flow_stable_id), flow_name: String(r.flow_name ?? ""), environment: String(r.environment),
      workflow_id: String(r.workflow_id), workflow_name: r.workflow_name ?? null, workflow_url: r.workflow_url ?? null,
      status: (r.status ?? "unchecked") as DriftItem["status"],
      error_count: Number(r.error_count ?? 0), warning_count: Number(r.warning_count ?? 0), info_count: Number(r.info_count ?? 0),
      findings: Array.isArray(r.findings_json) ? r.findings_json : [],
      message: r.message ?? null, release_version: rv,
      stale: r.status != null && r.status !== "no_release" && latestVersion != null && rv !== latestVersion,
      checked_at_UTC: iso(r.checked_at_UTC), checked_via: r.checked_via ?? null, checked_by_name: r.checked_by_name ?? null,
    };
  });
  const counts = { error: 0, warning: 0, info: 0 };
  for (const i of items) { counts.error += i.error_count; counts.warning += i.warning_count; counts.info += i.info_count; }
  return {
    release: rel ? { id: Number(rel.id), version: Number(rel.version), tag: String(rel.tag), released_UTC: iso(rel.released_UTC)! } : null,
    status: truncated && overall(rel != null, items) === "in_sync" ? "unchecked" : overall(rel != null, items),
    counts,
    items,
    truncated,
  };
}

function overall(hasRelease: boolean, items: DriftItem[]): OverallStatus {
  if (!hasRelease) return "no_release";
  if (items.some((i) => i.status === "drift")) return "drift";
  if (items.some((i) => i.status === "error")) return "error";
  if (items.some((i) => i.status === "unchecked" || i.status === "no_release" || i.stale)) return "unchecked";
  return "in_sync";
}

/**
 * CI verdict. failOn "drift" (default): anything but in_sync fails.
 * failOn "error": only error findings, unreadable workflows and unchecked links fail.
 */
export function ciVerdict(s: DriftSummary, failOn: "drift" | "error"): boolean {
  if (failOn === "drift") return s.status === "in_sync";
  // Decide from the items: the rolled-up status says "drift" first and would
  // hide an unreadable or unchecked link next to a link with only warnings.
  return s.release != null && !s.truncated && s.items.every((i) =>
    i.status !== "error" && i.status !== "unchecked" && i.status !== "no_release" && !i.stale && i.error_count === 0);
}
