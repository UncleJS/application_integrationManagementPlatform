// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Deploy (Phase 4 of docs/integration-adapters-design.md): push a merged
// workflow skeleton to the n8n target of an environment (src/deploy/run.ts).
//
//   POST  /flows/:id/deploy                  integration manager
//                                            { environment, commitSha?, activate? }
//   GET   /flows/:id/deployments             project viewer
//   GET   /projects/:projectId/deployments   project viewer
//
// CI deploys through /api/v1/ci/... with a deploy:write token (ci.ts).
// While generate/deploy is off, GET answers { enabled:false, items:[] } and
// POST 409 deploy_disabled.
import { Elysia, t } from "elysia";
import { deployFlow, listDeployments } from "../../deploy/run.ts";
import { deployEnabled } from "../../generate/run.ts";
import { authPlugin, authorizeRow, requireProjectManage, requireProjectRead } from "../auth.ts";
import { idParams, projectIdParams } from "../pagination.ts";

const tags = ["deploy"];

export const deployBody = t.Object({
  environment: t.String({ minLength: 1, maxLength: 16, pattern: "^[A-Za-z][A-Za-z0-9_]{0,15}$" }),
  commitSha: t.Optional(t.Union([t.String({ pattern: "^[0-9a-f]{40}([0-9a-f]{24})?$" }), t.Null()])),
  activate: t.Optional(t.Boolean()),
});

export const deployRoutes = new Elysia({ name: "deploy" })
  .use(authPlugin())
  .post("/flows/:id/deploy", async ({ actor, params, body, requestId }) => {
    const projectId = await authorizeRow(actor, "flow", params.id, "read");
    await requireProjectManage(actor, projectId);
    return deployFlow({
      actor, via: "ui", flowId: params.id, envCode: body.environment, commitSha: body.commitSha ?? null,
      activate: body.activate === true, requestId,
    });
  }, { params: idParams, body: deployBody, detail: { tags, summary: "Deploy the merged workflow of a flow to an environment's n8n (integration manager)" } })
  .get("/flows/:id/deployments", async ({ actor, params }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    if (!(await deployEnabled())) return { enabled: false, items: [] };
    return { enabled: true, items: await listDeployments({ flowId: params.id }) };
  }, { params: idParams, detail: { tags, summary: "Deploys of a flow (viewer)" } })
  .get("/projects/:projectId/deployments", async ({ actor, params }) => {
    await requireProjectRead(actor, params.projectId);
    if (!(await deployEnabled())) return { enabled: false, items: [] };
    return { enabled: true, items: await listDeployments({ projectId: params.projectId }, 200) };
  }, { params: projectIdParams, detail: { tags, summary: "Deploys of every flow of the project (viewer)" } });
