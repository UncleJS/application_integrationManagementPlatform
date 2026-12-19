// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// n8n execution adapter over n8n's public REST API (/api/v1, X-N8N-API-KEY).
// Reads (Phase 1 observe, Phase 2 export, Phase 3 drift facts) and, since
// Phase 4, workflow create/update/activate for deploys. Calls go only to the target's configured base URL,
// with a timeout, a response size cap and no redirects. Error messages never
// contain the API key or the raw response body.
import {
  AdapterError, type DriftFacts, type ExecutionAdapter, type ExecutionStatus, type ExecutionSummary, type WorkflowDefinition, type WorkflowExport, type WorkflowSummary,
} from "./types.ts";
import { sanitizeN8nWorkflow } from "./workflowExport.ts";
import { n8nDriftFacts } from "./driftFacts.ts";
import { assertOutboundAllowed, OutboundBlockedError } from "../shared/net.ts";

const RAW_TIMEOUT = Number(process.env.IMP_ADAPTER_TIMEOUT_MS ?? 10_000);
const TIMEOUT_MS = Number.isFinite(RAW_TIMEOUT) && RAW_TIMEOUT > 0 ? RAW_TIMEOUT : 10_000;
// Workflow search reads at most this many pages of 250 (n8n has no substring filter).
const SEARCH_MAX_PAGES = 4;
const MAX_BYTES = 5 * 1024 * 1024;

type Json = Record<string, any>;

