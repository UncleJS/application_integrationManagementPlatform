// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia } from "elysia";
import { runReadinessCheck } from "../../validate/readiness.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";
import { projectIdParams } from "../pagination.ts";

export const validateRoutes = new Elysia({ name: "validate" })
  .use(authPlugin())
  .post("/projects/:projectId/validate", async ({ params, actor }) => {
    // Read-only check: any project member may run it.
    await requireProjectRead(actor, params.projectId);
    return runReadinessCheck(params.projectId);
  }, { params: projectIdParams, detail: { tags: ["validate"], summary: "Run readiness check on a project" } });
