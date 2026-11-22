// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia } from "elysia";
import { runCompletenessCheck } from "../../validate/completeness.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";
import { projectIdParams } from "../pagination.ts";

export const completenessRoutes = new Elysia({ name: "completeness" })
  .use(authPlugin())
  .post("/projects/:projectId/completeness", async ({ params, actor }) => {
    // Read-only check: any project member may run it.
    await requireProjectRead(actor, params.projectId);
    return runCompletenessCheck(params.projectId);
  }, {
    params: projectIdParams,
    detail: { tags: ["completeness"], summary: "Run the completeness check on a project (reads the design only)" },
  });
