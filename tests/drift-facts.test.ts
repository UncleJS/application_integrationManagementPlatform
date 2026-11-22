// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Drift check, Phase 3: pure unit tests of the n8n fact extraction
// (src/adapters/driftFacts.ts) and the comparison (src/drift/compare.ts).
import { describe, test, expect } from "bun:test";
import { hostOf, n8nDriftFacts } from "../src/adapters/driftFacts.ts";
import { compareFlow, normalizeCron } from "../src/drift/compare.ts";
import { ciVerdict, type DriftItem, type DriftSummary } from "../src/drift/run.ts";

describe("hostOf", () => {
  test("hosts, static prefixes, expressions and junk", () => {
    expect(hostOf("https://API.Example.com:8443/v1")).toEqual({ host: "api.example.com" });
    expect(hostOf("db.internal")).toEqual({ host: "db.internal" });
    expect(hostOf("=https://api.x.test/{{ $json.id }}")).toEqual({ host: "api.x.test" });
    expect(hostOf("={{ $json.url }}")).toEqual({ reason: "expression" });
    expect(hostOf("not a host!")).toEqual({ reason: "invalid" });
    expect(hostOf("")).toBeNull();
  });
  test("expression mode with static text still names the host; relative paths name none", () => {
    expect(hostOf("=https://evil.example.com")).toEqual({ host: "evil.example.com" });
    expect(hostOf("=https://{{ $json.host }}/x")).toEqual({ reason: "expression" });
    expect(hostOf("=https://api.{{ $json.tld }}")).toEqual({ reason: "expression" });
    expect(hostOf("/api/items")).toEqual({ reason: "invalid" });
  });
});

describe("ciVerdict", () => {
  const item = (o: Partial<DriftItem>): DriftItem => ({
    implementation_id: 1, flow_id: 1, flow_stable_id: "FLOW-01", flow_name: "f", environment: "DEV",
    workflow_id: "w", workflow_name: null, workflow_url: null, status: "in_sync", error_count: 0, warning_count: 0,
    info_count: 0, findings: [], message: null, release_version: 1, stale: false, checked_at_UTC: null,
    checked_via: "sync", checked_by_name: null, ...o,
  });
  const sum = (items: DriftItem[], status: DriftSummary["status"], extra: Partial<DriftSummary> = {}): DriftSummary => ({
    release: { id: 1, version: 1, tag: "P-v1", released_UTC: "2026-11-23T00:00:00Z" }, status,
    counts: { error: 0, warning: items.reduce((n, i) => n + i.warning_count, 0), info: 0 }, items, truncated: false, ...extra,
  });
  test("failOn=error: warnings pass, an unreadable or unchecked link next to a warning still fails", () => {
    const warn = item({ status: "drift", warning_count: 1 });
    expect(ciVerdict(sum([warn], "drift"), "error")).toBe(true);
    expect(ciVerdict(sum([warn], "drift"), "drift")).toBe(false);
    expect(ciVerdict(sum([warn, item({ implementation_id: 2, status: "error" })], "drift"), "error")).toBe(false);
    expect(ciVerdict(sum([warn, item({ implementation_id: 2, status: "unchecked", release_version: null })], "drift"), "error")).toBe(false);
    expect(ciVerdict(sum([warn, item({ implementation_id: 2, stale: true })], "drift"), "error")).toBe(false);
    expect(ciVerdict(sum([item({})], "in_sync", { truncated: true }), "error")).toBe(false);
    expect(ciVerdict(sum([item({})], "in_sync", { release: null }), "error")).toBe(false);
  });
});

describe("n8nDriftFacts", () => {
  const wf = {
    id: 9, name: "W", active: true, versionId: "v1",
    nodes: [
      { name: "Every hour", type: "n8n-nodes-base.scheduleTrigger", parameters: { rule: { interval: [{ field: "cronExpression", expression: "0 0 * * * *" }] } } },
      { name: "Hook", type: "n8n-nodes-base.webhook", parameters: { httpMethod: "POST", path: "abc" } },
      { name: "Call", type: "n8n-nodes-base.httpRequest", parameters: { url: "https://billing.example.test/x" }, credentials: { httpHeaderAuth: { id: "3", name: "Billing key" } } },
      { name: "Off", type: "n8n-nodes-base.httpRequest", disabled: true, parameters: { url: "https://disabled.example.test" } },
      { name: "Dyn", type: "n8n-nodes-base.httpRequest", parameters: { url: "={{ $json.next }}" } },
      { name: "Set", type: "n8n-nodes-base.set", parameters: { assignments: { assignments: [{ name: "externalId", value: "={{ $json.id }}" }] } } },
      { name: "Code", type: "n8n-nodes-base.code", parameters: { jsCode: "return items.map(i => ({ json: { fullName: i.json.name } }))" } },
      { name: "Note", type: "n8n-nodes-base.stickyNote", parameters: { content: "https://sticky.example.test" } },
    ],
  };
  const f = n8nDriftFacts(wf);

  test("triggers", () => {
    expect(f.triggers.map((t) => [t.kind, t.nodeName])).toEqual([["schedule", "Every hour"], ["webhook", "Hook"]]);
    expect(f.triggers[0]!.cron).toBe("0 0 * * * *");
    expect(f.triggers[1]!.webhookMethod).toBe("POST");
  });

  test("hosts skip disabled nodes and sticky notes; expressions are unresolved", () => {
    expect(f.hosts.map((h) => h.host)).toEqual(["billing.example.test"]);
    expect(f.hosts[0]!.source).toBe("url");
    expect(f.unresolvedUrls).toEqual([{ nodeName: "Dyn", reason: "expression" }]);
  });

  test("credentials, field names and tokens; no secret values kept", () => {
    expect(f.credentials).toEqual([{ type: "httpHeaderAuth", id: "3", name: "Billing key", nodeName: "Call" }]);
    expect(f.fieldNames).toContain("externalId");
    expect(f.textTokens).toContain("fullname");
    expect(f.workflowId).toBe("9");
  });
});

