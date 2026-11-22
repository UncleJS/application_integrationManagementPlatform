// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// RACI list/assign/archive, exercised the way the web RaciPanel
// (src/web/components/RaciPanel.tsx) uses the API: list filtered by work item,
// person name/email joined in, single Accountable enforced.
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, setupIntegrationFile, type BuiltProject, type TestClient } from "./helpers.ts";

let c: TestClient;
let p: BuiltProject;
const ids: Record<string, number> = {};

const list = (qs = "") => c.get<any[]>(`/api/v1/projects/${p.projId}/raci?limit=1000&offset=0${qs}`);
const forFlow = () => list(`&workItemType=flow&workItemId=${p.flow.id}`);

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "RACI panel");
  for (const [k, name, email] of [["rae", "Rae Responsible", "rae@x"], ["ann", "Ann Accountable", "ann@x"], ["cid", "Cid Consulted", undefined]] as const) {
    const r = await c.post(`/api/v1/projects/${p.projId}/people`, { fullName: name, ...(email ? { email } : {}) });
    ids[k] = r.id;
  }
});

describe("RACI", () => {
  test("list joins the person's full_name and email", async () => {
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "A", personId: ids.ann, notes: "owns the flow" });
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "R", personId: ids.rae });
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "C", personId: ids.cid });
    const rows = await forFlow();
    expect(rows.length).toBe(3);
    const ann = rows.find((r) => r.person_id === ids.ann);
    expect(ann.full_name).toBe("Ann Accountable");
    expect(ann.email).toBe("ann@x");
    expect(ann.role).toBe("A");
    expect(ann.notes).toBe("owns the flow");
    expect(rows.find((r) => r.person_id === ids.cid).email).toBeNull();
  });

  test("workItemType/workItemId filters narrow the results", async () => {
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "system", workItemId: p.sysA.id, role: "I", personId: ids.rae });
    const all = await list();
    // buildProject adds one Accountable on the project itself.
    expect(all.length).toBe(5);
    expect((await list("&workItemType=project")).map((r) => r.full_name)).toEqual(["Ada Lovelace"]);
    expect((await forFlow()).every((r) => r.work_item_type === "flow" && Number(r.work_item_id) === p.flow.id)).toBe(true);
    const sys = await list(`&workItemType=system&workItemId=${p.sysA.id}`);
    expect(sys.map((r) => `${r.full_name}:${r.role}`)).toEqual(["Rae Responsible:I"]);
    expect(await list(`&workItemType=system&workItemId=${p.sysB.id}`)).toEqual([]);
  });

  test("a second active Accountable is 409; after archiving the first it succeeds", async () => {
    const dup = await c.call("POST", `/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "A", personId: ids.rae });
    expect(dup.status).toBe(409);
    const current = (await forFlow()).find((r) => r.role === "A");
    await c.post(`/api/v1/raci/${current.id}/archive`);
    const archived = (await forFlow()).find((r) => r.id === current.id);
    expect(archived.archived_at_UTC).not.toBeNull();
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "flow", workItemId: p.flow.id, role: "A", personId: ids.rae });
    const active = (await forFlow()).filter((r) => r.archived_at_UTC == null && r.role === "A");
    expect(active.map((r) => r.full_name)).toEqual(["Rae Responsible"]);
  });
});
