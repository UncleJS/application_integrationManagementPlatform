// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Everything a person is linked to (GET /projects/:id/people/:userId/links),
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
let userId: number;
let fr: any;
let assumption: any;

const links = (id = userId, projId = p.projId) => admin.get<any>(`/api/v1/projects/${projId}/people/${id}/links`);

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Person links");
  other = await buildProject(admin, "Person links (other)");
  userId = (await admin.post(`/api/v1/projects/${p.projId}/people`, { displayName: "Lina Links", email: "lina@x.test" })).id;

  await admin.post(`/api/v1/projects/${p.projId}/project-people`, { userId, role: "sponsor" });
  await admin.post(`/api/v1/systems/${p.sysA.id}/people`, { userId, responsibility: "manager" });
  await admin.post(`/api/v1/systems/${p.sysB.id}/people`, { userId, responsibility: "sme" });
  await admin.post(`/api/v1/connections/${p.conn.id}/people`, { userId, responsibility: "firewall_engineer", side: "network" });
  fr = await admin.post(`/api/v1/projects/${p.projId}/functional-reqs`, { statement: "Sync customers nightly" });
  assumption = await admin.post(`/api/v1/projects/${p.projId}/assumptions`, { statement: "CRM is the master" });
  for (const [type, id, role] of [
    ["system", p.sysA.id, "R"], ["functional_req", fr.id, "C"], ["flow", p.flow.id, "I"],
    ["endpoint", p.epA.id, "C"], ["assumption", assumption.id, "I"],
  ] as const) {
    await admin.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: type, workItemId: id, role, userId });
  }

  await createUser("pl-outsider@test.local", "viewer");
  outsider = await clientFor("pl-outsider@test.local", USER_PASSWORD);
});

describe("person links", () => {
  test("lists project roles, systems, connections and RACI with labels and tabs", async () => {
    const r = await links();
    expect(r.projectRoles.map((x: any) => x.role)).toEqual(["sponsor"]);
    expect(r.systems.map((x: any) => `${x.label}:${x.responsibility}:${x.tab}`).sort()).toEqual([
      `Billing:sme:systems/${p.sysB.id}`, `CRM:manager:systems/${p.sysA.id}`,
    ]);
    expect(r.connections).toHaveLength(1);
    expect(r.connections[0]).toMatchObject({
      label: "CRM → Billing", responsibility: "firewall_engineer", side: "network", tab: `connections/${p.conn.id}`,
    });
    const raci = Object.fromEntries(r.raci.map((x: any) => [x.workItemType, x]));
    expect(raci.system).toMatchObject({ role: "R", label: "CRM", tab: `systems/${p.sysA.id}` });
    expect(raci.functional_req).toMatchObject({ role: "C", label: "Sync customers nightly", tab: `functional-reqs/${fr.id}` });
    expect(raci.flow).toMatchObject({ role: "I", label: "Customer sync", tab: `flows/${p.flow.id}` });
    expect(raci.endpoint).toMatchObject({ label: "List customers", tab: `systems?system=${p.sysA.id}&endpoint=${p.epA.id}` });
    expect(raci.assumption).toMatchObject({ label: "CRM is the master", tab: "raci" });
  });

  test("a person with no links gets empty lists", async () => {
    const lone = await admin.post(`/api/v1/projects/${p.projId}/people`, { displayName: "Nobody Linked", email: "nobody@x.test" });
    expect(await links(lone.id)).toEqual({ projectRoles: [], systems: [], connections: [], raci: [] });
  });

  test("archived links and archived targets are left out", async () => {
    const sysLink = (await admin.get<any[]>(`/api/v1/systems/${p.sysB.id}/people?limit=1000`)).find((l) => l.user_id === userId)!;
    await admin.post(`/api/v1/systems/${p.sysB.id}/people/${sysLink.id}/archive`);
    await admin.post(`/api/v1/projects/${p.projId}/functional-reqs/${fr.id}/archive`);
    const r = await links();
    expect(r.systems.map((x: any) => x.label)).toEqual(["CRM"]);
    expect(r.raci.find((x: any) => x.workItemType === "functional_req")).toBeUndefined();
  });

  test("a person from another project, or without access, is not found", async () => {
    expect((await admin.call("GET", `/api/v1/projects/${other.projId}/people/${userId}/links`)).status).toBe(404);
    expect((await outsider.call("GET", `/api/v1/projects/${p.projId}/people/${userId}/links`)).status).toBe(404);
  });
});
