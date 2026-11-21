// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { Connector, ConnectorContext, LoadResult, PreflightDetail, ResolvedConfig, SourceRecord } from "../types.ts";
import { log } from "../../shared/log.ts";
import { readCredentialEnv } from "../resolve.ts";
import { describeOutboundError, OutboundError, safeFetch } from "../net.ts";

// Minimal REST connector. The seed stub services accept:
//   GET    {baseUrl}{pathOrResource}          → { items: [ {id, ...} ], next?: string }
//   POST   {baseUrl}{pathOrResource}/upsert   → { id, version }   (idempotent)
// Authentication: if envVarName (validated ^IMP_SYS_*) has a value in
// process.env, it goes out as the `x-api-key` header.
// All HTTP goes through safeFetch (SSRF guard, timeout, body cap).
//
// Pagination (endpoint.pagination_model):
//   none / NULL  → single GET.
//   offset       → ?offset=N&limit=PAGE_SIZE until a short page.
//   cursor       → body.next / body.nextCursor / body.cursor: a URL or path is
//                  followed as-is, any other string is sent as ?cursor=<v>.
//   token        → same, sent as ?token=<v> (body.nextToken / body.next).
//   link_header  → follow `Link: <...>; rel="next"`.
// A repeated cursor/URL or more than MAX_PAGES pages stops with an error.

const PAGE_SIZE = 100;
const MAX_PAGES = 1000;

function joinUrl(base: string | null, path: string | null): string {
  const b = (base ?? "").replace(/\/$/, "");
  const p = (path ?? "").replace(/^\//, "");
  return p ? `${b}/${p}` : b;
}

function authHeader(envVarName: string | null | undefined): Record<string, string> {
  const v = readCredentialEnv(envVarName);
  return v ? { "x-api-key": v } : {};
}

function withQuery(url: string, params: Record<string, string>): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

function parseLinkNext(h: string | null): string | null {
  if (!h) return null;
  for (const part of h.split(",")) {
    const m = part.match(/<([^>]+)>\s*;(.*)$/);
    if (m && /rel\s*=\s*"?next"?/i.test(m[2] ?? "")) return m[1] ?? null;
  }
  return null;
}

function nextCursor(body: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = body[k];
    if (typeof v === "string" && v !== "") return v;
    if (typeof v === "number") return String(v);
  }
  return null;
}

function toRecord(item: unknown): SourceRecord {
  if (item == null || typeof item !== "object" || Array.isArray(item)) {
    return { sourcePk: "", payload: { value: item as unknown }, version: null, error: "source item is not an object" };
  }
  const o = item as Record<string, unknown>;
  const idRaw = o.id ?? o.externalId;
  const sourcePk = idRaw == null ? "" : String(idRaw);
  return {
    sourcePk,
    payload: o,
    version: o.version != null ? String(o.version) : null,
    error: sourcePk ? null : "source item has no id/externalId",
  };
}

async function getPage(url: string, headers: Record<string, string>): Promise<{ body: Record<string, unknown>; link: string | null }> {
  let res: Response;
  try {
    res = await safeFetch(url, { method: "GET", headers });
  } catch (e) {
    throw new Error(`extract GET failed: ${describeOutboundError(e)}`);
  }
  if (!res.ok) throw new Error(`extract GET returned HTTP ${res.status}`);
  let body: unknown;
  try { body = await res.json(); } catch { throw new Error("extract GET returned invalid JSON"); }
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("extract GET returned an unexpected body (expected { items: [...] })");
  }
  return { body: body as Record<string, unknown>, link: parseLinkNext(res.headers.get("link")) };
}

