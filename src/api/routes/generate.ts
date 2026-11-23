// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Generate (Phase 4 of docs/integration-adapters-design.md): an n8n workflow
// skeleton for an approved flow, delivered as a review branch and a pull
// request on the client's Git target (src/generate/run.ts).
//
//   POST  /flows/:id/generate                 integration manager
//   GET   /flows/:id/generations              project viewer ({ enabled:false, items:[] } when off)
//   POST  /workflow-generations/:id/retry     integration manager: push / open the PR again
//
// Needs both optional adapters on (like drift); otherwise POST answers
// 409 deploy_disabled.
import { Elysia } from "elysia";
import { db } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { deployEnabled, generateForFlow, listGenerations, retryGeneration } from "../../generate/run.ts";
import { authPlugin, authorizeRow, requireProjectManage } from "../auth.ts";
import { idParams } from "../pagination.ts";

const tags = ["deploy"];

export const generateRoutes = new Elysia({ name: "generate" })
  .use(authPlugin())
  .post("/flows/:id/generate", async ({ actor, params, requestId }) => {
    const projectId = await authorizeRow(actor, "flow", params.id, "read");
    await requireProjectManage(actor, projectId);
    return generateForFlow({ actor, flowId: params.id, requestId });
  }, { params: idParams, detail: { tags, summary: "Generate an n8n workflow skeleton and open a pull request (integration manager)" } })
  .get("/flows/:id/generations", async ({ actor, params }) => {
    await authorizeRow(actor, "flow", params.id, "read");
    if (!(await deployEnabled())) return { enabled: false, items: [] };
    return { enabled: true, items: await listGenerations(params.id) };
  }, { params: idParams, detail: { tags, summary: "Generated workflow skeletons of a flow (viewer)" } })
  .post("/workflow-generations/:id/retry", async ({ actor, params }) => {
    const g = (await db.query("SELECT flow_id FROM workflow_generation WHERE id = ?", [params.id]))[0];
    if (!g) throw new NotFoundError(`workflow_generation #${params.id} not found`);
    const projectId = await authorizeRow(actor, "flow", Number(g.flow_id), "read");
    await requireProjectManage(actor, projectId);
    return retryGeneration(params.id);
  }, { params: idParams, detail: { tags, summary: "Push a generated skeleton and open its pull request again (integration manager)" } });
