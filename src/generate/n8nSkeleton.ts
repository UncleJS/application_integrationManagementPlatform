// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Phase 4 of docs/integration-adapters-design.md: generate an n8n workflow
// skeleton for one flow from a design release (the export model in
// design/design.json, src/api/export/serialize.ts). Pure apart from reading
// the transform DSL's own source once (it is embedded in the Code nodes), so
// tests can run it without a database or n8n.
//
// What a skeleton holds:
//   - one trigger node that satisfies the drift check's trigger rule
//     (schedule/poll → Schedule Trigger with the cron, webhook → Webhook,
//     on_demand → Manual Trigger);
//   - a source HTTP Request node (not for webhook flows: the call is the source);
//   - per mapping of the flow, a Code node that runs the documented field
//     rules with the same DSL as Mapping preview, and a target HTTP Request node;
//   - retry settings from the project's error-handling policy;
//   - a separate Error Trigger workflow, wired in at deploy time
//     (settings.errorWorkflow).
//
// HTTP node URLs start with a base URL placeholder,
// __IMP_BASE_URL__[<endpoint>]__, that IMP replaces with the endpoint's
// documented base URL of the environment it deploys to (resolveBaseUrls).
// Generated files never hold secrets: credentials are referenced by the name
// documented as store location "n8n:<name>".
import { ConflictError } from "../shared/errors.ts";
import { createHash } from "node:crypto";

type Obj = Record<string, any>;

export const GENERATOR_VERSION = 1;

export interface SkeletonWarning { code: string; message: string }

export interface Skeleton {
  workflow: Obj;
  errorWorkflow: Obj;
  warnings: SkeletonWarning[];
}

export interface SkeletonInput {
  design: Obj;
  flowStableId: string;
  /** Release tag the design came from, e.g. PROJ-01-v3 (shown in the workflow). */
  releaseTag: string;
  /** The type-stripped transform DSL runtime (transformRuntime()). */
  runtime: string;
}

const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]).filter((x) => x && typeof x === "object") : []);
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

export const BASE_URL_TOKEN = /__IMP_BASE_URL__\[([A-Za-z0-9._-]{1,128})\]__/g;
export const baseUrlToken = (endpointRef: string) => `__IMP_BASE_URL__[${endpointRef}]__`;

/** A stable UUID-shaped id from a seed, so regenerated files diff cleanly. */
export function stableUuid(seed: string): string {
  const h = createHash("sha1").update(seed).digest("hex");
  const v = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** JSON with object keys sorted (arrays keep their order) and a trailing newline. */
export function stableJson(v: unknown): string {
  const sort = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sort);
    if (x && typeof x === "object") {
      const o: Obj = {};
      for (const k of Object.keys(x as Obj).sort()) o[k] = sort((x as Obj)[k]);
      return o;
    }
    return x;
  };
  return `${JSON.stringify(sort(v), null, 2)}\n`;
}

let runtimeCache: string | null = null;

/**
 * The transform DSL (src/mapping/transform.ts) as plain JavaScript, wrapped
 * so it only exposes compileTransform. It has no imports, so it runs as is in
 * an n8n Code node and behaves exactly like Mapping preview.
 */
export async function transformRuntime(): Promise<string> {
  if (runtimeCache) return runtimeCache;
  const src = await Bun.file(new URL("../mapping/transform.ts", import.meta.url)).text();
  const js = new Bun.Transpiler({ loader: "ts", trimUnusedImports: true }).transformSync(src);
  const body = js.replace(/^export\s+(?=(async\s+)?(function|const|let|class)\b)/gm, "").replace(/^export\s*\{[^}]*\};?\s*$/gm, "");
  runtimeCache = `const { compileTransform } = (() => {\n${body.trim()}\nreturn { compileTransform };\n})();`;
  return runtimeCache;
}

