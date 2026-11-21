// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Tiny shared HTTP helper for the stub services. Kept dependency-free; the
// engine's preflight calls GET /health and extract/load call the resource path.

export type Handler = (req: Request, url: URL) => Promise<Response> | Response;

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

export function notFound(): Response {
  return json({ error: "not_found" }, { status: 404 });
}

export interface RouteSpec {
  method: string;
  match: (path: string) => boolean;
  handler: Handler;
}

export class BadRequest extends Error {}

// Parses a JSON object body; a malformed or non-object body → 400.
export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try { body = await req.json(); } catch { throw new BadRequest("invalid JSON body"); }
  if (body == null || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  return body as Record<string, unknown>;
}

// List response with optional ?offset=&limit= paging (matches the engine's
// "offset" pagination model). Without both params the whole list is returned.
export function listResponse<T>(all: T[], url: URL): Response {
  const offRaw = url.searchParams.get("offset");
  const limRaw = url.searchParams.get("limit");
  if (offRaw == null && limRaw == null) return json({ items: all, total: all.length });
  const offset = Math.max(0, Number(offRaw ?? 0) || 0);
  const limit = Math.min(1000, Math.max(1, Number(limRaw ?? 100) || 100));
  const items = all.slice(offset, offset + limit);
  return json({ items, total: all.length, offset, limit });
}

export function serve(opts: { port: number; name: string; routes: RouteSpec[]; onReset?: () => void }): void {
  Bun.serve({
    port: opts.port,
    hostname: "0.0.0.0",
    async fetch(req: Request) {
      const url = new URL(req.url);
      if (url.pathname === "/health") return json({ ok: true, name: opts.name });
      // Test helper: restore the stub's initial in-memory state.
      if (url.pathname === "/__reset" && req.method === "POST") {
        opts.onReset?.();
        return json({ ok: true, name: opts.name, reset: true });
      }
      for (const r of opts.routes) {
        if (r.method === req.method && r.match(url.pathname)) {
          try { return await r.handler(req, url); }
          catch (e) {
            if (e instanceof BadRequest) return json({ error: e.message }, { status: 400 });
            return json({ error: "internal_error" }, { status: 500 });
          }
        }
      }
      return notFound();
    },
  });
  process.stdout.write(`[${opts.name}] listening on :${opts.port}\n`);
}
