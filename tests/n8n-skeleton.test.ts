// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Generate, Phase 4: pure unit tests of the n8n skeleton generator
// (src/generate/n8nSkeleton.ts). The end-to-end contract (drift in_sync,
// Code node = mapping preview) is in tests/generate-deploy.test.ts.
import { describe, test, expect } from "bun:test";
import { generateSkeleton, resolveBaseUrls, stableJson, stableUuid, transformRuntime } from "../src/generate/n8nSkeleton.ts";
import { n8nDriftFacts } from "../src/adapters/driftFacts.ts";
import { compareFlow } from "../src/drift/compare.ts";
import { findSecretLikeValues } from "../src/adapters/workflowExport.ts";

const design = (flow: Record<string, unknown> = {}, policy: Record<string, unknown> = {}): any => ({
  project: { stable_id: "PROJ-01" },
  systems: [
    { stable_id: "SYS-01", name: "CRM", base_url: "https://crm.example.test", auth_method: "api_key",
      endpoints: [{ stable_id_dotted: "SYS-01.EP-01", name: "Customers", mechanism: "rest", operation: "GET", path_or_resource: "/customers",
        env_overrides: [{ environment: "PROD", base_url: "https://crm-prod.example.test/" }] }] },
    { stable_id: "SYS-02", name: "Billing", base_url: "https://billing.example.test", auth_method: "basic",
      endpoints: [
        { stable_id_dotted: "SYS-02.EP-01", name: "Upsert", mechanism: "rest", operation: "PUT", path_or_resource: "customers" },
        { stable_id_dotted: "SYS-02.EP-02", name: "Feed", mechanism: "sftp", path_or_resource: "/in" },
      ] },
  ],
  credentials: [{ endpoint: "SYS-02.EP-01", store_location: "n8n: Billing basic" }],
  mappings: [{ stable_id: "MAP-01", entity: "Customer", target_endpoint: "SYS-02.EP-01",
    field_rules: [{ ordinal: 1, source_field: "id", target_field: "externalId", transform: "copy", required: true }] }],
  error_policy: { retry_max: 2, retry_base_ms: 2000, retry_backoff: "fixed", partial_failure: "halt", ...policy },
  flows: [{ stable_id: "FLOW-01", name: "Sync", direction: "a_to_b", trigger_type: "on_demand",
    endpoint_a: "SYS-01.EP-01", endpoint_b: "SYS-02.EP-01", mappings: [{ mapping: "MAP-01", ordinal: 1 }], connections: [], ...flow }],
});

const gen = async (d: any) => generateSkeleton({ design: d, flowStableId: "FLOW-01", releaseTag: "PROJ-01-v1", runtime: await transformRuntime() });
const byType = (wf: any, t: string) => wf.nodes.filter((n: any) => n.type === `n8n-nodes-base.${t}`);

