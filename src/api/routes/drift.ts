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
import { Elysia } from "elysia";
import { db } from "../../db/client.ts";
import { ConflictError } from "../../shared/errors.ts";
import { checkFlow, checkProject, driftEnabled, driftSummary } from "../../drift/run.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { idParams, projectIdParams } from "../pagination.ts";

const tags = ["drift"];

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
    const checked = await checkFlow(params.id, actor, "manual");
    return { enabled: true, checked, ...(await driftSummary(projectId, params.id)) };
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
    const checked = await checkProject(params.projectId, actor, "manual");
    return { enabled: true, checked, ...(await driftSummary(params.projectId)) };
  }, { params: projectIdParams, detail: { tags, summary: "Check every linked flow of the project now (editor)" } });