function iso(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function mapN8nStatus(e: Json): ExecutionStatus {
  switch (e.status) {
    case "success": return "success";
    case "error": case "crashed": case "failed": return "error";
    case "running": case "new": return "running";
    case "waiting": return "waiting";
    case "canceled": case "cancelled": return "canceled";
    case undefined: case null:
      // Older n8n versions report no status field.
      if (e.finished === true) return "success";
      if (e.stoppedAt == null) return "running";
      return "error";
    default: return "unknown";
  }
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export class N8nAdapter implements ExecutionAdapter {
  readonly kind = "n8n" as const;
  constructor(private readonly baseUrl: string, private readonly apiKey: string) {}

  workflowUrl(id: string): string {
    return `${this.baseUrl}/workflow/${encodeURIComponent(id)}`;
  }

  executionUrl(workflowId: string, executionId: string): string {
    return `${this.workflowUrl(workflowId)}/executions/${encodeURIComponent(executionId)}`;
  }

  private get(path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<Json> {
    return this.request("GET", path, { params });
  }

  private async request(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: { params?: Record<string, string | number | boolean | undefined>; json?: unknown } = {},
  ): Promise<Json> {
    const url = new URL(`${this.baseUrl}/api/v1${path}`);
    for (const [k, v] of Object.entries(opts.params ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { "X-N8N-API-KEY": this.apiKey, accept: "application/json" };
    if (opts.json !== undefined) headers["content-type"] = "application/json";
    try {
      await assertOutboundAllowed(url);
    } catch (e) {
      if (e instanceof OutboundBlockedError) {
        throw new AdapterError(`the n8n address is not allowed: ${e.message}`, undefined, "the execution target address is not allowed (ask a platform admin)");
      }
      throw e;
    }
    let r: Response;
    try {
      r = await fetch(url, {
        method,
        headers,
        body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === "TimeoutError" || name === "AbortError") throw new AdapterError(`n8n did not answer within ${TIMEOUT_MS / 1000}s`);
      throw new AdapterError("n8n is unreachable (connection failed)");
    }
    if (r.status >= 300 && r.status < 400) {
      await r.body?.cancel();
      throw new AdapterError(`n8n answered with a redirect (${r.status}); check the base URL`, r.status);
    }
    if (r.status === 401 || r.status === 403) {
      await r.body?.cancel();
      throw new AdapterError(`n8n refused the API key (${r.status})${method === "GET" ? "" : "; the key may lack workflow write scopes"}`, r.status);
    }
    if (r.status === 404) {
      await r.body?.cancel();
      throw new AdapterError("not found in n8n (404)", 404);
    }
    if (!r.ok) {
      // For writes, n8n explains a rejected definition in `message`; keep a
      // short version for admins, never the raw body.
      let detail = "";
      if (method !== "GET" && (r.status === 400 || r.status === 422)) {
        try {
          const b = JSON.parse(await readCapped(r, 64 * 1024));
          if (typeof b?.message === "string") detail = `: ${clip(b.message, 300)}`;
        } catch { /* no detail */ }
      } else {
        await r.body?.cancel();
      }
      throw new AdapterError(`n8n answered ${r.status}${detail}`, r.status, `n8n answered ${r.status}`);
    }
    const text = await readCapped(r, MAX_BYTES);
    try {
      const v = JSON.parse(text);
      if (v == null || typeof v !== "object") throw new Error("not an object");
      return v as Json;
    } catch {
      throw new AdapterError("n8n answered with something that is not JSON; check the base URL");
    }
  }

  private toWorkflow(w: Json): WorkflowSummary {
    const id = String(w.id ?? "");
    return {
      id,
      name: typeof w.name === "string" ? w.name : id,
      active: typeof w.active === "boolean" ? w.active : null,
      updatedAtUTC: iso(w.updatedAt),
      url: this.workflowUrl(id),
    };
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const r = await this.get("/workflows", { limit: 1 });
      if (!Array.isArray(r.data)) return { ok: false, message: "unexpected answer from /api/v1/workflows; is this an n8n instance?" };
      return { ok: true, message: "Connected to the n8n public API" };
    } catch (e) {
      return { ok: false, message: e instanceof AdapterError ? e.message : "connection test failed" };
    }
  }

  async listWorkflows(opts: { search?: string; cursor?: string; limit?: number } = {}): Promise<{ items: WorkflowSummary[]; nextCursor: string | null }> {
    const search = opts.search?.trim() ?? "";
    if (!search) {
      const limit = Math.min(Math.max(opts.limit ?? 100, 1), 250);
      return this.workflowPage(limit, opts.cursor);
    }
    // n8n's own `name` filter is an exact match, so search here: an exact
    // workflow id first, then a case-insensitive name substring over up to
    // SEARCH_MAX_PAGES pages. nextCursor lets the caller continue further.
    const items: WorkflowSummary[] = [];
    if (/^[A-Za-z0-9_-]{1,128}$/.test(search)) {
      try { items.push(await this.getWorkflow(search)); } catch (e) {
        if (!(e instanceof AdapterError && e.status === 404)) throw e;
      }
    }
    const s = search.toLowerCase();
    let cursor = opts.cursor ?? null;
    for (let i = 0; i < SEARCH_MAX_PAGES; i++) {
      const page = await this.workflowPage(250, cursor ?? undefined);
      for (const w of page.items) if (w.name.toLowerCase().includes(s) && !items.some((x) => x.id === w.id)) items.push(w);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return { items, nextCursor: cursor };
  }

  private async workflowPage(limit: number, cursor?: string): Promise<{ items: WorkflowSummary[]; nextCursor: string | null }> {
    const r = await this.get("/workflows", { limit, cursor, excludePinnedData: true });
    if (!Array.isArray(r.data)) throw new AdapterError("unexpected answer from /api/v1/workflows");
    return {
      items: (r.data as Json[]).map((w) => this.toWorkflow(w)),
      nextCursor: typeof r.nextCursor === "string" && r.nextCursor ? r.nextCursor : null,
    };
  }

  async getWorkflow(id: string): Promise<WorkflowSummary> {
    const r = await this.get(`/workflows/${encodeURIComponent(id)}`, { excludePinnedData: true });
    if (r.id == null) throw new AdapterError("unexpected answer from /api/v1/workflows/:id");
    return this.toWorkflow(r);
  }

  async exportWorkflow(id: string): Promise<WorkflowExport> {
    const r = await this.get(`/workflows/${encodeURIComponent(id)}`, { excludePinnedData: true });
    if (r.id == null || !Array.isArray(r.nodes)) throw new AdapterError("unexpected answer from /api/v1/workflows/:id");
    const w = this.toWorkflow(r);
    return {
      id: w.id,
      name: w.name,
      updatedAtUTC: w.updatedAtUTC,
      versionId: typeof r.versionId === "string" && r.versionId ? r.versionId.slice(0, 128) : null,
      definition: sanitizeN8nWorkflow(r),
    };
  }

  async describeForDrift(id: string): Promise<DriftFacts> {
    const r = await this.get(`/workflows/${encodeURIComponent(id)}`, { excludePinnedData: true });
    if (r.id == null || !Array.isArray(r.nodes)) throw new AdapterError("unexpected answer from /api/v1/workflows/:id");
    return n8nDriftFacts(r);
  }

  async createWorkflow(def: WorkflowDefinition): Promise<WorkflowSummary> {
    const r = await this.request("POST", "/workflows", { json: writableDefinition(def) });
    if (r.id == null) throw new AdapterError("unexpected answer from POST /api/v1/workflows");
    return this.toWorkflow(r);
  }

  async updateWorkflow(id: string, def: WorkflowDefinition): Promise<WorkflowSummary> {
    const r = await this.request("PUT", `/workflows/${encodeURIComponent(id)}`, { json: writableDefinition(def) });
    if (r.id == null) throw new AdapterError("unexpected answer from PUT /api/v1/workflows/:id");
    return this.toWorkflow(r);
  }

  async setWorkflowActive(id: string, active: boolean): Promise<void> {
    await this.request("POST", `/workflows/${encodeURIComponent(id)}/${active ? "activate" : "deactivate"}`);
  }

  async deleteWorkflow(id: string): Promise<void> {
    await this.request("DELETE", `/workflows/${encodeURIComponent(id)}`);
  }

  private toExecution(e: Json): ExecutionSummary {
    return {
      id: String(e.id ?? ""),
      status: mapN8nStatus(e),
      mode: typeof e.mode === "string" ? e.mode.slice(0, 32) : null,
      startedAtUTC: iso(e.startedAt),
      finishedAtUTC: iso(e.stoppedAt),
      errorSummary: null,
    };
  }

  async listExecutions(workflowId: string, opts: { limit?: number; cursor?: string } = {}): Promise<{ items: ExecutionSummary[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 250);
    const r = await this.get("/executions", { workflowId, limit, cursor: opts.cursor, includeData: false });
    if (!Array.isArray(r.data)) throw new AdapterError("unexpected answer from /api/v1/executions");
    return {
      items: (r.data as Json[]).map((e) => this.toExecution(e)).filter((e) => e.id !== ""),
      nextCursor: typeof r.nextCursor === "string" && r.nextCursor ? r.nextCursor : null,
    };
  }

  async getExecution(executionId: string): Promise<ExecutionSummary | null> {
    try {
      const r = await this.get(`/executions/${encodeURIComponent(executionId)}`, { includeData: false });
      return r.id == null ? null : this.toExecution(r);
    } catch (e) {
      if (e instanceof AdapterError && e.status === 404) return null;
      throw e;
    }
  }

  async executionError(executionId: string): Promise<string | null> {
    try {
      const r = await this.get(`/executions/${encodeURIComponent(executionId)}`, { includeData: true });
      const rd = r.data?.resultData;
      const msg = rd?.error?.message ?? rd?.error?.description;
      if (typeof msg !== "string" || msg === "") return null;
      const node = typeof rd?.lastNodeExecuted === "string" ? `${rd.lastNodeExecuted}: ` : "";
      return clip(`${node}${msg}`, 1000);
    } catch {
      return null; // details are optional; the status is already known
    }
  }
}

/** n8n's public API accepts only these keys on create and update (anything else is a 400). */
function writableDefinition(def: WorkflowDefinition): Json {
  return {
    name: def.name,
    nodes: def.nodes,
    connections: def.connections,
    settings: def.settings ?? {},
    ...(def.staticData != null ? { staticData: def.staticData } : {}),
  };
}

async function readCapped(r: Response, max: number): Promise<string> {
  const len = Number(r.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > max) {
    await r.body?.cancel();
    throw new AdapterError("n8n answer is too large");
  }
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new AdapterError("n8n answer is too large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
