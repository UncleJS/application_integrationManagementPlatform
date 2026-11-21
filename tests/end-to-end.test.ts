// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, billingCustomers, buildProject, CRM_URL, q, setupIntegrationFile, type TestClient,
} from "./helpers.ts";

let c: TestClient;
beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
});

describe("end-to-end through public REST", () => {
  test("validation: blocked when a project has < 2 systems", async () => {
    const proj = await c.post("/api/v1/projects", { name: "Only One" });
    await c.post(`/api/v1/projects/${proj.id}/systems`, { name: "Lonely", baseUrl: "http://x" });
    const r = await c.post(`/api/v1/projects/${proj.id}/validate`);
    expect(r.status).toBe("blocked");
    expect(r.findings.some((f: any) => f.rule === "project.systems.min2")).toBe(true);
  });

  test("RACI: second Accountable on the same (real) flow is rejected; nonexistent work item is 422", async () => {
    const { projId, flow } = await buildProject(c, "RACI");
    const p1 = await c.post(`/api/v1/projects/${projId}/people`, { fullName: "P1" });
    const p2 = await c.post(`/api/v1/projects/${projId}/people`, { fullName: "P2" });
    await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "A", personId: p1.id });
    const dup = await c.call("POST", `/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "A", personId: p2.id });
    expect(dup.status).toBe(409);
    // A Responsible alongside the Accountable is fine.
    await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "R", personId: p2.id });
    const ghost = await c.call("POST", `/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: 999999, role: "A", personId: p1.id });
    expect(ghost.status).toBe(422);
  });

  test("idempotency: re-run skips every record; DEV then PROD does not skip", async () => {
    const { flow } = await buildProject(c, "Idempotency");
    const r1 = await c.post(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    expect(r1.run.status).toBe("succeeded");
    expect(r1.run.records_succeeded).toBe(3);
    expect(r1.run.records_skipped).toBe(0);
    const recs1 = await c.get<any[]>(`/api/v1/flow-runs/${r1.run.id}/records`);
    expect(recs1.length).toBe(3);
    expect(recs1.every((r) => r.status === "succeeded")).toBe(true);

    const r2 = await c.post(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    expect(r2.run.status).toBe("succeeded");
    expect(r2.run.records_succeeded).toBe(0);
    expect(r2.run.records_skipped).toBe(3);
    const afterDev = (await q("SELECT COUNT(*) AS n FROM record_sync_log WHERE flow_id = ?", [flow.id]))[0]!.n;
    expect(Number(afterDev)).toBe(3);
    expect((await billingCustomers()).length).toBe(3);

    const r3 = await c.post(`/api/v1/flows/${flow.id}/run?env=PROD&inline=true`);
    expect(r3.run.status).toBe("succeeded");
    expect(r3.run.records_succeeded).toBe(3);
    expect(r3.run.records_skipped).toBe(0);
    const afterProd = (await q("SELECT COUNT(*) AS n FROM record_sync_log WHERE flow_id = ?", [flow.id]))[0]!.n;
    expect(Number(afterProd)).toBe(6);
    const keys = await q("SELECT DISTINCT idempotency_key FROM record_sync_log WHERE flow_id = ?", [flow.id]);
    expect(keys.length).toBe(6);
    expect(keys.every((k) => /^v2:[0-9a-f]{64}$/.test(String(k.idempotency_key)))).toBe(true);
  });

  test("a changed source version is synced again", async () => {
    const { flow } = await buildProject(c, "Versioned");
    await c.post(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    await fetch(`${CRM_URL}/customers/upsert`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "c-1001", fullName: "Ada King" }),
    });
    const r = await c.post(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    expect(r.run.records_succeeded + r.run.records_skipped).toBe(3);
    expect(r.run.records_succeeded).toBeGreaterThanOrEqual(1);
    expect((await billingCustomers()).find((b: any) => b.externalId === "c-1001")?.fullName).toBe("Ada King");
  });

  test("genericness: a project with three systems runs through the same engine", async () => {
    const { projId } = await buildProject(c, "Generic");
    const sysC = await c.post(`/api/v1/projects/${projId}/systems`, { name: "Notifier", role: "target", baseUrl: CRM_URL });
    expect(sysC.stable_id).toBe("SYS-C");
    const flows = await c.get<any[]>(`/api/v1/projects/${projId}/flows`);
    expect(flows.length).toBe(1);
    const r = await c.post(`/api/v1/flows/${flows[0].id}/run?env=DEV&inline=true`);
    expect(r.run.status).toBe("succeeded");
  });

  test("audit_entry rows are written with the mutation and scoped to the project", async () => {
    const proj = await c.post("/api/v1/projects", { name: "Audit" });
    const person = await c.post(`/api/v1/projects/${proj.id}/people`, { fullName: "Witness" });
    const rows = await q(
      "SELECT entity_type, entity_id, action, project_id FROM audit_entry WHERE project_id = ? ORDER BY id",
      [proj.id],
    );
    expect(rows.some((r) => r.entity_type === "project" && Number(r.entity_id) === proj.id && r.action === "create")).toBe(true);
    expect(rows.some((r) => r.entity_type === "person" && Number(r.entity_id) === person.id && r.action === "create")).toBe(true);
  });
});