export const RestConnector: Connector = {
  name: "rest",
  async validateConfig(cfg: ResolvedConfig) {
    const errors: string[] = [];
    if (!cfg.baseUrl) errors.push("baseUrl is required");
    else {
      try {
        const u = new URL(cfg.baseUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") errors.push("baseUrl must be http(s)");
      } catch { errors.push("baseUrl is not a valid URL"); }
    }
    if (!cfg.pathOrResource) errors.push("pathOrResource is required");
    return { ok: errors.length === 0, errors };
  },
  // Reachability probe: GET {baseUrl}/health. ANY HTTP answer below 500
  // (including 404) proves the host is reachable; only network errors,
  // timeouts, blocked destinations and 5xx fail. Detail never includes raw
  // internal error text, only status/category.
  async preflight(cfg: ResolvedConfig): Promise<PreflightDetail> {
    if (!cfg.baseUrl) return { ok: false, detail: "no baseUrl" };
    let url: string;
    try { url = joinUrl(cfg.baseUrl, "/health"); new URL(url); } catch { return { ok: false, detail: "invalid baseUrl" }; }
    try {
      const res = await safeFetch(url, { method: "GET" }, { maxBytes: 64 * 1024 });
      if (res.status >= 500) return { ok: false, detail: `health probe returned HTTP ${res.status}` };
      return { ok: true, detail: `reachable (HTTP ${res.status})` };
    } catch (e) {
      if (e instanceof OutboundError && e.category === "too_large") return { ok: true, detail: "reachable" };
      return { ok: false, detail: `unreachable: ${describeOutboundError(e)}` };
    }
  },
  async *extract(ctx: ConnectorContext, _cursor: string | null): AsyncIterable<SourceRecord> {
    if (!ctx.source.baseUrl || !ctx.source.pathOrResource) throw new Error("source endpoint has no baseUrl/pathOrResource");
    const base = joinUrl(ctx.source.baseUrl, ctx.source.pathOrResource);
    const headers = authHeader(ctx.source.envVarName);
    const model = ctx.source.paginationModel ?? "none";

    let url: string | null = model === "offset" ? withQuery(base, { offset: "0", limit: String(PAGE_SIZE) }) : base;
    let offset = 0;
    const seen = new Set<string>();
    for (let page = 0; url; page++) {
      if (page >= MAX_PAGES) throw new Error(`extract exceeded ${MAX_PAGES} pages`);
      if (seen.has(url)) throw new Error("extract pagination loop detected");
      seen.add(url);
      const { body, link } = await getPage(url, headers);
      const items = Array.isArray(body.items) ? body.items : [];
      for (const item of items) yield toRecord(item);

      url = null;
      if (model === "offset") {
        if (items.length >= PAGE_SIZE) {
          offset += items.length;
          url = withQuery(base, { offset: String(offset), limit: String(PAGE_SIZE) });
        }
      } else if (model === "cursor" || model === "token") {
        const c = model === "cursor"
          ? nextCursor(body, ["next", "nextCursor", "next_cursor", "cursor"])
          : nextCursor(body, ["nextToken", "next_token", "nextPageToken", "next"]);
        if (c && items.length > 0) {
          url = /^https?:\/\//i.test(c) || c.startsWith("/")
            ? new URL(c, base).toString()
            : withQuery(base, { [model === "cursor" ? "cursor" : "token"]: c });
        }
      } else if (model === "link_header") {
        if (link) url = new URL(link, base).toString();
      }
    }
  },
  async load(ctx: ConnectorContext, record: { sourcePk: string; transformed: Record<string, unknown> }): Promise<LoadResult> {
    if (!ctx.target.baseUrl || !ctx.target.pathOrResource) {
      return { status: "failed", error: "target endpoint has no baseUrl/pathOrResource" };
    }
    const url = joinUrl(ctx.target.baseUrl, `${ctx.target.pathOrResource.replace(/\/$/, "")}/upsert`);
    let headers: Record<string, string>;
    try {
      headers = { "content-type": "application/json", ...authHeader(ctx.target.envVarName) };
    } catch (e) {
      return { status: "failed", error: `credential: ${(e as Error).message}` };
    }
    let res: Response;
    try {
      res = await safeFetch(url, { method: "POST", headers, body: JSON.stringify(record.transformed) });
    } catch (e) {
      const d = describeOutboundError(e);
      log.warn("rest load error", { endpointId: ctx.target.rawEndpoint.id, category: d });
      return { status: "failed", error: `POST upsert failed: ${d}` };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { status: "failed", error: `POST upsert returned HTTP ${res.status} ${text.slice(0, 200)}` };
    }
    const body = (await res.json().catch(() => ({}))) as { id?: unknown; version?: unknown };
    return {
      status: "succeeded",
      remoteId: body.id != null ? String(body.id) : null,
      remoteVersion: body.version != null ? String(body.version) : null,
    };
  },
};
