import { Elysia } from "elysia";
import { runReadinessCheck } from "../../validate/readiness.ts";

export const validateRoutes = new Elysia({ name: "validate" })
  .post("/projects/:projectId/validate", async ({ params }) => {
    return runReadinessCheck(Number(params.projectId));
  }, { detail: { tags: ["validate"], summary: "Run readiness check on a project" } });
