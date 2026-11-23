// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// People on a system with roles (manager, sme, backup_sme), exercised the way
// the Systems "Manage people" panel (src/web/components/SystemPeoplePanel.tsx)
// does: add several per role, change a role, remove (archive), re-add.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

let admin: TestClient;
let viewer: TestClient;
let p: BuiltProject;
const ids: Record<string, number> = {};

const list = async (systemId: number = p.sysA.id) =>
  admin.get<any[]>(`/api/v1/systems/${systemId}/people?limit=1000`);
const pairs = async () =>
  (await list()).map((r) => `${r.display_name}:${r.responsibility}`).sort();

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "System people");
  for (const [k, name, phone] of [
    ["mgr", "Mia Manager", "+27 21 555 0001"],
    ["sme", "Sam SME", undefined],
    ["b1", "Ben Backup", "+27 21 555 0003"],
    ["b2", "Bea Backup", "+27 21 555 0004"],
  ] as const) {
    const r = await admin.post(`/api/v1/projects/${p.projId}/people`, { displayName: name, email: `${k}@sp.test`, ...(phone ? { phone } : {}) });
    ids[k] = r.id;
  }
  await createUser("sp-viewer@test.local", "viewer");
  await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "sp-viewer@test.local", role: "viewer" });
  viewer = await clientFor("sp-viewer@test.local", USER_PASSWORD);
});

describe("system people", () => {
  test("a system takes a manager, an SME and several backup SMEs", async () => {
    for (const [k, role] of [["mgr", "manager"], ["sme", "sme"], ["b1", "backup_sme"], ["b2", "backup_sme"]] as const) {
      await admin.post(`/api/v1/systems/${p.sysA.id}/people`, { userId: ids[k], responsibility: role });
    }
    expect(await pairs()).toEqual([
      "Bea Backup:backup_sme", "Ben Backup:backup_sme", "Mia Manager:manager", "Sam SME:sme",
    ]);
    const rows = await list();
    expect(rows.find((r) => r.display_name === "Mia Manager").phone).toBe("+27 21 555 0001");
    expect(rows.find((r) => r.display_name === "Sam SME").phone).toBeNull();
    expect(await list(p.sysB.id)).toEqual([]);
  });

  test("one person can hold two roles, but not the same role twice", async () => {
    await admin.post(`/api/v1/systems/${p.sysA.id}/people`, { userId: ids.mgr, responsibility: "sme" });
    const dup = await admin.call("POST", `/api/v1/systems/${p.sysA.id}/people`, { userId: ids.mgr, responsibility: "sme" });
    expect(dup.status).toBe(409);
    expect((await pairs()).filter((x) => x.startsWith("Mia"))).toEqual(["Mia Manager:manager", "Mia Manager:sme"]);
  });

  test("an unknown role is rejected", async () => {
    const r = await admin.call("POST", `/api/v1/systems/${p.sysA.id}/people`, { userId: ids.sme, responsibility: "technical_sme" });
    expect(r.status).toBe(422);
  });

  test("changing a role", async () => {
    const link = (await list()).find((r) => r.display_name === "Ben Backup")!;
    const r = await admin.patch(`/api/v1/systems/${p.sysA.id}/people/${link.id}`, { responsibility: "sme" });
    expect(r.responsibility).toBe("sme");
    expect(await pairs()).toContain("Ben Backup:sme");
    const bad = await admin.call("PATCH", `/api/v1/systems/${p.sysA.id}/people/${link.id}`, { responsibility: "boss" });
    expect(bad.status).toBe(422);
  });

  test("a link is only reachable through its own system", async () => {
    const link = (await list()).find((r) => r.display_name === "Sam SME")!;
    expect((await admin.call("PATCH", `/api/v1/systems/${p.sysB.id}/people/${link.id}`, { responsibility: "manager" })).status).toBe(404);
    expect((await admin.call("POST", `/api/v1/systems/${p.sysB.id}/people/${link.id}/archive`)).status).toBe(404);
  });

  test("removing hides the link and the pair can be added again", async () => {
    const link = (await list()).find((r) => r.display_name === "Bea Backup")!;
    await admin.post(`/api/v1/systems/${p.sysA.id}/people/${link.id}/archive`);
    expect(await pairs()).not.toContain("Bea Backup:backup_sme");
    expect((await admin.call("POST", `/api/v1/systems/${p.sysA.id}/people/${link.id}/archive`)).status).toBe(409);
    await admin.post(`/api/v1/systems/${p.sysA.id}/people`, { userId: ids.b2, responsibility: "backup_sme" });
    expect(await pairs()).toContain("Bea Backup:backup_sme");
  });

  test("changes are audited", async () => {
    const rows = await admin.get<any[]>(`/api/v1/projects/${p.projId}/audit?limit=1000`);
    const actions = new Set(rows.filter((r) => r.entity_type === "system_user_link").map((r) => r.action));
    expect(actions).toEqual(new Set(["create", "update", "archive"]));
  });

  test("a viewer can read but not change", async () => {
    expect((await viewer.call("GET", `/api/v1/systems/${p.sysA.id}/people`)).status).toBe(200);
    const link = (await list())[0]!;
    expect((await viewer.call("POST", `/api/v1/systems/${p.sysA.id}/people`, { userId: ids.sme, responsibility: "manager" })).status).toBe(403);
    expect((await viewer.call("PATCH", `/api/v1/systems/${p.sysA.id}/people/${link.id}`, { responsibility: "manager" })).status).toBe(403);
    expect((await viewer.call("POST", `/api/v1/systems/${p.sysA.id}/people/${link.id}/archive`)).status).toBe(403);
  });
});
