// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Per-flow completeness rules (src/validate/completeness.ts):
//   flow.firewall.verified       (warning)
//   flow.raci.accountable        (warning)
//   flow.credentials.documented  (warning when missing, error for an invalid name)
//   flow.mapping.target.webhook  (error)
// Each rule is checked both ways; archived rows never count.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, exec, q, setupIntegrationFile, type BuiltProject, type TestClient,
} from "./helpers.ts";

let c: TestClient;

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
});

const check = (projId: number) => c.post(`/api/v1/projects/${projId}/completeness`);
const ruleFindings = (r: any, rule: string, flowId: number) =>
  (r.findings as any[]).filter((f) => f.rule === rule && f.entityType === "flow" && f.entityId === flowId);
const flowOf = (r: any, flowId: number) => (r.flows as any[]).find((f) => f.flowId === flowId);

describe("completeness: report shape", () => {
  test("a fully built flow is complete; the new warnings do not make it incomplete", async () => {
    const p = await buildProject(c, "Shape");
    const r = await check(p.projId);
    expect(["complete", "warnings"]).toContain(r.status);
    expect(r.counts.errors).toBe(0);
    const f = flowOf(r, p.flow.id);
    expect(f).toEqual({ flowId: p.flow.id, flowStableId: p.flow.stable_id, complete: true, reasons: [] });
    expect(ruleFindings(r, "flow.credentials.documented", p.flow.id)).toEqual([]);
    expect(ruleFindings(r, "flow.mapping.target.webhook", p.flow.id)).toEqual([]);
  });

  test("the old validate route is gone", async () => {
    const p = await buildProject(c, "Old route");
    expect((await c.call("POST", `/api/v1/projects/${p.projId}/validate`)).status).toBe(404);
  });
});

describe("completeness: flow.firewall.verified", () => {
  let p: BuiltProject;
  beforeAll(async () => { p = await buildProject(c, "Firewall"); });

  test("a connection without any firewall rule is a warning", async () => {
    const f = ruleFindings(await check(p.projId), "flow.firewall.verified", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].message).toContain(`connection ${p.conn.stable_id} has no firewall rule`);
  });

  test("a linked rule that is not verified is still a warning; verifying it clears it", async () => {
    const fw = await c.post(`/api/v1/projects/${p.projId}/firewall-rules`, { destHost: "billing.example.test", ports: "443" });
    await c.post(`/api/v1/firewall-rules/${fw.id}/connections`, { connectionId: p.conn.id });
    let f = ruleFindings(await check(p.projId), "flow.firewall.verified", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].message).toContain("no verified firewall rule");
    expect(f[0].message).toContain(`${fw.stable_id}: requested`);

    await c.patch(`/api/v1/firewall-rules/${fw.id}`, { status: "verified" });
    const r = await check(p.projId);
    expect(ruleFindings(r, "flow.firewall.verified", p.flow.id)).toEqual([]);
    expect(flowOf(r, p.flow.id).complete).toBe(true);

    // An archived rule does not count.
    await c.post(`/api/v1/firewall-rules/${fw.id}/archive`);
    expect(ruleFindings(await check(p.projId), "flow.firewall.verified", p.flow.id).length).toBe(1);
  });

  test("a verified rule linked to the flow covers its connections", async () => {
    const fw = await c.post(`/api/v1/projects/${p.projId}/firewall-rules`, { ports: "443", status: "verified" });
    await c.post(`/api/v1/firewall-rules/${fw.id}/flows`, { flowId: p.flow.id });
    expect(ruleFindings(await check(p.projId), "flow.firewall.verified", p.flow.id)).toEqual([]);
    // Unlinking (archiving the link) brings the warning back.
    await c.post(`/api/v1/firewall-rules/${fw.id}/flows/${p.flow.id}/archive`);
    expect(ruleFindings(await check(p.projId), "flow.firewall.verified", p.flow.id).length).toBe(1);
  });
});

describe("completeness: flow.raci.accountable", () => {
  test("a flow without an Accountable is a warning; an Accountable clears it; archiving brings it back", async () => {
    const p = await buildProject(c, "Flow RACI");
    const person = await c.post(`/api/v1/projects/${p.projId}/people`, { displayName: "Flo Owner", email: "flo@x.test" });
    let f = ruleFindings(await check(p.projId), "flow.raci.accountable", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].message).toBe(`flow ${p.flow.stable_id}: flow has no Accountable person`);

    // A Responsible is not enough.
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "R", userId: person.id });
    expect(ruleFindings(await check(p.projId), "flow.raci.accountable", p.flow.id).length).toBe(1);

    const a = await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "A", userId: person.id });
    const r = await check(p.projId);
    expect(ruleFindings(r, "flow.raci.accountable", p.flow.id)).toEqual([]);
    expect(flowOf(r, p.flow.id).complete).toBe(true);

    await c.post(`/api/v1/raci/${a.id}/archive`);
    expect(ruleFindings(await check(p.projId), "flow.raci.accountable", p.flow.id).length).toBe(1);
  });
});

