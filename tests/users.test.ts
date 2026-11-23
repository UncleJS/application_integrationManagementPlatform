// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Users: the one table of people. Covers global role "none" (project access
// only through grants), the login switch (off = same 401 as a bad password,
// turning it off ends sessions), generated and entered passwords, mandatory
// email, contact channels, the project People list (add by id or email,
// reuse by email, remove / re-add, links to members, locked projects) and
// appointing a user without login as integration manager.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, clientFor, createUser, grant, q, setupIntegrationFile, TestClient, USER_PASSWORD,
} from "./helpers.ts";

const E = { ed: "us-ed@test.local", viewer: "us-viewer@test.local", none: "us-none@test.local" };
let ID: Record<keyof typeof E, number>;
let admin: TestClient, ed: TestClient, viewer: TestClient;
let p1: number, p2: number;

const people = (pid: number) => `/api/v1/projects/${pid}/people`;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  ID = {
    ed: await createUser(E.ed, "none"),
    viewer: await createUser(E.viewer, "none"),
    none: await createUser(E.none, "none"),
  };
  p1 = (await admin.post("/api/v1/projects", { name: "Users P1" })).id;
  p2 = (await admin.post("/api/v1/projects", { name: "Users P2" })).id;
  await grant(admin, { projectId: p1 }, { userId: ID.ed }, "editor");
  await grant(admin, { projectId: p1 }, { userId: ID.viewer }, "viewer");
  ed = await clientFor(E.ed, USER_PASSWORD);
  viewer = await clientFor(E.viewer, USER_PASSWORD);
});

describe("global role none", () => {
  test("a role-none user sees only the projects they were granted", async () => {
    const u = await clientFor(E.none, USER_PASSWORD);
    expect(await u.get<any[]>("/api/v1/projects")).toEqual([]);
    expect((await u.call("GET", `/api/v1/projects/${p1}`)).status).toBe(404);
    await grant(admin, { projectId: p1 }, { userId: ID.none }, "viewer");
    expect((await u.get<any[]>("/api/v1/projects")).map((p) => p.id)).toEqual([p1]);
    expect((await u.get(`/api/v1/projects/${p1}`)).id).toBe(p1);
    expect((await u.call("GET", `/api/v1/projects/${p2}`)).status).toBe(404);
    // Project access only: no admin pages, no writes.
    expect((await u.call("GET", "/api/v1/admin/users")).status).toBe(403);
    expect((await u.call("POST", `/api/v1/projects/${p1}/systems`, { name: "nope" })).status).toBe(403);
  });
});

describe("login switch", () => {
  test("login off → same 401 as a bad password; on → works; off again ends sessions", async () => {
    const pw = "a-strong-entered-password";
    const { user } = await admin.post("/api/v1/admin/users", { email: "us-login@test.local", displayName: "Login Lou", password: pw });
    expect(user.login_enabled).toBe(false);
    expect(user.role).toBe("none");

    const off = await new TestClient().login("us-login@test.local", pw);
    const bad = await new TestClient().login("us-login@test.local", "the-wrong-password");
    expect(off.status).toBe(401);
    expect(bad.status).toBe(401);
    expect(off.body).toEqual(bad.body);

    expect((await admin.patch(`/api/v1/admin/users/${user.id}`, { loginEnabled: true })).login_enabled).toBe(true);
    const u = new TestClient();
    const on = await u.login("us-login@test.local", pw);
    expect(on.status).toBe(200);
    expect((await u.call("GET", "/api/v1/auth/me")).status).toBe(200);

    expect((await admin.patch(`/api/v1/admin/users/${user.id}`, { loginEnabled: false })).login_enabled).toBe(false);
    expect((await u.call("GET", "/api/v1/auth/me")).status).toBe(401);
    expect((await new TestClient().login("us-login@test.local", pw)).status).toBe(401);
    const live = await q("SELECT COUNT(*)::int AS n FROM app_session WHERE user_id = ? AND revoked_at_UTC IS NULL", [user.id]);
    expect(Number(live[0]!.n)).toBe(0);
  });

  test("an admin can't turn off their own login", async () => {
    const [me] = await q("SELECT id FROM app_user WHERE role = 'admin' LIMIT 1");
    expect((await admin.call("PATCH", `/api/v1/admin/users/${me!.id}`, { loginEnabled: false })).status).toBe(409);
  });
});