describe("generateSkeleton", () => {
  test("on demand: trigger → read → map → write, credentials by name, retries from the policy", async () => {
    const { workflow: wf, warnings } = await gen(design());
    expect(byType(wf, "manualTrigger").length).toBe(1);
    const [read, write] = byType(wf, "httpRequest");
    expect(read.parameters).toMatchObject({ method: "GET", url: "__IMP_BASE_URL__[SYS-01.EP-01]__/customers" });
    expect(write.parameters).toMatchObject({ method: "PUT", url: "__IMP_BASE_URL__[SYS-02.EP-01]__/customers", genericAuthType: "httpBasicAuth", sendBody: true });
    expect(write.credentials).toEqual({ httpBasicAuth: { name: "Billing basic" } });
    expect(read).toMatchObject({ retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });
    expect(warnings.map((w) => w.code)).toContain("generate.credential"); // CRM api_key has no n8n credential
    const order = Object.entries(wf.connections).map(([from, c]: any) => `${from} → ${c.main[0][0].node}`);
    expect(order.length).toBe(3);
    expect(wf.active).toBeUndefined();
  });

  test("output is deterministic (stable ids, sorted keys)", async () => {
    expect(stableJson((await gen(design())).workflow)).toBe(stableJson((await gen(design())).workflow));
    expect(stableUuid("a")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(stableUuid("a")).not.toBe(stableUuid("b"));
  });

  test("schedule with cron, and without (warning)", async () => {
    const a = await gen(design({ trigger_type: "schedule", trigger_cron: "*/15 * * * *" }));
    expect(byType(a.workflow, "scheduleTrigger")[0].parameters.rule.interval[0]).toEqual({ field: "cronExpression", expression: "*/15 * * * *" });
    const b = await gen(design({ trigger_type: "poll" }));
    expect(b.warnings.map((w) => w.code)).toContain("generate.trigger.cron");
  });

  test("webhook: no read node, method from the trigger endpoint", async () => {
    const { workflow: wf } = await gen(design({ trigger_type: "webhook", trigger_endpoint: "SYS-02.EP-01" }));
    expect(byType(wf, "webhook")[0].parameters).toMatchObject({ httpMethod: "PUT", path: "proj-01-flow-01" });
    expect(byType(wf, "httpRequest").length).toBe(1);
  });

  test("non-HTTP mechanisms and capped retries are placeholders with warnings", async () => {
    const d = design({}, { retry_max: 9, retry_base_ms: 60000, retry_backoff: "exponential" });
    d.mappings[0].target_endpoint = "SYS-02.EP-02";
    const { workflow: wf, warnings } = await gen(d);
    expect(byType(wf, "noOp")[0].name).toContain("sftp");
    expect(byType(wf, "httpRequest")[0]).toMatchObject({ maxTries: 5, waitBetweenTries: 5000 });
    expect(warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["generate.mechanism", "generate.retry.capped", "generate.retry.wait", "generate.retry.backoff"]));
  });

  test("the error workflow starts with an Error Trigger", async () => {
    const { errorWorkflow } = await gen(design());
    expect(errorWorkflow.nodes[0].type).toBe("n8n-nodes-base.errorTrigger");
    expect(Object.keys(errorWorkflow.connections)).toEqual(["Error Trigger", "Format error"]);
  });
});

describe("resolveBaseUrls", () => {
  test("per environment, with overrides; unknown refs are reported", async () => {
    const d = design();
    const dev = (await gen(d)).workflow;
    expect(resolveBaseUrls(dev, d, "DEV")).toEqual([]);
    expect(byType(dev, "httpRequest")[0].parameters.url).toBe("https://crm.example.test/customers");
    const prod = (await gen(d)).workflow;
    resolveBaseUrls(prod, d, "PROD");
    expect(byType(prod, "httpRequest")[0].parameters.url).toBe("https://crm-prod.example.test/customers");
    const odd = { nodes: [{ parameters: { url: "__IMP_BASE_URL__[SYS-09.EP-01]__/x" } }] };
    expect(resolveBaseUrls(odd, d, "DEV")).toEqual(["SYS-09.EP-01"]);
  });

  test("a resolved skeleton has no drift errors against its design", async () => {
    const d = design({ trigger_type: "schedule", trigger_cron: "0 * * * *" });
    const wf = (await gen(d)).workflow;
    resolveBaseUrls(wf, d, "DEV");
    const r = compareFlow(d, "FLOW-01", "DEV", n8nDriftFacts({ id: "1", name: wf.name, active: true, nodes: wf.nodes, connections: wf.connections }));
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
  });
});

describe("findSecretLikeValues", () => {
  test("literals in sensitive fields are flagged, also inside expressions; references are not", () => {
    const params = {
      headerParameters: { parameters: [
        { name: "Authorization", value: "={{ 'Bearer sk_live_abcdef' }}" },
        { name: "Authorization", value: "={{ $json.token }}" },
        { name: "X-Api-Key", value: "plain-secret-value" },
      ] },
      url: "https://x.example.test/a?api_key=abc123",
    };
    expect(findSecretLikeValues(params as any, "p")).toEqual([
      "p.headerParameters.parameters[0].value", "p.headerParameters.parameters[2].value", "p.url",
    ]);
  });
});