describe("completeness: flow.credentials.documented", () => {
  let p: BuiltProject;
  let credB: number;
  beforeAll(async () => {
    p = await buildProject(c, "Credentials");
    const rows = await q("SELECT id FROM credential_location WHERE project_id = ? AND endpoint_id = ? ORDER BY id", [p.projId, p.epB.id]);
    credB = Number(rows[0]!.id);
  });

  test("documented credentials on both mapping endpoints give no finding", async () => {
    expect(ruleFindings(await check(p.projId), "flow.credentials.documented", p.flow.id)).toEqual([]);
  });

  test("a mapping endpoint whose auth needs a secret but has no active credential location is a warning", async () => {
    await c.post(`/api/v1/projects/${p.projId}/credential-locations/${credB}/archive`);
    const r = await check(p.projId);
    const f = ruleFindings(r, "flow.credentials.documented", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].message).toContain(`endpoint ${p.epB.stable_id_dotted} uses auth 'api_key' but has no credential location`);
    expect(r.status).not.toBe("incomplete");
    expect(flowOf(r, p.flow.id).complete).toBe(true);
  });

  test("an endpoint with auth 'none' needs no credential location", async () => {
    await c.patch(`/api/v1/endpoints/${p.epB.id}`, { authMethodOverride: "none" });
    let r = await check(p.projId);
    expect(ruleFindings(r, "flow.credentials.documented", p.flow.id)).toEqual([]);
    expect(flowOf(r, p.flow.id).complete).toBe(true);
    await c.patch(`/api/v1/endpoints/${p.epB.id}`, { authMethodOverride: null });
    r = await check(p.projId);
    expect(ruleFindings(r, "flow.credentials.documented", p.flow.id).length).toBe(1);
  });

  test("a credential on the connection documents the endpoint too", async () => {
    const cred = await c.post(`/api/v1/projects/${p.projId}/credential-locations`, {
      connectionId: p.conn.id, secretType: "api_key", storeLocation: "vault:/imp/billing/key",
    });
    expect(ruleFindings(await check(p.projId), "flow.credentials.documented", p.flow.id)).toEqual([]);
    await c.post(`/api/v1/projects/${p.projId}/credential-locations/${cred.id}/archive`);
    expect(ruleFindings(await check(p.projId), "flow.credentials.documented", p.flow.id).length).toBe(1);
    await c.post(`/api/v1/projects/${p.projId}/credential-locations/${credB}/restore`);
    expect(ruleFindings(await check(p.projId), "flow.credentials.documented", p.flow.id)).toEqual([]);
  });

  test("a credential location that names a non-IMP_SYS_* variable is an error (names only, no env lookup)", async () => {
    // The API rejects such names, so write the row directly (as an old or imported design might hold).
    const id = await (async () => {
      await exec(
        `INSERT INTO credential_location (project_id, connection_id, endpoint_id, secret_type, store_location, env_var_name)
         VALUES (?, ?, ?, 'api_key', 'env:HOME', 'HOME')`,
        [p.projId, p.conn.id, p.epB.id],
      );
      const rows = await q("SELECT id FROM credential_location WHERE project_id = ? AND env_var_name = 'HOME' ORDER BY id DESC", [p.projId]);
      return Number(rows[0]!.id);
    })();
    const r = await check(p.projId);
    const f = ruleFindings(r, "flow.credentials.documented", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].severity).toBe("error");
    expect(f[0].message).toContain(`credential location #${id}`);
    expect(f[0].message).toContain("'HOME'");
    expect(flowOf(r, p.flow.id).complete).toBe(false);

    await exec("UPDATE credential_location SET archived_at_UTC = now() WHERE id = ?", [id]);
    expect(ruleFindings(await check(p.projId), "flow.credentials.documented", p.flow.id)).toEqual([]);
  });
});

describe("completeness: flow.mapping.target.webhook", () => {
  test("a mapping whose target is a webhook endpoint is an error", async () => {
    const p = await buildProject(c, "Webhook target");
    const hook = await c.post(`/api/v1/systems/${p.sysB.id}/endpoints`, {
      name: "Inbound hook", mechanism: "webhook", operation: "POST", pathOrResource: "/hook",
      authMethodOverride: "none",
    });
    const bad = await c.post(`/api/v1/projects/${p.projId}/mappings`, {
      entity: "Customer", sourceEndpointId: p.epA.id, targetEndpointId: hook.id,
      direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    });

    expect(ruleFindings(await check(p.projId), "flow.mapping.target.webhook", p.flow.id)).toEqual([]);

    await c.post(`/api/v1/flows/${p.flow.id}/mappings`, { id: bad.id, ordinal: 2 });
    let r = await check(p.projId);
    const f = ruleFindings(r, "flow.mapping.target.webhook", p.flow.id);
    expect(f.length).toBe(1);
    expect(f[0].severity).toBe("error");
    expect(f[0].message).toContain(`mapping ${bad.stable_id}`);
    expect(f[0].message).toContain(hook.stable_id_dotted);
    expect(flowOf(r, p.flow.id).complete).toBe(false);

    // Unlinking the mapping (archiving the link) clears it.
    await c.post(`/api/v1/flows/${p.flow.id}/mappings/${bad.id}/archive`);
    r = await check(p.projId);
    expect(ruleFindings(r, "flow.mapping.target.webhook", p.flow.id)).toEqual([]);
    expect(flowOf(r, p.flow.id).complete).toBe(true);
  });
});
