import type { Connector, ConnectorContext, LoadResult, PreflightDetail, ResolvedConfig, SourceRecord } from "../types.ts";
import { log } from "../../shared/log.ts";

// Minimal REST connector. The seed stub services accept:
//   GET    {baseUrl}{pathOrResource}          → { items: [ {id, ...} ], next?: string }
//   POST   {baseUrl}{pathOrResource}/upsert   → { id, version }   (idempotent)
// Real-world REST APIs are more diverse; this is intentionally the simplest
// shape that exercises the full pipeline. Authentication: if envVarName has
// a value in process.env, it goes out as the `x-api-key` header.

function joinUrl(base: string | null, path: string | null): string {
  const b = (base ?? "").replace(/\/$/, "");
  const p = (path ?? "").replace(/^\//, "");
  return p ? `${b}/${p}` : b;
}

async function getAuthHeader(envVarName: string | null | undefined): Promise<Record<string, string>> {
  if (!envVarName) return {};
  const v = process.env[envVarName];
  return v ? { "x-api-key": v } : {};
}

export const RestConnector: Connector = {
  name: "rest",
  async validateConfig(cfg: ResolvedConfig) {
    const errors: string[] = [];
    if (!cfg.baseUrl) errors.push("baseUrl is required");
    if (!cfg.pathOrResource) errors.push("pathOrResource is required");
    return { ok: errors.length === 0, errors };
  },
  async preflight(cfg: ResolvedConfig): Promise<PreflightDetail> {
    if (!cfg.baseUrl) return { ok: false, detail: "no baseUrl" };
    try {
      const url = joinUrl(cfg.baseUrl, "/health");
      const res = await fetch(url, { method: "GET" });
      if (!res.ok) return { ok: false, detail: `health returned ${res.status}` };
      return { ok: true, detail: `reached ${url}` };
    } catch (e) {
      return { ok: false, detail: `unreachable: ${(e as Error).message}` };
    }
  },
  async *extract(ctx: ConnectorContext, _cursor: string | null): AsyncIterable<SourceRecord> {
    const url = joinUrl(ctx.source.baseUrl, ctx.source.pathOrResource);
    const headers = await getAuthHeader(ctx.source.envVarName);
    const res = await fetch(url, { method: "GET", headers });
    if (!res.ok) throw new Error(`extract GET ${url} → ${res.status}`);
    const body = await res.json() as { items?: Array<Record<string, unknown>> };
    const items = Array.isArray(body.items) ? body.items : [];
    for (const item of items) {
      const sourcePk = String((item as any).id ?? (item as any).externalId ?? "");
      if (!sourcePk) continue;
      yield {
        sourcePk,
        payload: item,
        version: (item as any).version != null ? String((item as any).version) : null,
      };
    }
  },
  async load(ctx: ConnectorContext, record: { sourcePk: string; transformed: Record<string, unknown> }): Promise<LoadResult> {
    const url = joinUrl(ctx.target.baseUrl, `${ctx.target.pathOrResource}/upsert`);
    const headers = { "content-type": "application/json", ...(await getAuthHeader(ctx.target.envVarName)) };
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers, body: JSON.stringify(record.transformed) });
    } catch (e) {
      log.warn("rest load error", { url, err: (e as Error).message });
      return { status: "failed", error: `network: ${(e as Error).message}` };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { status: "failed", error: `POST ${url} → ${res.status} ${text.slice(0, 200)}` };
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; version?: string };
    return { status: "succeeded", remoteId: body.id ?? null, remoteVersion: body.version ?? null };
  },
};
