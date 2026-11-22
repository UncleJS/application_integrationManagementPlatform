// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Drift check (Phase 3): compare what a design release says about one flow in
// one environment with the drift facts of the workflow that implements it.
// Pure: no network, no database. The design side is the release's stored
// design.json (the export model of src/api/export/serialize.ts); the engine
// side is DriftFacts (src/adapters/driftFacts.ts for n8n).
import { hostOf } from "../adapters/driftFacts.ts";
import type { DriftFacts } from "../adapters/types.ts";

export type DriftSeverity = "error" | "warning" | "info";
export type DriftStatus = "in_sync" | "drift" | "error" | "no_release";

export interface DriftFinding {
  severity: DriftSeverity;
  rule: string;
  message: string;
  /** Design entity the finding is about (flow, system, mapping, credential …), when there is one. */
  entityRef: string | null;
  /** Workflow node the finding is about, when there is one. */
  nodeName: string | null;
}

export interface DriftReport {
  status: DriftStatus;
  findings: DriftFinding[];
  counts: { error: number; warning: number; info: number };
}

/** The release manifest's entry for this flow and environment (release.json workflows[]). */
export interface ReleasePin { versionId: string | null; workflowId: string | null }

type Obj = Record<string, any>;

const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]).filter((x) => x && typeof x === "object") : []);
const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

function addHost(set: Map<string, string>, raw: unknown, label: string): void {
  const v = s(raw).trim();
  if (!v) return;
  // Connection hosts may be lists ("a.example.com, b.example.com").
  for (const part of v.split(/[\s,;]+/)) {
    const h = hostOf(part);
    if (h && "host" in h && !set.has(h.host)) set.set(h.host, label);
  }
}

/** Five-field cron, whitespace collapsed; a leading seconds field of "0" is dropped. */
export function normalizeCron(c: string): string {
  const parts = c.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 6 && parts[0] === "0") parts.shift();
  return parts.join(" ");
}

/** Last path segment of a target field ("$.customer.email" → "email", "items[].sku" → "sku"). */
function leafField(f: string): string {
  const parts = f.replace(/\[[^\]]*\]/g, "").split(/[.\/]/).map((p) => p.trim()).filter((p) => p && p !== "$");
  return (parts[parts.length - 1] ?? f).toLowerCase();
}

const TRIGGER_OK: Record<string, DriftFacts["triggers"][number]["kind"][]> = {
  schedule: ["schedule"],
  poll: ["poll", "schedule"],
  webhook: ["webhook", "other"],
  on_demand: ["manual", "sub_workflow", "webhook"],
};

