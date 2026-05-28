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

export function serve(opts: { port: number; name: string; routes: RouteSpec[] }): void {
  Bun.serve({
    port: opts.port,
    hostname: "0.0.0.0",
    async fetch(req: Request) {
      const url = new URL(req.url);
      if (url.pathname === "/health") return json({ ok: true, name: opts.name });
      for (const r of opts.routes) {
        if (r.method === req.method && r.match(url.pathname)) {
          try { return await r.handler(req, url); }
          catch (e) { return json({ error: (e as Error).message }, { status: 500 }); }
        }
      }
      return notFound();
    },
  });
  process.stdout.write(`[${opts.name}] listening on :${opts.port}\n`);
}