describe("passwords", () => {
  test("without a password a 50-character one is generated, mixing upper, lower, digit and symbol", async () => {
    const r = await admin.post("/api/v1/admin/users", { email: "us-gen@test.local", displayName: "Gen", loginEnabled: true });
    const pw: string = r.tempPassword;
    expect(pw).toHaveLength(50);
    expect(pw).toMatch(/[A-Z]/);
    expect(pw).toMatch(/[a-z]/);
    expect(pw).toMatch(/[0-9]/);
    expect(pw).toMatch(/[^A-Za-z0-9]/);
    expect(r.user.must_change_password).toBe(true);
    const login = await new TestClient().login("us-gen@test.local", pw);
    expect(login.status).toBe(200);
    expect(login.body.mustChangePassword).toBe(true);
    // Two generated passwords differ.
    const r2 = await admin.post("/api/v1/admin/users", { email: "us-gen2@test.local", displayName: "Gen 2" });
    expect(r2.tempPassword).toHaveLength(50);
    expect(r2.tempPassword).not.toBe(pw);
  });

  test("an entered password is used as is and not returned", async () => {
    const r = await admin.post("/api/v1/admin/users", {
      email: "us-pw@test.local", displayName: "Pat", password: "my-chosen-password", loginEnabled: true,
    });
    expect(r.tempPassword).toBeNull();
    expect((await new TestClient().login("us-pw@test.local", "my-chosen-password")).status).toBe(200);
    // Too short is rejected.
    expect((await admin.call("POST", "/api/v1/admin/users", { email: "us-short@test.local", displayName: "S", password: "short" })).status).toBe(422);
  });
});

