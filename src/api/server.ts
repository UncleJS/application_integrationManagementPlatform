import { Elysia } from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { HttpError, UnauthorizedError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { ping } from "../db/client.ts";
import { authPlugin } from "./auth.ts";
import { SESSION_COOKIE, loadActor } from "../auth/sessions.ts";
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

const PORT = Number(process.env.IMP_API_PORT ?? 28601);
const IS_PROD = process.env.IMP_NODE_ENV === "production";

await ping();

// In prod, /docs and /openapi.json require an admin session. The OpenAPI spec
// leaks the full entity surface, so we gate it the same way we gate write
// endpoints. README promises "auth-protected in prod" — this is the enforcement.
async function requireAdminForDocs(request: Request): Promise<void> {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const m = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  const sid = m ? decodeURIComponent(m[1]!) : undefined;
  const actor = await loadActor(sid);
  if (!actor || actor.kind !== "user" || actor.role !== "admin") {
    throw new UnauthorizedError("admin session required for API docs in production");
  }
}

// Split before the /openapi.json handler so it can call baseApp.handle(...)
// without forming a self-reference cycle in Elysia's chained type inference.
// baseApp owns the swagger plugin, so /docs/json is reachable through it.
const baseApp = new Elysia()
  .use(cors({ origin: true, credentials: true }))
  .onRequest(async ({ request }) => {
    if (!IS_PROD) return;
    const p = new URL(request.url).pathname;
    if (p === "/docs" || p.startsWith("/docs/") || p === "/openapi.json") {
      await requireAdminForDocs(request);
    }
  })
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
  .get("/health", () => ({ ok: true }));

export const app = baseApp
  // Serve the canonical /openapi.json directly (not a redirect) so codegen
  // tools that don't follow 3xx still find it. We re-enter baseApp via
  // baseApp.handle() to reuse the swagger plugin's spec generator.
  .get("/openapi.json", async ({ request }) => {
    const url = new URL(request.url);
    url.pathname = "/docs/json";
    const r = await baseApp.handle(new Request(url, { headers: request.headers }));
    const body = await r.text();
    return new Response(body, {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  })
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

log.info("imp-api listening", { port: PORT, prod: IS_PROD });
