import { Elysia } from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { HttpError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { ping } from "../db/client.ts";
import { authPlugin } from "./auth.ts";
import { authRoutes } from "./routes/auth.ts";
import { projectRoutes } from "./routes/projects.ts";
import { entityRoutes } from "./routes/entities.ts";
import { systemRoutes } from "./routes/systems.ts";
import { endpointRoutes } from "./routes/endpoints.ts";
import { connectionRoutes } from "./routes/connections.ts";
import { mappingRoutes } from "./routes/mappings.ts";
import { flowRoutes } from "./routes/flows.ts";
import { firewallRoutes } from "./routes/firewall.ts";
import { raciRoutes } from "./routes/raci.ts";
import { validateRoutes } from "./routes/validate.ts";
import { runRoutes } from "./routes/run.ts";
import { preflightRoutes } from "./routes/preflight.ts";
import { deadLetterRoutes } from "./routes/dead-letter.ts";
import { reconcileRoutes } from "./routes/reconcile.ts";
import { auditRoutes } from "./routes/audit.ts";
import { webhookRoutes } from "./routes/webhooks.ts";

const PORT = Number(process.env.IMP_API_PORT ?? 8080);

await ping();

export const app = new Elysia()
  .use(cors({ origin: true, credentials: true }))
  .use(swagger({
    path: "/docs",
    documentation: {
      info: {
        title: "Integration Management Platform (IMP) API",
        version: "0.1.0",
        description: "OpenAPI 3.x contract for the IMP. Source of truth for clients.",
      },
      tags: [
        { name: "auth" }, { name: "projects" }, { name: "people" }, { name: "raci" },
        { name: "systems" }, { name: "endpoints" }, { name: "connections" }, { name: "mappings" },
        { name: "field-rules" }, { name: "flows" }, { name: "firewall" }, { name: "sor" },
        { name: "credentials" }, { name: "path" }, { name: "requirements" }, { name: "environments" },
        { name: "validate" }, { name: "preflight" }, { name: "run" }, { name: "dead-letter" },
        { name: "reconcile" }, { name: "audit" }, { name: "webhooks" },
      ],
    },
  }))
  .onError(({ error, code, set }) => {
    if (error instanceof HttpError) {
      set.status = error.status;
      return { error: error.message, details: error.details ?? null };
    }
    log.error("unhandled error", { code, message: (error as Error)?.message });
    set.status = 500;
    return { error: "internal_server_error" };
  })
  .get("/health", () => ({ ok: true }))
  // @elysiajs/swagger 1.3 serves the spec at `{path}/json` (here /docs/json);
  // expose the canonical /openapi.json the global standard expects too.
  .get("/openapi.json", ({ redirect }) => redirect("/docs/json"))
  .group("/api/v1", (g) =>
    g
      .use(authRoutes)
      .use(webhookRoutes)
      .use(authPlugin())
      .use(projectRoutes)
      .use(entityRoutes)
      .use(systemRoutes)
      .use(endpointRoutes)
      .use(connectionRoutes)
      .use(mappingRoutes)
      .use(flowRoutes)
      .use(firewallRoutes)
      .use(raciRoutes)
      .use(validateRoutes)
      .use(runRoutes)
      .use(preflightRoutes)
      .use(deadLetterRoutes)
      .use(reconcileRoutes)
      .use(auditRoutes),
  )
  .listen({ port: PORT, hostname: "0.0.0.0" });

log.info("imp-api listening", { port: PORT });