describe("email", () => {
  test("email is required and must be valid", async () => {
    expect((await admin.call("POST", "/api/v1/admin/users", { displayName: "No Mail" })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/users", { displayName: "Bad", email: "not-an-email" })).status).toBe(422);
    expect((await admin.call("POST", people(p1), { displayName: "No Mail" })).status).toBe(422);
    const m = await admin.post(people(p1), { displayName: "Has Mail", email: "us-hasmail@x.test" });
    expect((await admin.call("PATCH", `${people(p1)}/${m.id}`, { email: "" })).status).toBe(422);
    expect((await admin.call("PATCH", `/api/v1/admin/users/${m.id}`, { email: "" })).status).toBe(422);
    // A duplicate active email is 409.
    expect((await admin.call("POST", "/api/v1/admin/users", { displayName: "Dup", email: "US-HasMail@x.test" })).status).toBe(409);
  });
});

describe("channels", () => {
  test("several per user, one primary, unknown type rejected, replacing the set drops removed ones", async () => {
    const { user } = await admin.post("/api/v1/admin/users", {
      email: "us-chan@test.local", displayName: "Chan",
      channels: [{ type: "slack", handle: "@chan", primary: true }, { type: "teams", handle: "chan@corp.example" }],
    });
    expect(user.channels.map((c: any) => [c.type, c.handle, c.primary])).toEqual([
      ["slack", "@chan", true], ["teams", "chan@corp.example", false],
    ]);
    expect((await admin.call("PATCH", `/api/v1/admin/users/${user.id}`, {
      channels: [{ type: "fax", handle: "123" }],
    })).status).toBe(422);
    expect((await admin.call("PATCH", `/api/v1/admin/users/${user.id}`, {
      channels: [{ type: "slack", handle: "@a", primary: true }, { type: "sms", handle: "+1 555", primary: true }],
    })).status).toBe(422);
    expect((await admin.call("PATCH", `/api/v1/admin/users/${user.id}`, {
      channels: [{ type: "slack", handle: "@a" }, { type: "slack", handle: "@A" }],
    })).status).toBe(422);
    // Failed updates changed nothing.
    expect((await admin.get(`/api/v1/admin/users/${user.id}`)).channels).toHaveLength(2);

    const upd = await admin.patch(`/api/v1/admin/users/${user.id}`, {
      channels: [{ type: "teams", handle: "chan@corp.example", primary: true }, { type: "signal", handle: "+1 555 0100" }],
    });
    expect(upd.channels.map((c: any) => [c.type, c.primary])).toEqual([["teams", true], ["signal", false]]);
    const rows = await q(
      "SELECT channel_type, archived_at_UTC FROM user_channel WHERE user_id = ? ORDER BY id", [user.id],
    );
    expect(rows.find((r) => r.channel_type === "slack")!.archived_at_UTC).not.toBeNull();
    expect(rows.filter((r) => r.archived_at_UTC == null).map((r) => r.channel_type).sort()).toEqual(["signal", "teams"]);
    // A single channel becomes primary; an empty list clears them all.
    const one = await admin.patch(`/api/v1/admin/users/${user.id}`, { channels: [{ type: "discord", handle: "chan#1" }] });
    expect(one.channels).toEqual([expect.objectContaining({ type: "discord", primary: true })]);
    expect((await admin.patch(`/api/v1/admin/users/${user.id}`, { channels: [] })).channels).toEqual([]);
  });
});

describe("project People", () => {
  test("a new email creates a user without access; an existing email reuses the user", async () => {
    const created = await ed.call("POST", people(p1), { displayName: "Nina New", email: "us-nina@x.test", org: "Vendor" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ createdUser: true, role: "none", login_enabled: false, display_name: "Nina New", org: "Vendor" });
    expect(created.body.membership_id).toBeGreaterThan(0);
    const ninaId = created.body.id;

    const { user } = await admin.post("/api/v1/admin/users", { email: "us-reuse@test.local", displayName: "Rita Reuse" });
    const reused = await ed.call("POST", people(p1), { displayName: "Another Name", email: "US-Reuse@Test.local" });
    expect(reused.status).toBe(201);
    expect(reused.body.id).toBe(user.id);
    expect(reused.body.createdUser).toBe(false);
    expect(reused.body.display_name).toBe("Rita Reuse");
    // Adding the same user again is 409; on another project it's the same user.
    const again = await ed.call("POST", people(p1), { userId: user.id });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_member");
    expect((await admin.post(people(p2), { email: "us-nina@x.test", displayName: "N" })).id).toBe(ninaId);
    const n = await q("SELECT COUNT(*)::int AS n FROM app_user WHERE lower(email) = 'us-nina@x.test'");
    expect(Number(n[0]!.n)).toBe(1);
    const projects = await admin.get<any[]>(`/api/v1/admin/users/${ninaId}/projects`);
    expect(projects.map((x) => x.project_id).sort()).toEqual([p1, p2].sort());
  });

  test("add an existing user by id; candidates skip members; bad bodies are 422", async () => {
    const { user } = await admin.post("/api/v1/admin/users", { email: "us-cand@test.local", displayName: "Cody Candidate" });
    const cand = await ed.get<any[]>(`${people(p1)}/candidates?q=cody`);
    expect(cand.map((c) => c.id)).toEqual([user.id]);
    expect((await ed.call("POST", people(p1), { userId: user.id })).status).toBe(201);
    expect(await ed.get<any[]>(`${people(p1)}/candidates?q=cody`)).toEqual([]);
    expect((await ed.call("POST", people(p1), {})).status).toBe(422);
    expect((await ed.call("POST", people(p1), { userId: 999999 })).status).toBe(422);
    expect((await ed.call("POST", people(p1), { email: "only-mail@x.test" })).status).toBe(422);
  });

  test("viewers can't add or remove people", async () => {
    expect((await viewer.call("POST", people(p1), { displayName: "V", email: "us-v@x.test" })).status).toBe(403);
    expect((await viewer.call("GET", `${people(p1)}/candidates`)).status).toBe(403);
    const someone = (await viewer.get<any[]>(people(p1)))[0]!;
    expect((await viewer.call("POST", `${people(p1)}/${someone.id}/archive`)).status).toBe(403);
  });

  test("links need an active member; removing keeps links but blocks new ones; re-adding works", async () => {
    const m = await ed.post(people(p1), { displayName: "Lena Link", email: "us-lena@x.test" });
    const sys = await ed.post(`/api/v1/projects/${p1}/systems`, { name: "Users CRM" });
    expect((await ed.call("POST", `/api/v1/projects/${p1}/raci`, {
      workItemType: "system", workItemId: sys.id, role: "C", userId: m.id,
    })).status).toBe(200);
    expect((await ed.call("POST", `/api/v1/systems/${sys.id}/people`, { userId: m.id, responsibility: "sme" })).status).toBe(200);
    expect((await ed.call("POST", `/api/v1/projects/${p1}/project-people`, { userId: m.id, role: "sponsor" })).status).toBe(200);
    const links = await ed.get(`${people(p1)}/${m.id}/links`);
    expect(links.raci).toHaveLength(1);
    expect(links.systems).toHaveLength(1);
    expect(links.projectRoles.map((r: any) => r.role)).toEqual(["sponsor"]);

    // A user who is not on p2's People list can't be linked there.
    const sys2 = await admin.post(`/api/v1/projects/${p2}/systems`, { name: "P2 CRM" });
    expect((await admin.call("POST", `/api/v1/projects/${p2}/raci`, {
      workItemType: "system", workItemId: sys2.id, role: "C", userId: m.id,
    })).status).toBe(422);
    expect((await admin.call("POST", `/api/v1/systems/${sys2.id}/people`, { userId: m.id, responsibility: "sme" })).status).toBe(422);
    expect((await admin.call("GET", `${people(p2)}/${m.id}`)).status).toBe(404);

    const removed = await ed.post(`${people(p1)}/${m.id}/archive`);
    expect(removed.archived_at_UTC).not.toBeNull();
    expect((await ed.call("POST", `${people(p1)}/${m.id}/archive`)).status).toBe(404);
    expect((await ed.get<any[]>(people(p1))).some((r) => r.id === m.id)).toBe(false);
    expect((await ed.get<any[]>(`${people(p1)}?includeFormer=true`)).some((r) => r.id === m.id)).toBe(true);
    expect((await ed.get(`${people(p1)}/${m.id}`)).archived_at_UTC).not.toBeNull();
    expect((await ed.get<any[]>(`/api/v1/projects/${p1}/raci`)).some((r) => r.user_id === m.id)).toBe(true);
    expect((await ed.call("POST", `/api/v1/projects/${p1}/raci`, {
      workItemType: "system", workItemId: sys.id, role: "I", userId: m.id,
    })).status).toBe(422);
    expect((await ed.post(`${people(p1)}/${m.id}/restore`)).archived_at_UTC).toBeNull();
    expect((await ed.call("POST", `${people(p1)}/${m.id}/restore`)).status).toBe(409);
  });

  test("an archived user stays listed with user_archived_at_UTC and can't get new links", async () => {
    const m = await ed.post(people(p1), { displayName: "Archie", email: "us-archie@x.test" });
    await admin.post(`/api/v1/admin/users/${m.id}/archive`);
    const row = (await ed.get<any[]>(people(p1))).find((r) => r.id === m.id)!;
    expect(row.user_archived_at_UTC).not.toBeNull();
    expect((await ed.call("POST", `/api/v1/projects/${p1}/project-people`, { userId: m.id, role: "sponsor" })).status).toBe(422);
  });

  test("membership changes are audited against the project_member row", async () => {
    const m = await admin.post(people(p1), { displayName: "Audrey Audit", email: "us-audit@x.test" });
    await admin.post(`${people(p1)}/${m.id}/archive`);
    const rows = await q(
      `SELECT action, entity_id, after_json FROM audit_entry
        WHERE entity_type = 'project_member' AND project_id = ? AND action IN ('create', 'archive') ORDER BY id DESC LIMIT 2`,
      [p1],
    );
    const archive = rows.find((r) => r.action === "archive")!;
    const create = rows.find((r) => r.action === "create")!;
    expect(Number(create.entity_id)).toBe(m.membership_id);
    expect(Number(archive.entity_id)).toBe(m.membership_id);
    expect(Number((typeof archive.after_json === "string" ? JSON.parse(archive.after_json) : archive.after_json)?.user_id)).toBe(m.id);
  });

  test("adding or removing people on a locked project is 409", async () => {
    const p = (await admin.post("/api/v1/projects", { name: "Users locked" })).id;
    const m = await admin.post(people(p), { displayName: "Lock", email: "us-lock@x.test" });
    await admin.post(`/api/v1/projects/${p}/lock`, { reason: "freeze" });
    expect((await admin.call("POST", people(p), { displayName: "Late", email: "us-late@x.test" })).status).toBe(409);
    expect((await admin.call("POST", `${people(p)}/${m.id}/archive`)).status).toBe(409);
  });
});

describe("integration manager", () => {
  test("a login-off, role-none user can be appointed and ends up on the People list", async () => {
    const { user } = await admin.post("/api/v1/admin/users", { email: "us-im@test.local", displayName: "Ivy Manager" });
    expect(user).toMatchObject({ role: "none", login_enabled: false });
    expect((await admin.get<any[]>(people(p2))).some((r) => r.id === user.id)).toBe(false);
    const im = await admin.put(`/api/v1/projects/${p2}/integration-manager`, { userId: user.id });
    expect(im).toMatchObject({ user_id: user.id, login_enabled: false, global_role: "none" });
    const row = (await admin.get<any[]>(people(p2))).find((r) => r.id === user.id);
    expect(row).toMatchObject({ project_access: "integration_manager", membership_id: expect.any(Number) });
    // Re-appointing adds no second membership.
    await admin.put(`/api/v1/projects/${p2}/integration-manager`, { userId: user.id });
    const n = await q("SELECT COUNT(*)::int AS n FROM project_member WHERE project_id = ? AND user_id = ?", [p2, user.id]);
    expect(Number(n[0]!.n)).toBe(1);
  });
});

describe("review fixes", () => {
  const auditRows = (type: string, id: number) =>
    q(`SELECT action, entity_id, before_json, after_json FROM audit_entry WHERE entity_type = ? AND entity_id = ? ORDER BY id`, [type, id]);

  test("a user created from the People tab is audited as an app_user create", async () => {
    const m = await ed.post(people(p1), { displayName: "Ned New", email: "us-ned@x.test" });
    const rows = await auditRows("app_user", m.id);
    expect(rows.map((r) => r.action)).toContain("create");
  });

  test("channel changes are audited per row and bump the user's updated time", async () => {
    const { user } = await admin.post("/api/v1/admin/users", {
      email: "us-chaudit@test.local", displayName: "Chan Audit", channels: [{ type: "slack", handle: "@old" }],
    });
    const before = (await q("SELECT updated_at_UTC FROM app_user WHERE id = ?", [user.id]))[0]!.updated_at_UTC;
    const [old] = await q("SELECT id FROM user_channel WHERE user_id = ? AND archived_at_UTC IS NULL", [user.id]);
    expect((await auditRows("user_channel", Number(old!.id))).map((r) => r.action)).toEqual(["create"]);
    await new Promise((r) => setTimeout(r, 10));
    await admin.patch(`/api/v1/admin/users/${user.id}`, { channels: [{ type: "teams", handle: "chan@x.test" }] });
    const archived = await auditRows("user_channel", Number(old!.id));
    expect(archived.map((r) => r.action)).toEqual(["create", "archive"]);
    expect(archived[1]!.before_json).not.toBeNull();
    const [fresh] = await q("SELECT id FROM user_channel WHERE user_id = ? AND archived_at_UTC IS NULL", [user.id]);
    expect((await auditRows("user_channel", Number(fresh!.id))).map((r) => r.action)).toEqual(["create"]);
    const after = (await q("SELECT updated_at_UTC FROM app_user WHERE id = ?", [user.id]))[0]!.updated_at_UTC;
    expect(new Date(after as string).getTime()).toBeGreaterThan(new Date(before as string).getTime());
  });

  test("blank names are rejected after trimming", async () => {
    expect((await admin.call("POST", "/api/v1/admin/users", { email: "us-blank@test.local", displayName: "   " })).status).toBe(422);
    expect((await ed.call("POST", people(p1), { email: "us-blank2@x.test", displayName: "   " })).status).toBe(422);
    const { user } = await admin.post("/api/v1/admin/users", { email: "us-blank3@test.local", displayName: "Real Name" });
    expect((await admin.call("PATCH", `/api/v1/admin/users/${user.id}`, { displayName: "  " })).status).toBe(422);
  });

  test("an integration manager can't edit someone already removed from the project", async () => {
    // Its own project, so the appointed IM is the only one.
    const pid = (await admin.post("/api/v1/projects", { name: "Users P-IM" })).id;
    const imId = await createUser("us-im-edit@test.local", "none");
    await admin.put(`/api/v1/projects/${pid}/integration-manager`, { userId: imId });
    const im = await clientFor("us-im-edit@test.local", USER_PASSWORD);
    const m = await im.post(people(pid), { displayName: "Gone Gary", email: "us-gary@x.test" });
    expect((await im.call("PATCH", `${people(pid)}/${m.id}`, { phone: "1" })).status).toBe(200);
    await im.post(`${people(pid)}/${m.id}/archive`);
    expect((await im.call("PATCH", `${people(pid)}/${m.id}`, { phone: "2" })).status).toBe(403);
    expect((await admin.call("PATCH", `${people(pid)}/${m.id}`, { phone: "3" })).status).toBe(200);
  });

});
