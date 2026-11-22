// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform settings: the owning company. While it is set it is the
// organisation of every global person (directory create/edit, promotion and
// the global person made for a platform user); clearing it leaves orgs as-is.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { adminClient, clientFor, createClient, createUser, q, setupIntegrationFile, USER_PASSWORD, type TestClient } from "./helpers.ts";

let admin: TestClient, ed: TestClient;
let edId: number, pickedId: number, projectId: number;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  edId = await createUser("ps-ed@test.local", "editor");
  pickedId = await createUser("ps-picked@test.local", "viewer");
  const clientId = (await createClient(admin, "PSC", "Settings client")).id;
  projectId = (await admin.post("/api/v1/projects", { name: "Settings P", clientId })).id;
  await admin.post(`/api/v1/projects/${projectId}/members`, { email: "ps-ed@test.local", role: "editor" });
  ed = await clientFor("ps-ed@test.local", USER_PASSWORD);
});

afterAll(async () => {
  await admin.patch("/api/v1/settings", { ownerCompanyName: null, ownerCompanyCode: null });
});

describe("platform settings", () => {
  test("anyone signed in reads them; only an admin changes them", async () => {
    expect(await ed.get("/api/v1/settings")).toMatchObject({ ownerCompanyName: null, ownerCompanyCode: null });
    expect((await ed.call("PATCH", "/api/v1/settings", { ownerCompanyName: "Nope" })).status).toBe(403);
    expect((await admin.call("PATCH", "/api/v1/settings", { ownerCompanyCode: "bad code!" })).status).toBe(422);
    expect(edId).toBeGreaterThan(0);
  });

  test("setting the owner replaces every global person's organisation", async () => {
    const before = await admin.post("/api/v1/people", { fullName: "Ola Old", org: "Some Vendor" });
    const s = await admin.patch("/api/v1/settings", { ownerCompanyName: "  Acme Platform  ", ownerCompanyCode: "ACME" });
    expect(s).toMatchObject({ ownerCompanyName: "Acme Platform", ownerCompanyCode: "ACME" });
    expect(s.updatedAtUTC).toMatch(/Z$/);
    const rows = await q("SELECT org FROM person WHERE scope_type = 'global'");
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.org).toBe("Acme Platform");
    expect((await admin.get(`/api/v1/people/${before.id}`)).org).toBe("Acme Platform");
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'platform_setting' ORDER BY id DESC LIMIT 1");
    expect(audit[0]?.action).toBe("update");
  });

  test("global create and edit always get the owner; other scopes keep their org", async () => {
    const g = await admin.post("/api/v1/people", { fullName: "Gina Global", org: "Elsewhere" });
    expect(g.org).toBe("Acme Platform");
    const p = await admin.patch(`/api/v1/people/${g.id}`, { org: "Changed", department: "Ops" });
    expect(p).toMatchObject({ org: "Acme Platform", department: "Ops" });
    const own = await ed.post(`/api/v1/projects/${projectId}/people`, { fullName: "Pat Project", org: "Client Co" });
    expect(own.org).toBe("Client Co");
  });

  test("promotion to global and a user's global person get the owner", async () => {
    const own = await ed.post(`/api/v1/projects/${projectId}/people`, { fullName: "Pro Mote", org: "Client Co" });
    const g = await admin.post(`/api/v1/projects/${projectId}/people/${own.id}/promote`, { scope: "global" });
    expect(g).toMatchObject({ scope_type: "global", org: "Acme Platform" });
    const m = await ed.post(`/api/v1/projects/${projectId}/people/members`, { userId: pickedId });
    const [row] = await q("SELECT org, scope_type FROM person WHERE id = ?", [m.personId]);
    expect(row).toMatchObject({ scope_type: "global", org: "Acme Platform" });
  });

  test("clearing the owner leaves orgs and makes them editable again", async () => {
    const s = await admin.patch("/api/v1/settings", { ownerCompanyName: "" });
    expect(s.ownerCompanyName).toBeNull();
    expect(s.ownerCompanyCode).toBe("ACME");
    const g = await admin.post("/api/v1/people", { fullName: "Free Org", org: "Own Co" });
    expect(g.org).toBe("Own Co");
    expect((await q("SELECT COUNT(*)::int AS n FROM person WHERE scope_type = 'global' AND org = 'Acme Platform'"))[0]?.n).toBeGreaterThan(0);
  });
});