export function compareFlow(
  design: Obj, flowStableId: string, envCode: string, facts: DriftFacts, pin: ReleasePin | null = null,
): DriftReport {
  const findings: DriftFinding[] = [];
  const add = (severity: DriftSeverity, rule: string, message: string, entityRef: string | null = null, nodeName: string | null = null) =>
    findings.push({ severity, rule, message: message.slice(0, 500), entityRef, nodeName });

  const flow = arr(design.flows).find((f) => s(f.stable_id) === flowStableId);
  if (!flow) {
    add("warning", "drift.flow.not_in_release", `Flow ${flowStableId} is not in this design release; release the design again to compare it.`, flowStableId);
    return finish(findings);
  }

  // ── Workflow state ───────────────────────────────────────────────────────
  if (facts.active === false) add("info", "drift.workflow.inactive", `Workflow "${facts.name}" is not active in the engine.`, flowStableId);
  if (pin && pin.versionId && facts.versionId && pin.versionId !== facts.versionId) {
    add("info", "drift.workflow.changed", `Workflow "${facts.name}" was changed after this design release was made.`, flowStableId);
  }

  // ── Trigger ──────────────────────────────────────────────────────────────
  const designTrigger = s(flow.trigger_type);
  const triggers = facts.triggers;
  const ok = TRIGGER_OK[designTrigger] ?? [];
  const matching = triggers.filter((t) => ok.includes(t.kind));
  if (triggers.length === 0) {
    add("error", "drift.trigger.type", `The design says trigger "${designTrigger}", but the workflow has no trigger node.`, flowStableId);
  } else if (matching.length === 0) {
    const kinds = [...new Set(triggers.map((t) => t.kind))].join(", ");
    add("error", "drift.trigger.type", `The design says trigger "${designTrigger}", but the workflow is triggered by: ${kinds}.`, flowStableId, triggers[0]!.nodeName);
  } else {
    for (const t of triggers) {
      if (ok.includes(t.kind) || t.kind === "manual") continue;
      add("info", "drift.trigger.type", `Extra ${t.kind} trigger "${t.nodeName}" besides the documented "${designTrigger}" trigger.`, flowStableId, t.nodeName);
    }
  }
  const designCron = s(flow.trigger_cron).trim();
  if (designCron && (designTrigger === "schedule" || designTrigger === "poll")) {
    const sched = matching.filter((t) => t.kind === "schedule" || t.kind === "poll");
    const withCron = sched.filter((t) => t.cron);
    if (withCron.length > 0) {
      if (!withCron.some((t) => normalizeCron(t.cron!) === normalizeCron(designCron))) {
        const t = withCron[0]!;
        add("warning", "drift.trigger.schedule", `The design schedule is "${designCron}", the workflow runs on "${t.cron}".`, flowStableId, t.nodeName);
      }
    } else if (sched.length > 0) {
      const t = sched[0]!;
      add("info", "drift.trigger.schedule",
        `The design schedule is "${designCron}"; the workflow uses "${t.intervalText ?? "an interval"}", which cannot be compared as cron.`, flowStableId, t.nodeName);
    }
  }

  // ── Endpoints, systems and hosts the design documents for this flow ──────
  const endpointSystem = new Map<string, Obj>();
  const endpointRow = new Map<string, Obj>();
  for (const sys of arr(design.systems)) {
    for (const ep of arr(sys.endpoints)) {
      endpointSystem.set(s(ep.stable_id_dotted), sys);
      endpointRow.set(s(ep.stable_id_dotted), ep);
    }
  }
  const connections = new Map(arr(design.connections).map((c) => [s(c.stable_id), c] as const));
  const mappings = new Map(arr(design.mappings).map((m) => [s(m.stable_id), m] as const));
  const flowConns = arr(flow.connections).map((r) => connections.get(s(r.connection))).filter((c): c is Obj => c != null);
  const flowMaps = arr(flow.mappings).map((r) => mappings.get(s(r.mapping))).filter((m): m is Obj => m != null);

  const flowEndpoints = new Set<string>();
  for (const e of [flow.endpoint_a, flow.endpoint_b, flow.trigger_endpoint]) if (s(e)) flowEndpoints.add(s(e));
  for (const c of flowConns) for (const e of [c.source_endpoint, c.dest_endpoint]) if (s(e)) flowEndpoints.add(s(e));
  for (const m of flowMaps) for (const e of [m.source_endpoint, m.target_endpoint]) if (s(e)) flowEndpoints.add(s(e));

  const documented = new Map<string, string>(); // host → label
  const systemHosts = new Map<string, { label: string; hosts: Set<string> }>();
  const forEnv = (o: Obj) => o.environment == null || s(o.environment) === envCode;
  for (const epRef of flowEndpoints) {
    const sys = endpointSystem.get(epRef);
    const ep = endpointRow.get(epRef);
    if (!sys || !ep) continue;
    const label = `${s(sys.stable_id)} ${s(sys.name)}`.trim();
    const local = new Map<string, string>();
    const override = arr(ep.env_overrides).find((o) => s(o.environment) === envCode && s(o.base_url));
    addHost(local, override ? override.base_url : sys.base_url, label);
    addHost(local, sys.hostname, label);
    addHost(local, sys.ip_address, label);
    for (const c of arr(ep.connectivity).filter(forEnv)) addHost(local, c.fqdn, label);
    for (const [h, l] of local) if (!documented.has(h)) documented.set(h, l);
    const entry = systemHosts.get(s(sys.stable_id)) ?? { label, hosts: new Set<string>() };
    for (const h of local.keys()) entry.hosts.add(h);
    systemHosts.set(s(sys.stable_id), entry);
  }
  for (const c of flowConns) {
    const label = `connection ${s(c.stable_id)}`;
    const o = arr(c.env_overrides).find((x) => s(x.environment) === envCode) ?? {};
    addHost(documented, s(o.dest_host) || c.dest_host, label);
    addHost(documented, s(o.source_host) || c.source_host, label);
    addHost(documented, s(o.dest_ip) || c.dest_ip, label);
  }
  // Proxies and gateways documented on the flow, its connections or endpoints.
  const flowConnRefs = new Set(flowConns.map((c) => s(c.stable_id)));
  for (const p of arr(design.path_intermediaries)) {
    const hit = arr(p.targets).some((t) =>
      (t.type === "flow" && s(t.ref) === flowStableId)
      || (t.type === "connection" && flowConnRefs.has(s(t.ref)))
      || (t.type === "endpoint" && flowEndpoints.has(s(t.ref))));
    if (hit) addHost(documented, p.host, `${s(p.role) || "path"} ${s(p.component)}`.trim());
  }

  // ── Hosts the workflow calls ─────────────────────────────────────────────
  const called = new Set<string>();
  for (const h of facts.hosts) {
    if (called.has(h.host)) continue;
    called.add(h.host);
    if (!documented.has(h.host)) {
      const nodes = facts.hosts.filter((x) => x.host === h.host).map((x) => `"${x.nodeName}"`).join(", ");
      add("error", "drift.host.undocumented",
        `The workflow calls ${h.host} (node ${nodes}), which the design does not document for flow ${flowStableId} in ${envCode}.`, flowStableId, h.nodeName);
    }
  }
  for (const u of facts.unresolvedUrls) {
    add("info", "drift.host.unresolved",
      u.reason === "expression"
        ? `Node "${u.nodeName}" builds its host from an expression; it cannot be checked.`
        : `Node "${u.nodeName}" has a host value that is not a valid host name.`, flowStableId, u.nodeName);
  }
  const triggerSystem = s(flow.trigger_endpoint) ? s(endpointSystem.get(s(flow.trigger_endpoint))?.stable_id) : "";
  for (const [sysId, entry] of systemHosts) {
    if (entry.hosts.size === 0) continue;
    if (designTrigger === "webhook" && sysId === triggerSystem) continue; // it calls us
    if (![...entry.hosts].some((h) => called.has(h))) {
      add("info", "drift.host.unused", `System ${entry.label} (${[...entry.hosts].join(", ")}) is documented for this flow but the workflow does not call it.`, sysId);
    }
  }

  // ── Credentials: store_location "n8n:<name or id>" documents an n8n credential ─
  const documentedCreds: { ref: string; key: string; label: string }[] = [];
  for (const c of arr(design.credentials)) {
    const onFlow = (s(c.connection) && flowConnRefs.has(s(c.connection))) || (s(c.endpoint) && flowEndpoints.has(s(c.endpoint)));
    if (!onFlow) continue;
    const o = arr(c.env_overrides).find((x) => s(x.environment) === envCode && s(x.store_location));
    const loc = s(o ? o.store_location : c.store_location).trim();
    const m = /^n8n:\s*(.+)$/i.exec(loc);
    if (m) documentedCreds.push({ ref: `${s(c.secret_type)}: ${s(c.store_location)}`, key: m[1]!.trim().toLowerCase(), label: m[1]!.trim() });
  }
  const usedKeys = new Set<string>();
  const seenCred = new Set<string>();
  for (const c of facts.credentials) {
    const keys = [c.name, c.id].filter((k): k is string => !!k).map((k) => k.toLowerCase());
    const id = `${c.type}\u0000${c.id ?? c.name ?? ""}`;
    const hit = documentedCreds.find((d) => keys.includes(d.key));
    if (hit) { usedKeys.add(hit.key); continue; }
    if (seenCred.has(id)) continue;
    seenCred.add(id);
    add("warning", "drift.credential.undocumented",
      `The workflow uses ${c.type} credential "${c.name ?? c.id ?? "?"}" (node "${c.nodeName}"), which is not documented on this flow's endpoints or connections `
      + `(document it as a credential location with store location "n8n:${c.name ?? c.id ?? ""}").`, flowStableId, c.nodeName);
  }
  for (const d of documentedCreds) {
    if (!usedKeys.has(d.key)) add("info", "drift.credential.unused", `Documented n8n credential "${d.label}" is not used by the workflow.`, d.ref);
  }

  // ── Mappings: every target field should appear in the workflow ───────────
  const fieldSet = new Set(facts.fieldNames.map((f) => f.toLowerCase()));
  const tokenSet = new Set(facts.textTokens);
  for (const m of flowMaps) {
    const missing: string[] = [];
    for (const r of arr(m.field_rules)) {
      const tf = s(r.target_field).trim();
      if (!tf) continue;
      const leaf = leafField(tf);
      if (fieldSet.has(tf.toLowerCase()) || fieldSet.has(leaf) || tokenSet.has(leaf)) continue;
      missing.push(tf);
    }
    if (missing.length > 0) {
      // Past the token cap a field may just not have been collected: a note, not drift.
      add(facts.tokensTruncated ? "info" : "warning", "drift.mapping.field",
        `Mapping ${s(m.stable_id)}: target field(s) ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""} do not appear in the workflow${facts.tokensTruncated ? " (the workflow is too large to check every field)" : ""}.`, s(m.stable_id));
    }
  }

  return finish(findings);
}

function finish(findings: DriftFinding[]): DriftReport {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const order: Record<DriftSeverity, number> = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { status: counts.error + counts.warning > 0 ? "drift" : "in_sync", findings, counts };
}
