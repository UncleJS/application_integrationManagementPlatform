// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { Elysia } from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { HttpError } from "../shared/errors.ts";
import { log } from "../shared/log.ts";
import { peerIp } from "../shared/net.ts";
import { ping } from "../db/client.ts";
import { authPlugin } from "./auth.ts";
import { deleteStaleSessions, SESSION_COOKIE } from "../auth/sessions.ts";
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
import { systemRoutes } from "./routes/systems.ts";
import { endpointRoutes } from "./routes/endpoints.ts";
import { connectionRoutes } from "./routes/connections.ts";
import { mappingRoutes } from "./routes/mappings.ts";
import { flowRoutes } from "./routes/flows.ts";
import { firewallRoutes } from "./routes/firewall.ts";
import { raciRoutes } from "./routes/raci.ts";
import { personLinkRoutes } from "./routes/person-links.ts";
import { projectRoleOptionRoutes } from "./routes/project-role-options.ts";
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
// Swagger UI (/docs) and /openapi.json: off unless explicitly switched on.
const DOCS_ENABLED = process.env.IMP_API_DOCS === "1";
// The same process also serves the web UI on IMP_WEB_PORT, but only when the
// caller asks for it (scripts/dev-entrypoint.sh does). A second instance in
// the same container, such as the test API that scripts/test.sh starts,
// inherits IMP_WEB_PORT and must not try to bind it.
const WEB_LISTEN = process.env.IMP_WEB_LISTEN === "1";
const WEB_PORT = Number(process.env.IMP_WEB_PORT ?? 28600);
// The built UI (vite build -> src/web/dist), served on every port.
const WEB_DIST = resolve(process.env.IMP_WEB_DIST ?? join(import.meta.dir, "..", "web", "dist"));

await ping();

// ── CORS / Origin allow-list ──────────────────────────────────────────────
// IMP_CORS_ORIGINS: comma-separated exact origins (scheme://host[:port]).
const ALLOWED_ORIGINS = new Set(
  (process.env.IMP_CORS_ORIGINS ?? "http://localhost:28600")
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean),
);
// The public origin (behind a reverse proxy that rewrites Host) is always allowed.
try {
  if (process.env.IMP_PUBLIC_API_BASE_URL) ALLOWED_ORIGINS.add(new URL(process.env.IMP_PUBLIC_API_BASE_URL).origin);
} catch { /* invalid URL: ignored here, reported where it is used */ }
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isDocsPath(p: string): boolean {
  return p === "/docs" || p.startsWith("/docs/") || p === "/openapi.json";
}

function isApiPath(p: string): boolean {
  return p === "/api" || p.startsWith("/api/") || p === "/health" || isDocsPath(p);
}

// ── CSRF: Origin / Referer check for unsafe methods ──────────────────────
// A request is from an allowed origin when its Origin (or, if a browser left
// Origin out, its Referer's origin) is in IMP_CORS_ORIGINS or equals the
// host the request was sent to (same-origin: the UI is served by this
// process, so a LAN address works without listing it). Matching the Host
// header is safe against DNS rebinding: a rebound page runs on the
// attacker's host name, and the browser never sends this host's session
// cookie to it.
function refererOrigin(ref: string | null): string | null {
  if (!ref) return null;
  try { return new URL(ref).origin; } catch { return null; }
}

