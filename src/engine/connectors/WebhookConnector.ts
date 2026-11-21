// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { Connector, ConnectorContext, LoadResult, PreflightDetail, ResolvedConfig, SourceRecord } from "../types.ts";
import { readPath } from "../transform.ts";

// Webhook is a degenerate connector: extract() emits the single record carried
// by THIS job's payload (ctx.payload, i.e. job_queue.payload_json of the job
// being run). It never looks at other jobs. The API route that fed the queue
// already verified the signature. Load is not supported (source-only).
//
// Version: endpoints may define `version_jsonpath`; when set, the record's
// version is read from the payload at that path. Otherwise version is null
// (webhooks usually deliver new events under new ids; see docs/engine.md).

export const WebhookConnector: Connector = {
  name: "webhook",
  async validateConfig(cfg: ResolvedConfig) {
    const errors: string[] = [];
    if (!(cfg.rawEndpoint as Record<string, unknown>).idempotency_key_jsonpath) {
      errors.push("webhook endpoint requires idempotency_key_jsonpath");
    }
    return { ok: errors.length === 0, errors };
  },
  async preflight(_cfg: ResolvedConfig): Promise<PreflightDetail> {
    // The engine itself is the listener (imp-api).
    return { ok: true, detail: "webhook listener served by imp-api" };
  },
  async *extract(ctx: ConnectorContext): AsyncIterable<SourceRecord> {
    const payload = ctx.payload;
    if (payload == null || payload === "") {
      throw new Error(`webhook job #${ctx.jobId} has no payload`);
    }
    if (typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error(`webhook job #${ctx.jobId} payload is not a JSON object`);
    }
    if (Object.keys(payload as object).length === 0) {
      throw new Error(`webhook job #${ctx.jobId} payload is empty`);
    }
    const raw = ctx.source.rawEndpoint as Record<string, unknown>;
    const pathExpr = String(raw.idempotency_key_jsonpath ?? "$.id");
    const pk = readPath(payload, pathExpr);
    const sourcePk = pk == null || typeof pk === "object" ? "" : String(pk);
    if (!sourcePk) throw new Error(`webhook payload has no value at ${pathExpr}`);
    let version: string | null = null;
    if (typeof raw.version_jsonpath === "string" && raw.version_jsonpath) {
      const v = readPath(payload, raw.version_jsonpath);
      version = v == null || typeof v === "object" ? null : String(v);
    }
    yield { sourcePk, payload: payload as Record<string, unknown>, version };
  },
  async load(): Promise<LoadResult> {
    return { status: "failed", error: "webhook is a source-only connector; it cannot be a mapping target" };
  },
};
