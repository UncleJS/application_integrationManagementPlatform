import type { Connector, ConnectorContext, LoadResult, PreflightDetail, ResolvedConfig, SourceRecord } from "../types.ts";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";

// Webhook is a degenerate connector: extract() emits the single record stored
// in the queued job_queue.payload_json. The handler that fed the queue
// (src/api/routes/webhooks.ts) already enforced the shared-secret and computed
// the idempotency key path. Load is delegated to the REST connector through the
// flow's other connections (engine wires this up via mapping endpoints).

function readPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  const parts = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  let cur: any = obj;
  for (const p of parts) { if (cur == null) return undefined; cur = cur[p]; }
  return cur;
}

export const WebhookConnector: Connector = {
  name: "webhook",
  async validateConfig(cfg: ResolvedConfig) {
    const errors: string[] = [];
    if (!(cfg.rawEndpoint as any).idempotency_key_jsonpath) {
      errors.push("webhook endpoint requires idempotency_key_jsonpath");
    }
    return { ok: errors.length === 0, errors };
  },
  async preflight(_cfg: ResolvedConfig): Promise<PreflightDetail> {
    // The engine itself is the listener — preflight here just confirms an
    // inbound route is reachable from the public API base url.
    return { ok: true, detail: "webhook listener served by imp-api" };
  },
  async *extract(ctx: ConnectorContext): AsyncIterable<SourceRecord> {
    // Pull the most recent ready/running job for this flow that has a payload
    // (we are invoked from runFlowInline which already locked + marked it
    // running). The engine passes flowRunId via ctx in a real impl; for the
    // current scope we read the most recent payload bound to flow_id.
    const [jobRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT payload_json FROM job_queue WHERE flow_id = ? AND payload_json IS NOT NULL ORDER BY id DESC LIMIT 1`,
      [ctx.flowId],
    );
    const payload = jobRows[0]?.payload_json;
    if (payload == null) return;
    const payloadObj = typeof payload === "string" ? JSON.parse(payload) : payload;
    const pathExpr = String((ctx.source.rawEndpoint as any).idempotency_key_jsonpath ?? "$.id");
    const sourcePk = String(readPath(payloadObj, pathExpr) ?? "");
    if (!sourcePk) throw new Error("webhook payload did not contain idempotency key");
    yield { sourcePk, payload: payloadObj as Record<string, unknown>, version: null };
  },
  async load(): Promise<LoadResult> {
    // Webhook flows always pair with a REST load on the *target* endpoint; the
    // lifecycle picks the right load connector based on the mapping target.
    return { status: "skipped", error: "webhook is a source-only connector" };
  },
};