function originAllowed(origin: string, request: Request): boolean {
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const host = request.headers.get("host");
  if (!host) return false;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && u.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

const SESSION_COOKIE_RE = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=`);
function hasSessionCookie(request: Request): boolean {
  return SESSION_COOKIE_RE.test(request.headers.get("cookie") ?? "");
}

// ── Static web UI (src/web/dist) ─────────────────────────────────────────
const HTML_HEADERS: Record<string, string> = {
  "cache-control": "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  // No script-src: index.html carries a tiny inline theme script.
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
};

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

function fileResponse(request: Request, file: string, assets: boolean): Response {
  const f = Bun.file(file);
  const type = f.type || "application/octet-stream";
  const headers: Record<string, string> = type.startsWith("text/html")
    ? { ...HTML_HEADERS }
    : {
        "cache-control": assets ? "public, max-age=31536000, immutable" : "no-cache",
        "x-content-type-options": "nosniff",
      };
  headers["content-type"] = type;
  headers["content-length"] = String(f.size);
  return new Response(request.method === "HEAD" ? null : f, { status: 200, headers });
}

// Returns a Response for a UI file (or the SPA's index.html), or undefined to
// let the API router answer (which gives the JSON 404).
function serveStatic(request: Request, pathname: string): Response | undefined {
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { return json(400, { error: "bad_path" }); }
  // No NUL, no backslashes, no dot segments or dot files (".", "..", ".env").
  if (rel.includes("\0") || rel.includes("\\") || rel.split("/").some((seg) => seg.startsWith("."))) {
    return json(404, { error: "not_found" });
  }
  const indexFile = join(WEB_DIST, "index.html");
  const assets = rel.startsWith("/assets/");
  if (assets && rel.endsWith("/")) return undefined;
  const target = rel.endsWith("/") ? indexFile : resolve(WEB_DIST, "." + rel);
  if (target !== WEB_DIST && !target.startsWith(WEB_DIST + sep)) return json(404, { error: "not_found" });
  if (isFile(target)) return fileResponse(request, target, assets);
  // SPA fallback: a client-side route (/projects/12, …) gets index.html when
  // a browser asks for a page. Missing assets stay a 404.
  const accept = request.headers.get("accept") ?? "";
  if (!assets && accept.includes("text/html") && isFile(indexFile)) return fileResponse(request, indexFile, false);
  return undefined;
}

if (!isFile(join(WEB_DIST, "index.html"))) {
  log.warn("web UI build not found; only the API is served", { dist: WEB_DIST });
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
    const method = request.method;
    // API docs are a development aid, switched on with IMP_API_DOCS=1.
    if (isDocsPath(path)) {
      if (!DOCS_ENABLED) return json(404, { error: "not_found" });
      // The UI probes HEAD /docs to decide whether to show its API docs link.
      if (method === "HEAD" && path === "/docs") return new Response(null, { status: 200 });
    }
    if (UNSAFE_METHODS.has(method)) {
      const origin = request.headers.get("origin") ?? refererOrigin(request.headers.get("referer"));
      if (origin != null) {
        if (!originAllowed(origin, request)) return json(403, { error: "origin_not_allowed" });
      } else if (hasSessionCookie(request)) {
        // A cookie-authenticated change must say where it came from, even if
        // it also carries a Bearer header (the cookie is what authenticates
        // it). CI uses a Bearer token and no cookie; scripts that log in send
        // an allowed Origin.
        return json(403, { error: "origin_required" });
      }
    }
    if ((method === "GET" || method === "HEAD") && !isApiPath(path)) {
      const r = serveStatic(request, path);
      if (r) return r;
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
      // Static /people/candidates before /people/:id.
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
      .use(projectRoleOptionRoutes)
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

log.info("imp-api listening", { port: PORT, prod: IS_PROD, docs: DOCS_ENABLED });

// Second port for the web UI: the same app (UI + API), so the browser talks to
// one origin and needs no proxy.
if (WEB_LISTEN && WEB_PORT !== PORT) {
  Bun.serve({
    port: WEB_PORT,
    hostname: "0.0.0.0",
    fetch: (request, srv) => {
      const addr = srv.requestIP(request)?.address;
      if (addr) peerIp.set(request, addr);
      return app.handle(request);
    },
  });
  log.info("imp-web listening", { port: WEB_PORT, dist: WEB_DIST });
}

// Optional execution adapter: periodic observation of linked workflows. Does
// nothing while the adapter is switched off in the platform settings.
startBackgroundSync();
startReleaseRetry();