const CRON_NAMES = new Set(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
  "SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]);

/**
 * A plain cron expression: 5 fields (or 6 with seconds) of digits, `*`, `,`,
 * `-`, `/` and month/day names (JAN, MON). Anything else, notably an n8n
 * expression (`={{ … }}`), is refused, because the value is copied into a
 * generated workflow.
 */
export function isCronExpression(v: string): boolean {
  const fields = v.trim().split(/\s+/);
  if (fields.length < 5 || fields.length > 6) return false;
  return fields.every((f) => /^[0-9A-Za-z*,\/-]{1,64}$/.test(f)
    && (f.match(/[A-Za-z]+/g) ?? []).every((w) => CRON_NAMES.has(w.toUpperCase())));
}

function httpMethod(op: unknown, fallback: string): string {
  const m = s(op).trim().toUpperCase();
  return ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(m) ? m : fallback;
}

/** The node URL; `absolute` is true when the resource is a full URL (no per-environment base URL). */
function joinUrl(endpointRef: string, path: unknown): { url: string; absolute: boolean } {
  const p = s(path).trim();
  if (!p) return { url: baseUrlToken(endpointRef), absolute: false };
  if (/^https?:\/\//i.test(p)) return { url: p, absolute: true }; // a full URL documented as the resource
  return { url: `${baseUrlToken(endpointRef)}${p.startsWith("/") ? "" : "/"}${p}`, absolute: false };
}

/** n8n credential type for a documented auth method (generic HTTP auth). */
function credentialType(auth: string): string | null {
  switch (auth) {
    case "none": case "": return null;
    case "basic": return "httpBasicAuth";
    case "oauth2": return "oAuth2Api";
    default: return "httpHeaderAuth"; // api_key, token, saml, mtls: finish in n8n
  }
}

/**
 * Replace every base URL placeholder with the endpoint's documented base URL
 * in envCode (the endpoint's environment override, else its system's base
 * URL). Returns the unresolved endpoint refs; the workflow is changed in place.
 */
export function resolveBaseUrls(workflow: Obj, design: Obj, envCode: string): string[] {
  const base = new Map<string, string>();
  // Environment codes are compared case-insensitively (deploy upper-cases the request's code).
  const env = envCode.trim().toUpperCase();
  for (const sys of arr(design.systems)) {
    for (const ep of arr(sys.endpoints)) {
      const o = arr(ep.env_overrides).find((x) => s(x.environment).toUpperCase() === env && s(x.base_url));
      const b = s(o ? o.base_url : sys.base_url).trim().replace(/\/+$/, "");
      if (b && /^https?:\/\//i.test(b)) base.set(s(ep.stable_id_dotted), b);
    }
  }
  const missing = new Set<string>();
  const fix = (v: unknown): unknown => {
    if (typeof v === "string") {
      return v.replace(BASE_URL_TOKEN, (m, ref: string) => {
        const b = base.get(ref);
        if (!b) { missing.add(ref); return m; }
        return b;
      });
    }
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === "object") {
      for (const k of Object.keys(v as Obj)) (v as Obj)[k] = fix((v as Obj)[k]);
      return v;
    }
    return v;
  };
  for (const n of arr(workflow.nodes)) if (n.parameters) n.parameters = fix(n.parameters);
  return [...missing];
}

export function generateSkeleton(input: SkeletonInput): Skeleton {
  const { design, flowStableId, releaseTag, runtime } = input;
  const warnings: SkeletonWarning[] = [];
  const warn = (code: string, message: string) => warnings.push({ code, message });

  const flow = arr(design.flows).find((f) => s(f.stable_id) === flowStableId);
  if (!flow) throw new ConflictError(`flow ${flowStableId} is not in the design release; publish a new release first`, { code: "flow_not_in_release" });
  const project = s(design.project?.stable_id) || "PROJECT";
  const seed = `${project}/${flowStableId}`;

  const endpoints = new Map<string, { ep: Obj; sys: Obj }>();
  for (const sys of arr(design.systems)) for (const ep of arr(sys.endpoints)) endpoints.set(s(ep.stable_id_dotted), { ep, sys });
  const mappings = new Map(arr(design.mappings).map((m) => [s(m.stable_id), m] as const));
  const flowMaps = arr(flow.mappings)
    .sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
    .map((r) => mappings.get(s(r.mapping)))
    .filter((m): m is Obj => m != null);
  const flowConnRefs = new Set(arr(flow.connections).map((r) => s(r.connection)));

  const direction = s(flow.direction) || "a_to_b";
  if (direction === "bidirectional") warn("generate.direction", "The flow is bidirectional; the skeleton covers A → B only. Add the B → A path in n8n.");
  const sourceRef = direction === "b_to_a" ? s(flow.endpoint_b) : s(flow.endpoint_a);
  const targetRef = direction === "b_to_a" ? s(flow.endpoint_a) : s(flow.endpoint_b);

  // ── Credentials: "n8n:<name>" store locations, most specific first ───────
  const credFor = (epRef: string): string | null => {
    const creds = arr(design.credentials);
    const hits = (pred: (c: Obj) => boolean) => creds.filter(pred).map((c) => /^n8n:\s*(.+)$/i.exec(s(c.store_location).trim())?.[1]?.trim()).filter(Boolean) as string[];
    const order = [
      hits((c) => s(c.endpoint) === epRef && !!s(c.connection) && flowConnRefs.has(s(c.connection))),
      hits((c) => s(c.endpoint) === epRef && !s(c.connection)),
      hits((c) => !s(c.endpoint) && !!s(c.connection) && flowConnRefs.has(s(c.connection))),
    ];
    for (const o of order) if (o.length > 0) return o[0]!;
    return null;
  };

  // ── Retry policy ─────────────────────────────────────────────────────────
  const policy: Obj = design.error_policy ?? {};
  const retryMax = Number(policy.retry_max ?? 0);
  const retry: Obj = {};
  if (Number.isFinite(retryMax) && retryMax > 0) {
    retry.retryOnFail = true;
    retry.maxTries = Math.min(retryMax + 1, 5);
    const wait = Number(policy.retry_base_ms ?? 1000);
    retry.waitBetweenTries = Math.min(Math.max(Number.isFinite(wait) ? wait : 1000, 0), 5000);
    if (retryMax + 1 > 5) warn("generate.retry.capped", `The policy allows ${retryMax} retries; n8n node retries stop at 4 (5 tries).`);
    if (Number.isFinite(wait) && wait > 5000) warn("generate.retry.wait", `The policy waits ${wait} ms between retries; n8n node retries wait at most 5000 ms.`);
    const backoff = s(policy.retry_backoff);
    if (backoff && backoff !== "fixed") warn("generate.retry.backoff", `The policy uses ${backoff} backoff; n8n node retries wait a fixed time. Add a Wait loop if the backoff matters.`);
  }
  const partial = s(policy.partial_failure) || "halt";

  // ── Nodes ────────────────────────────────────────────────────────────────
  const nodes: Obj[] = [];
  const connections: Obj = {};
  const link = (from: string, to: string) => {
    const c = (connections[from] ??= { main: [[]] });
    c.main[0].push({ node: to, type: "main", index: 0 });
  };
  const usedNames = new Set<string>();
  const uniqueName = (n: string) => {
    let name = n.slice(0, 120);
    for (let i = 2; usedNames.has(name); i++) name = `${n.slice(0, 115)} (${i})`;
    usedNames.add(name);
    return name;
  };
  const addNode = (role: string, name: string, type: string, typeVersion: number, parameters: Obj, x: number, y: number, extra: Obj = {}): string => {
    const n = uniqueName(name);
    nodes.push({ id: stableUuid(`${seed}/${role}`), name: n, type, typeVersion, position: [x, y], parameters, ...extra });
    return n;
  };

  const httpNode = (role: string, label: string, epRef: string, fallbackMethod: string, withBody: boolean, x: number, y: number): string => {
    const hit = endpoints.get(epRef);
    if (!hit) {
      warn("generate.endpoint.missing", `Endpoint ${epRef || "(none)"} is not in the design release; a placeholder node was added.`);
      return addNode(role, `${label} (endpoint missing)`, "n8n-nodes-base.noOp", 1, {}, x, y);
    }
    const { ep, sys } = hit;
    const mech = s(ep.mechanism);
    const title = `${label}: ${s(sys.name) || s(sys.stable_id)} ${s(ep.name) || epRef}`.trim();
    if (mech && !["rest", "graphql", "soap", "webhook"].includes(mech)) {
      warn("generate.mechanism", `Endpoint ${epRef} uses ${mech}; replace the placeholder node "${title}" with the matching n8n node.`);
      return addNode(role, `${title} (${mech}: replace)`, "n8n-nodes-base.noOp", 1, {}, x, y, { notes: `IMP endpoint ${epRef}, mechanism ${mech}` });
    }
    const method = httpMethod(ep.operation, fallbackMethod);
    const target = joinUrl(epRef, ep.path_or_resource);
    if (target.absolute) {
      warn("generate.url.absolute", `Endpoint ${epRef} documents a full URL as its path, so node "${title}" calls the same address in every environment; document a relative path and the system's base URL instead if it differs per environment.`);
    }
    const params: Obj = { method, url: target.url, options: {} };
    if (withBody && method !== "GET" && method !== "HEAD" && method !== "DELETE") {
      params.sendBody = true;
      params.specifyBody = "json";
      params.jsonBody = "={{ JSON.stringify($json) }}";
    }
    const auth = s(ep.auth_method_override) || s(sys.auth_method);
    const type = credentialType(auth);
    const extra: Obj = { ...retry, notes: `IMP endpoint ${epRef}` };
    if (type) {
      params.authentication = "genericCredentialType";
      params.genericAuthType = type;
      const name = credFor(epRef);
      if (name) extra.credentials = { [type]: { name } };
      else warn("generate.credential", `No credential location "n8n:<name>" is documented for ${epRef} (${auth}); pick the credential in n8n and document it in IMP.`);
      if (["saml", "mtls"].includes(auth)) warn("generate.auth", `Endpoint ${epRef} uses ${auth}; check the authentication of "${title}" in n8n.`);
    }
    if (mech === "soap" || mech === "graphql") warn("generate.mechanism", `Endpoint ${epRef} uses ${mech}; finish the request body of "${title}" in n8n.`);
    return addNode(role, title, "n8n-nodes-base.httpRequest", 4.2, params, x, y, extra);
  };

  // Trigger
  const trig = s(flow.trigger_type);
  const rawCron = s(flow.trigger_cron).trim().replace(/\s+/g, " ");
  const cron = rawCron && isCronExpression(rawCron) ? rawCron : "";
  let trigger: string;
  if (trig === "schedule" || trig === "poll") {
    if (rawCron && !cron) warn("generate.trigger.cron", `The flow's cron is not a plain cron expression and was left out; the Schedule Trigger runs daily until one is set.`);
    else if (!cron) warn("generate.trigger.cron", `The flow has no cron; the Schedule Trigger runs daily until one is set.`);
    trigger = addNode("trigger", trig === "poll" ? "Poll schedule" : "Schedule", "n8n-nodes-base.scheduleTrigger", 1.2,
      { rule: { interval: [cron ? { field: "cronExpression", expression: cron } : { field: "days" }] } }, 0, 0);
  } else if (trig === "webhook") {
    const tEp = endpoints.get(s(flow.trigger_endpoint))?.ep;
    const path = `${project}-${flowStableId}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    trigger = addNode("trigger", "Webhook", "n8n-nodes-base.webhook", 2,
      { httpMethod: httpMethod(tEp?.operation, "POST"), path, responseMode: "onReceived", options: {} }, 0, 0,
      { webhookId: stableUuid(`${seed}/webhook`), notes: `IMP trigger endpoint ${s(flow.trigger_endpoint)}` });
    if (tEp && s(tEp.idempotency_key_jsonpath)) {
      warn("generate.idempotency", `Deduplicate on ${s(tEp.idempotency_key_jsonpath)} (documented idempotency key); the skeleton does not.`);
    }
  } else {
    if (trig !== "on_demand") warn("generate.trigger.type", `Unknown trigger type "${trig}"; a Manual Trigger was added.`);
    trigger = addNode("trigger", "Run manually", "n8n-nodes-base.manualTrigger", 1, {}, 0, 0);
  }

  // Source
  let upstream = trigger;
  if (trig !== "webhook") {
    const src = httpNode("source", "Read", sourceRef, "GET", false, 240, 0);
    link(trigger, src);
    upstream = src;
  }

  // Mappings
  if (flowMaps.length === 0) warn("generate.mapping.none", "The flow has no mappings; records pass to the target unchanged.");
  const chains = flowMaps.length > 0 ? flowMaps : [null];
  chains.forEach((m, i) => {
    const y = i * 200;
    let prev = upstream;
    if (m) {
      const id = s(m.stable_id);
      const meta = {
        id: 0, entity: s(m.entity) || id,
        unmapped_field_policy: ["ignore", "store", "error"].includes(s(m.unmapped_field_policy)) ? s(m.unmapped_field_policy) : "ignore",
        enum_lookups_json: m.enum_lookups_json ?? null,
      };
      const rules = arr(m.field_rules)
        .sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
        .map((r) => ({
          source_field: s(r.source_field), source_type: r.source_type ?? null, target_field: s(r.target_field),
          target_type: r.target_type ?? null, transform: s(r.transform) || "copy", transform_args: r.transform_args ?? null,
          required: r.required === true, default_if_empty: r.default_if_empty ?? null,
        }));
      const code = mappingCode(id, releaseTag, meta, rules, runtime, partial);
      const node = addNode(`map/${id}`, `Map ${id}${m.entity ? ` (${s(m.entity)})` : ""}`, "n8n-nodes-base.code", 2,
        { mode: "runOnceForAllItems", language: "javaScript", jsCode: code }, 480, y, { notes: `IMP mapping ${id}` });
      link(prev, node);
      prev = node;
    }
    const tRef = (m && s(m.target_endpoint)) || targetRef;
    const tgt = httpNode(`target/${i}`, "Write", tRef, "POST", true, 720, y);
    link(prev, tgt);
  });

  // Notes for the developer
  const noteLines = [
    `## Generated by IMP from ${releaseTag}`,
    `Flow ${flowStableId} ${s(flow.name)}.`,
    "Base URLs are filled in per environment when IMP deploys this workflow.",
    ...(warnings.length ? ["", "**To finish:**", ...warnings.map((w) => `- ${w.message}`)] : []),
  ];
  addNode("note", "IMP notes", "n8n-nodes-base.stickyNote", 1, { content: noteLines.join("\n"), height: 320, width: 480 }, 0, -380);

  const workflow = {
    name: `${project} ${flowStableId} ${s(flow.name)}`.trim().slice(0, 128),
    nodes,
    connections,
    settings: { executionOrder: "v1" },
    meta: { imp: { generatorVersion: GENERATOR_VERSION, project, flow: flowStableId, release: releaseTag } },
  };

  // ── Error workflow ───────────────────────────────────────────────────────
  const eNodes: Obj[] = [];
  const eSeed = `${seed}/error`;
  const target = s(policy.notification_target) || "the integration's support contact";
  eNodes.push({ id: stableUuid(`${eSeed}/trigger`), name: "Error Trigger", type: "n8n-nodes-base.errorTrigger", typeVersion: 1, position: [0, 0], parameters: {} });
  eNodes.push({
    id: stableUuid(`${eSeed}/format`), name: "Format error", type: "n8n-nodes-base.code", typeVersion: 2, position: [240, 0],
    parameters: {
      mode: "runOnceForAllItems", language: "javaScript",
      jsCode: [
        `// Generated by IMP from ${releaseTag}: error handling for ${flowStableId}.`,
        "return $input.all().map((item) => {",
        "  const e = item.json.execution ?? {};",
        "  return { json: {",
        `    flow: ${JSON.stringify(flowStableId)},`,
        "    workflow: item.json.workflow?.name ?? null,",
        "    executionId: e.id ?? null,",
        "    url: e.url ?? null,",
        "    lastNode: e.lastNodeExecuted ?? null,",
        "    message: e.error?.message ?? null,",
        "  } };",
        "});",
      ].join("\n"),
    },
  });
  eNodes.push({ id: stableUuid(`${eSeed}/notify`), name: `Notify ${target}`.slice(0, 120), type: "n8n-nodes-base.noOp", typeVersion: 1, position: [480, 0], parameters: {}, notes: "Replace with the alerting node (e-mail, chat, ticket)." });
  const policyNote = [
    `## Error handling for ${flowStableId} (${releaseTag})`,
    `- Notify: ${target}`,
    `- Alert threshold: ${s(policy.alert_threshold) || "not documented"}`,
    `- Partial failure: ${partial}`,
    `- Dead letter: ${policy.dead_letter_enabled === true ? "enabled; store failed records (n8n has no built-in dead-letter queue)" : "not enabled"}`,
  ];
  eNodes.push({ id: stableUuid(`${eSeed}/note`), name: "IMP notes", type: "n8n-nodes-base.stickyNote", typeVersion: 1, position: [0, -300], parameters: { content: policyNote.join("\n"), height: 240, width: 480 } });
  const errorWorkflow = {
    name: `${project} ${flowStableId} errors`.slice(0, 128),
    nodes: eNodes,
    connections: {
      "Error Trigger": { main: [[{ node: "Format error", type: "main", index: 0 }]] },
      "Format error": { main: [[{ node: eNodes[2]!.name, type: "main", index: 0 }]] },
    },
    settings: { executionOrder: "v1" },
    meta: { imp: { generatorVersion: GENERATOR_VERSION, project, flow: flowStableId, release: releaseTag, role: "error" } },
  };

  return { workflow, errorWorkflow, warnings };
}

function mappingCode(id: string, releaseTag: string, meta: Obj, rules: Obj[], runtime: string, partial: string): string {
  return [
    `// Generated by IMP from ${releaseTag}: mapping ${id}.`,
    "// The field rules below are the design; change them in IMP, release and",
    "// generate again rather than editing them here. The runtime is IMP's",
    "// transform DSL, the same code as Mapping preview.",
    `const IMP_MAPPING = ${JSON.stringify(meta, null, 2)};`,
    `const IMP_RULES = ${JSON.stringify(rules, null, 2)};`,
    `const IMP_PARTIAL_FAILURE = ${JSON.stringify(partial)};`,
    "",
    runtime,
    "",
    "const transform = compileTransform(IMP_MAPPING, IMP_RULES);",
    "const out = [];",
    "const failures = [];",
    "for (const item of $input.all()) {",
    "  const r = transform.apply(item.json ?? {});",
    "  if (r.ok) out.push({ json: r.out });",
    "  else failures.push(r.errors.join('; '));",
    "}",
    "if (failures.length > 0 && IMP_PARTIAL_FAILURE !== 'continue') {",
    `  throw new Error(\`${id}: \${failures.length} record(s) failed: \${failures.slice(0, 5).join(' | ')}\`);`,
    "}",
    "return out;",
  ].join("\n");
}
