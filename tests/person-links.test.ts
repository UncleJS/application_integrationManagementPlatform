// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Everything a person is linked to (GET /projects/:id/people/:personId/links),
// as shown under each row on the People tab.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

let admin: TestClient;
let outsider: TestClient;
let p: BuiltProject;
let other: BuiltProject;
let personId: number;
let fr: any;
let assumption: any;

const links = (id = personId, projId = p.projId) => admin.get<any>(`/api/v1/projects/${projId}/people/${id}/links`);

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Person links");
  other = await buildProject(admin, "Person links (other)");
  personId = (await admin.post(`/api/v1/projects/${p.projId}/people`, { fullName: "Lina Links" })).id;

  await admin.post(`/api/v1/projects/${p.projId}/project-people`, { personId, role: "sponsor" });
  await admin.post(`/api/v1/systems/${p.sysA.id}/people`, { personId, responsibility: "manager" });
  await admin.post(`/api/v1/systems/${p.sysB.id}/people`, { personId, responsibility: "sme" });
  await admin.post(`/api/v1/connections/${p.conn.id}/people`, { personId, responsibility: "firewall_engineer", side: "network" });
  fr = await admin.post(`/api/v1/projects/${p.projId}/functional-reqs`, { statement: "Sync customers nightly" });
  assumption = await admin.post(`/api/v1/projects/${p.projId}/assumptions`, { statement: "CRM is the master" });
  for (const [type, id, role] of [
    ["system", p.sysA.id, "R"], ["functional_req", fr.id, "C"], ["flow", p.flow.id, "I"],
    ["endpoint", p.epA.id, "C"], ["assumption", assumption.id, "I"],
  ] as const) {
    await admin.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: type, workItemId: id, role, personId });
  }

  await createUser("pl-outsider@test.local", "viewer");
  outsider = await clientFor("pl-outsider@test.local", USER_PASSWORD);
});

describe("person links", () => {
  test("lists project roles, systems, connections and RACI with labels and tabs", async () => {
    const r = await links();
    expect(r.projectRoles.map((x: any) => x.role)).toEqual(["sponsor"]);
    expect(r.systems.map((x: any) => `${x.label}:${x.responsibility}:${x.tab}`).sort()).toEqual([
      `Billing:sme:systems?open=${p.sysB.id}`, `CRM:manager:systems?open=${p.sysA.id}`,
    ]);
    expect(r.connections).toHaveLength(1);
    expect(r.connections[0]).toMatchObject({
      label: "CRM → Billing", responsibility: "firewall_engineer", side: "network", tab: `connections?open=${p.conn.id}`,
    });
    const raci = Object.fromEntries(r.raci.map((x: any) => [x.workItemType, x]));
    expect(raci.system).toMatchObject({ role: "R", label: "CRM", tab: `systems?open=${p.sysA.id}` });
    expect(raci.functional_req).toMatchObject({ role: "C", label: "Sync customers nightly", tab: `functional-reqs?open=${fr.id}` });
    expect(raci.flow).toMatchObject({ role: "I", label: "Customer sync", tab: `flows/${p.flow.id}` });
    expect(raci.endpoint).toMatchObject({ label: "List customers", tab: `systems?system=${p.sysA.id}&endpoint=${p.epA.id}` });
    expect(raci.assumption).toMatchObject({ label: "CRM is the master", tab: "raci" });
  });

  test("a person with no links gets empty lists", async () => {
    const lone = await admin.post(`/api/v1/projects/${p.projId}/people`, { fullName: "Nobody Linked" });
    expect(await links(lone.id)).toEqual({ projectRoles: [], systems: [], connections: [], raci: [] });
  });

  test("archived links and archived targets are left out", async () => {
    const sysLink = (await admin.get<any[]>(`/api/v1/systems/${p.sysB.id}/people?limit=1000`)).find((l) => l.person_id === personId)!;
    await admin.post(`/api/v1/systems/${p.sysB.id}/people/${sysLink.id}/archive`);
    await admin.post(`/api/v1/projects/${p.projId}/functional-reqs/${fr.id}/archive`);
    const r = await links();
    expect(r.systems.map((x: any) => x.label)).toEqual(["CRM"]);
    expect(r.raci.find((x: any) => x.workItemType === "functional_req")).toBeUndefined();
  });

  test("a person from another project, or without access, is not found", async () => {
    expect((await admin.call("GET", `/api/v1/projects/${other.projId}/people/${personId}/links`)).status).toBe(404);
    expect((await outsider.call("GET", `/api/v1/projects/${p.projId}/people/${personId}/links`)).status).toBe(404);
  });
});
