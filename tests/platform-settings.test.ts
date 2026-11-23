// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform settings: the owning company. While it is set it is the default
// organisation of new users (admin and project People create); existing
// users keep their org, and clearing it leaves orgs as they are.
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

  test("setting the owner makes it the default organisation of new users; existing users keep theirs", async () => {
    const before = await admin.post("/api/v1/admin/users", { email: "ps-ola@test.local", displayName: "Ola Old", org: "Some Vendor" });
    const blankBefore = await admin.post("/api/v1/admin/users", { email: "ps-blank@test.local", displayName: "Blank Before" });
    expect(blankBefore.user.org).toBeNull();
    const s = await admin.patch("/api/v1/settings", { ownerCompanyName: "  Acme Platform  ", ownerCompanyCode: "ACME" });
    expect(s).toMatchObject({ ownerCompanyName: "Acme Platform", ownerCompanyCode: "ACME" });
    expect(s.updatedAtUTC).toMatch(/Z$/);
    expect((await admin.get(`/api/v1/admin/users/${before.user.id}`)).org).toBe("Some Vendor");
    expect((await admin.get(`/api/v1/admin/users/${blankBefore.user.id}`)).org).toBeNull();
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'platform_setting' ORDER BY id DESC LIMIT 1");
    expect(audit[0]?.action).toBe("update");
  });

  test("a new user without an org gets the owner; an entered org is kept and stays editable", async () => {
    const g = await admin.post("/api/v1/admin/users", { email: "ps-gina@test.local", displayName: "Gina Default" });
    expect(g.user.org).toBe("Acme Platform");
    const e = await admin.post("/api/v1/admin/users", { email: "ps-else@test.local", displayName: "Elsa", org: "Elsewhere" });
    expect(e.user.org).toBe("Elsewhere");
    expect((await admin.patch(`/api/v1/admin/users/${g.user.id}`, { org: "Changed", department: "Ops" }))).toMatchObject({ org: "Changed", department: "Ops" });
    // Project People: users created there default to the project's client.
    const viaProject = await ed.post(`/api/v1/projects/${projectId}/people`, { displayName: "Pat Project", email: "ps-pat@x.test" });
    expect(viaProject.org).toBe("Settings client");
    // A project without a client falls back to the owner company.
    const loose = (await admin.post("/api/v1/projects", { name: "Settings no-client" })).id;
    const viaLoose = await admin.post(`/api/v1/projects/${loose}/people`, { displayName: "Lou Loose", email: "ps-lou@x.test" });
    expect(viaLoose.org).toBe("Acme Platform");
    const own = await ed.post(`/api/v1/projects/${projectId}/people`, { displayName: "Cleo Client", email: "ps-cleo@x.test", org: "Client Co" });
    expect(own.org).toBe("Client Co");
    // Adding an existing user doesn't touch their org.
    const added = await ed.post(`/api/v1/projects/${projectId}/people`, { userId: pickedId });
    expect(added.org).toBeNull();
  });

  test("clearing the owner stops the default; orgs already set stay", async () => {
    const s = await admin.patch("/api/v1/settings", { ownerCompanyName: "" });
    expect(s.ownerCompanyName).toBeNull();
    expect(s.ownerCompanyCode).toBe("ACME");
    const g = await admin.post("/api/v1/admin/users", { email: "ps-free@test.local", displayName: "Free Org" });
    expect(g.user.org).toBeNull();
    expect((await q("SELECT COUNT(*)::int AS n FROM app_user WHERE org = 'Acme Platform'"))[0]?.n).toBeGreaterThan(0);
  });
});
