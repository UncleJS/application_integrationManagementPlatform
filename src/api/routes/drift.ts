// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Drift check (Phase 3 of docs/integration-adapters-design.md): does the
// linked workflow still do what the project's latest design release says?
// Needs both optional adapters on (execution adapter and Git publishing).
//
//   GET   /flows/:id/drift                   project viewer: stored result per environment link
//   POST  /flows/:id/drift/check             editor: check this flow's links now
//   GET   /projects/:projectId/drift         project viewer: project report
//   POST  /projects/:projectId/drift/check   editor: check all linked flows now
//
// While drift is off, GET answers { enabled: false, … } and POST 409
// drift_check_disabled. CI uses /api/v1/ci/... with an API token (ci.ts).
//
// Manual checks (and the link refresh in execution.ts) run at most once per
// IMP_MANUAL_REFRESH_THROTTLE_MS (default 30 s, 0 = off) per flow or project,
// like the CI check; a throttled call answers the stored result with
// throttled: true instead of calling the engine again.
import { Elysia } from "elysia";
import { db } from "../../db/client.ts";
import { ConflictError } from "../../shared/errors.ts";
import { checkFlow, checkProject, driftEnabled, driftSummary, projectCheckSettled } from "../../drift/run.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { idParams, projectIdParams } from "../pagination.ts";

const tags = ["drift"];

const RAW_THROTTLE = Number(process.env.IMP_MANUAL_REFRESH_THROTTLE_MS ?? 30_000);
const THROTTLE_MS = Number.isFinite(RAW_THROTTLE) && RAW_THROTTLE >= 0 ? RAW_THROTTLE : 30_000;

/**
 * Per-key throttle for manual engine calls. Returns a release function when
 * the call may run (call it with false to forget the slot after a failure),
 * or null when the key ran within the window.
 */
export function manualThrottle<K>(m: Map<K, number>, key: K): ((ok: boolean) => void) | null {
  if (THROTTLE_MS === 0) return () => {};
  const now = Date.now();
  const last = m.get(key) ?? 0;
  if (now - last < THROTTLE_MS) return null;
  m.set(key, now);
  // Bounded: drop entries older than the window once the map grows.
  if (m.size > 1000) for (const [k, t] of m) if (now - t >= THROTTLE_MS) m.delete(k);
  return (ok) => { if (!ok && m.get(key) === now) m.delete(key); };
}

const lastFlowCheck = new Map<number, number>();
const lastProjectCheck = new Map<number, number>();

async function assertActiveProject(projectId: number): Promise<void> {
  const p = (await db.query("SELECT archived_at_UTC FROM project WHERE id = ?", [projectId]))[0];
  if (p?.archived_at_UTC != null) throw new ConflictError("project is archived");
}

export const driftRoutes = new Elysia({ name: "drift" })
  .use(authPlugin())
  .get("/flows/:id/drift", async ({ actor, params }) => {
    const projectId = await authorizeRow(actor, "flow", params.id, "read");
    if (!(await driftEnabled())) return { enabled: false, release: null, status: null, counts: null, items: [] };
    return { enabled: true, ...(await driftSummary(projectId, params.id)) };
  }, { params: idParams, detail: { tags, summary: "Stored drift check of a flow's linked workflows (viewer)" } })
  .post("/flows/:id/drift/check", async ({ actor, params }) => {
    const projectId = await authorizeRow(actor, "flow", params.id, "write");
    if (!(await driftEnabled())) throw new ConflictError("drift_check_disabled");
    await assertActiveProject(projectId);
    const f = (await db.query("SELECT archived_at_UTC FROM flow WHERE id = ?", [params.id]))[0];
    if (f?.archived_at_UTC != null) throw new ConflictError("flow is archived");
    const slot = manualThrottle(lastFlowCheck, params.id);
    if (!slot) return { enabled: true, checked: 0, throttled: true, ...(await driftSummary(projectId, params.id)) };
    let checked: number;
    try { checked = await checkFlow(params.id, actor, "manual"); } catch (e) { slot(false); throw e; }
    return { enabled: true, checked, throttled: false, ...(await driftSummary(projectId, params.id)) };
  }, { params: idParams, detail: { tags, summary: "Check a flow's linked workflows against the latest design release now (editor)" } })
  .get("/projects/:projectId/drift", async ({ actor, params }) => {
    await requireProjectRead(actor, params.projectId);
    if (!(await driftEnabled())) return { enabled: false, release: null, status: null, counts: null, items: [] };
    return { enabled: true, ...(await driftSummary(params.projectId)) };
  }, { params: projectIdParams, detail: { tags, summary: "Project drift report: every linked flow and environment (viewer)" } })
  .post("/projects/:projectId/drift/check", async ({ actor, params }) => {
    await requireProjectWrite(actor, params.projectId);
    if (!(await driftEnabled())) throw new ConflictError("drift_check_disabled");
    await assertActiveProject(params.projectId);
    const slot = manualThrottle(lastProjectCheck, params.projectId);
    if (!slot) {
      // Wait for a check that is still running, so the answer is never older than it.
      await projectCheckSettled(params.projectId);
      return { enabled: true, checked: 0, throttled: true, ...(await driftSummary(params.projectId)) };
    }
    let checked: number;
    try { checked = await checkProject(params.projectId, actor, "manual"); } catch (e) { slot(false); throw e; }
    return { enabled: true, checked, throttled: false, ...(await driftSummary(params.projectId)) };
  }, { params: projectIdParams, detail: { tags, summary: "Check every linked flow of the project now (editor)" } });
