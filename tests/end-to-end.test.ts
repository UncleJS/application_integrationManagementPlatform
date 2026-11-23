// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, q, setupIntegrationFile, type TestClient } from "./helpers.ts";

let c: TestClient;
beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
});

describe("end-to-end through public REST", () => {
  test("completeness: incomplete when a project has < 2 systems", async () => {
    const proj = await c.post("/api/v1/projects", { name: "Only One" });
    await c.post(`/api/v1/projects/${proj.id}/systems`, { name: "Lonely", baseUrl: "http://x" });
    const r = await c.post(`/api/v1/projects/${proj.id}/completeness`);
    expect(r.status).toBe("incomplete");
    expect(r.findings.some((f: any) => f.rule === "project.systems.min2")).toBe(true);
  });

  test("RACI: second Accountable on the same (real) flow is rejected; nonexistent work item is 422", async () => {
    const { projId, flow } = await buildProject(c, "RACI");
    const p1 = await c.post(`/api/v1/projects/${projId}/people`, { displayName: "P1", email: "p1@x.test" });
    const p2 = await c.post(`/api/v1/projects/${projId}/people`, { displayName: "P2", email: "p2@x.test" });
    await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "A", userId: p1.id });
    const dup = await c.call("POST", `/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "A", userId: p2.id });
    expect(dup.status).toBe(409);
    // A Responsible alongside the Accountable is fine.
    await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: flow.id, role: "R", userId: p2.id });
    const ghost = await c.call("POST", `/api/v1/projects/${projId}/raci`, { workItemType: "flow", workItemId: 999999, role: "A", userId: p1.id });
    expect(ghost.status).toBe(422);
  });

  test("a third system gets the next stable id; the project keeps one flow", async () => {
    const { projId } = await buildProject(c, "Generic");
    const sysC = await c.post(`/api/v1/projects/${projId}/systems`, { name: "Notifier", role: "target", baseUrl: "https://notify.example.test" });
    expect(sysC.stable_id).toBe("SYS-C");
    const flows = await c.get<any[]>(`/api/v1/projects/${projId}/flows`);
    expect(flows.length).toBe(1);
  });

  test("audit_entry rows are written with the mutation and scoped to the project", async () => {
    const proj = await c.post("/api/v1/projects", { name: "Audit" });
    await c.post(`/api/v1/projects/${proj.id}/people`, { displayName: "Witness", email: "witness@x.test" });
    const rows = await q(
      "SELECT entity_type, entity_id, action, project_id FROM audit_entry WHERE project_id = ? ORDER BY id",
      [proj.id],
    );
    expect(rows.some((r) => r.entity_type === "project" && Number(r.entity_id) === proj.id && r.action === "create")).toBe(true);
    expect(rows.some((r) => r.entity_type === "project_member" && r.action === "create")).toBe(true);
  });
});