describe("compareFlow", () => {
  const design = {
    systems: [
      { stable_id: "SYS-01", name: "CRM", base_url: "https://crm.example.test", endpoints: [{ stable_id_dotted: "SYS-01.EP-01" }] },
      { stable_id: "SYS-02", name: "Billing", base_url: "https://billing.example.test", endpoints: [{ stable_id_dotted: "SYS-02.EP-01" }] },
    ],
    connections: [{ stable_id: "CON-01", source_endpoint: "SYS-01.EP-01", dest_endpoint: "SYS-02.EP-01", dest_host: "billing.example.test" }],
    mappings: [{ stable_id: "MAP-01", source_endpoint: "SYS-01.EP-01", target_endpoint: "SYS-02.EP-01", field_rules: [{ target_field: "externalId" }, { target_field: "$.customer.email" }] }],
    credentials: [{ endpoint: "SYS-02.EP-01", secret_type: "api_key", store_location: "n8n:Billing key" }],
    flows: [{ stable_id: "FLW-01", trigger_type: "schedule", trigger_cron: "0 * * * *", connections: [{ connection: "CON-01" }], mappings: [{ mapping: "MAP-01" }] }],
  };
  const facts = (over: Partial<ReturnType<typeof n8nDriftFacts>> = {}) => ({
    workflowId: "1", name: "W", active: true, versionId: "v1",
    triggers: [{ kind: "schedule" as const, nodeName: "T", nodeType: "x", cron: "0 0 * * * *", intervalText: null, webhookMethod: null }],
    hosts: [{ host: "crm.example.test", nodeName: "A", nodeType: "x", source: "url" as const }, { host: "billing.example.test", nodeName: "B", nodeType: "x", source: "url" as const }],
    unresolvedUrls: [], credentials: [{ type: "httpHeaderAuth", id: "3", name: "Billing key", nodeName: "B" }],
    fieldNames: ["externalId"], textTokens: ["email"], ...over,
  });
  const rules = (r: ReturnType<typeof compareFlow>) => r.findings.map((x) => `${x.severity}:${x.rule}`);

  test("normalizeCron drops a zero seconds field", () => {
    expect(normalizeCron(" 0  0 * * * * ")).toBe("0 * * * *");
    expect(normalizeCron("5 0 * * * *")).toBe("5 0 * * * *");
  });

  test("matching workflow is in sync", () => {
    const r = compareFlow(design, "FLW-01", "DEV", facts());
    expect(r.status).toBe("in_sync");
    expect(r.findings).toEqual([]);
  });

  test("undocumented host is an error (exit criterion)", () => {
    const r = compareFlow(design, "FLW-01", "DEV", facts({ hosts: [...facts().hosts, { host: "evil.example.test", nodeName: "X", nodeType: "x", source: "url" }] }));
    expect(r.status).toBe("drift");
    expect(rules(r)).toEqual(["error:drift.host.undocumented"]);
    expect(r.findings[0]!.message).toContain("evil.example.test");
  });

  test("wrong trigger, cron mismatch, credentials, mapping fields, version pin", () => {
    expect(rules(compareFlow(design, "FLW-01", "DEV", facts({ triggers: [{ kind: "webhook", nodeName: "H", nodeType: "x", cron: null, intervalText: null, webhookMethod: "POST" }] }))))
      .toEqual(["error:drift.trigger.type"]);
    expect(rules(compareFlow(design, "FLW-01", "DEV", facts({ triggers: [{ kind: "schedule", nodeName: "T", nodeType: "x", cron: "*/5 * * * *", intervalText: null, webhookMethod: null }] }))))
      .toEqual(["warning:drift.trigger.schedule"]);
    expect(rules(compareFlow(design, "FLW-01", "DEV", facts({ credentials: [{ type: "httpBasicAuth", id: "4", name: "Other", nodeName: "B" }] }))))
      .toEqual(["warning:drift.credential.undocumented", "info:drift.credential.unused"]);
    expect(rules(compareFlow(design, "FLW-01", "DEV", facts({ fieldNames: [], textTokens: [] }))))
      .toEqual(["warning:drift.mapping.field"]);
    expect(rules(compareFlow(design, "FLW-01", "DEV", facts(), { versionId: "v0", workflowId: "1" })))
      .toEqual(["info:drift.workflow.changed"]);
    expect(rules(compareFlow(design, "FLW-99", "DEV", facts()))).toEqual(["warning:drift.flow.not_in_release"]);
  });

  test("an unused system is only a note", () => {
    const r = compareFlow(design, "FLW-01", "DEV", facts({ hosts: [facts().hosts[1]!] }));
    expect(r.status).toBe("in_sync");
    expect(rules(r)).toEqual(["info:drift.host.unused"]);
  });
});
