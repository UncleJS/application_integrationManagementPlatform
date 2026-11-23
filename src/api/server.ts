// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia } from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { HttpError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { ping } from "../db/client.ts";
import { authPlugin } from "./auth.ts";
import { deleteStaleSessions } from "../auth/sessions.ts";
import { authRoutes } from "./routes/auth.ts";
import { projectRoutes } from "./routes/projects.ts";
import { memberRoutes } from "./routes/members.ts";
import { adminUserRoutes } from "./routes/admin-users.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { groupRoutes } from "./routes/groups.ts";
import { clientRoutes } from "./routes/clients.ts";
import { roleRoutes } from "./routes/roles.ts";
import { entityRoutes } from "./routes/entities.ts";
import { projectPeopleRoutes } from "./routes/project-people.ts";
import { peopleDirectoryRoutes } from "./routes/people-directory.ts";
import { systemRoutes } from "./routes/systems.ts";
import { endpointRoutes } from "./routes/endpoints.ts";
import { connectionRoutes } from "./routes/connections.ts";
import { mappingRoutes } from "./routes/mappings.ts";
import { flowRoutes } from "./routes/flows.ts";
import { firewallRoutes } from "./routes/firewall.ts";
import { raciRoutes } from "./routes/raci.ts";
import { personLinkRoutes } from "./routes/person-links.ts";
import { personRoleOptionRoutes } from "./routes/person-role-options.ts";
import { completenessRoutes } from "./routes/completeness.ts";
import { auditRoutes } from "./routes/audit.ts";
import { relationshipMapRoutes } from "./routes/relationship-map.ts";
import { designExportRoutes } from "./routes/design-export.ts";
import { executionRoutes } from "./routes/execution.ts";
import { startBackgroundSync } from "../adapters/sync.ts";
import { gitRoutes } from "./routes/git.ts";
import { startReleaseRetry } from "../adapters/release.ts";
import { driftRoutes } from "./routes/drift.ts";
import { apiTokenRoutes } from "./routes/api-tokens.ts";
import { ciRoutes } from "./routes/ci.ts";
import { generateRoutes } from "./routes/generate.ts";
import { deployRoutes } from "./routes/deploy.ts";

const PORT = Number(process.env.IMP_API_PORT ?? 28601);
const IS_PROD = process.env.IMP_NODE_ENV === "production";

await ping();

// ── CORS / Origin allow-list ──────────────────────────────────────────────
// IMP_CORS_ORIGINS: comma-separated exact origins (scheme://host[:port]).
const ALLOWED_ORIGINS = new Set(
  (process.env.IMP_CORS_ORIGINS ?? "http://localhost:28600")
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean),
);
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isDocsPath(p: string): boolean {
  return p === "/docs" || p.startsWith("/docs/") || p === "/openapi.json";
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// Session housekeeping: drop long-expired / long-revoked sessions hourly.
const sessionCleanup = setInterval(() => {
  deleteStaleSessions().catch((e) => log.warn("session cleanup failed", { message: (e as Error).message }));
}, 60 * 60 * 1000);
sessionCleanup.unref?.();

// Split before the /openapi.json handler so it can call baseApp.handle(...)
// without forming a self-reference cycle in Elysia's chained type inference.
// baseApp owns the swagger plugin, so /docs/json is reachable through it.
const baseApp = new Elysia({ systemRouter: false }) // Bun-native route params are non-configurable; Elysia 1.4 schema defaults (t.Numeric params) then throw -> 500
  .onError(({ error, code, set }) => {
    if (error instanceof HttpError) {
      set.status = error.status;
      return error.details === undefined ? { error: error.message } : { error: error.message, details: error.details };
    }
    switch (code) {
      case "VALIDATION": {
        set.status = 422;
        const all = (error as { all?: Array<{ path?: string; message?: string }> }).all ?? [];
        return { error: "validation_failed", details: all.map((e) => ({ path: e.path, message: e.message })) };
      }
      case "PARSE":
        set.status = 400;
        return { error: "invalid_body" };
      case "NOT_FOUND":
        set.status = 404;
        return { error: "not_found" };
      default:
        break;
    }
    const message = (error as Error)?.message ?? "";
    if (/request body is too large|payload too large/i.test(message)) {
      set.status = 413;
      return { error: "payload_too_large" };
    }
    log.error("unhandled error", { code, message });
    set.status = 500;
    return { error: "internal_server_error" };
  })
  .use(cors({
    origin: (request: Request) => {
      const o = request.headers.get("origin");
      return o != null && ALLOWED_ORIGINS.has(o);
    },
    credentials: true,
  }))
  .onRequest(({ request }) => {
    const path = new URL(request.url).pathname;
    // API docs are a development aid only.
    if (IS_PROD && isDocsPath(path)) return json(404, { error: "not_found" });
    if (UNSAFE_METHODS.has(request.method)) {
      const origin = request.headers.get("origin");
      if (origin != null && !ALLOWED_ORIGINS.has(origin)) return json(403, { error: "origin_not_allowed" });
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
        { name: "auth" }, { name: "projects" }, { name: "members" }, { name: "people" }, { name: "raci" },
        { name: "systems" }, { name: "endpoints" }, { name: "connections" }, { name: "mappings" },
        { name: "field-rules" }, { name: "flows" }, { name: "firewall" }, { name: "sor" },
        { name: "credentials" }, { name: "path" }, { name: "requirements" }, { name: "environments" },
        { name: "completeness" }, { name: "audit" },
        { name: "admin" }, { name: "groups" }, { name: "clients" }, { name: "roles" }, { name: "execution" }, { name: "git" },
        { name: "drift" }, { name: "ci" },
      ],
    },
  }))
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
      // CI routes authenticate with API tokens only; mounted before the
      // cookie authPlugin so the two never mix.
      .use(ciRoutes)
      .use(authPlugin())
      .use(projectRoutes)
      .use(memberRoutes)
      .use(adminUserRoutes)
      .use(settingsRoutes)
      .use(groupRoutes)
      .use(clientRoutes)
      .use(roleRoutes)
      // Static /people/directory and /people/members before /people/:id.
      .use(peopleDirectoryRoutes)
      .use(projectPeopleRoutes)
      .use(entityRoutes)
      .use(systemRoutes)
      .use(endpointRoutes)
      .use(connectionRoutes)
      .use(mappingRoutes)
      .use(flowRoutes)
      .use(firewallRoutes)
      .use(raciRoutes)
      .use(personLinkRoutes)
      .use(personRoleOptionRoutes)
      .use(completenessRoutes)
      .use(auditRoutes)
      .use(relationshipMapRoutes)
      .use(designExportRoutes)
      .use(executionRoutes)
      .use(gitRoutes)
      .use(driftRoutes)
      .use(generateRoutes)
      .use(deployRoutes)
      .use(apiTokenRoutes),
  )
  .listen({ port: PORT, hostname: "0.0.0.0" });

log.info("imp-api listening", { port: PORT, prod: IS_PROD });

// Optional execution adapter: periodic observation of linked workflows. Does
// nothing while the adapter is switched off in the platform settings.
startBackgroundSync();
startReleaseRetry();
