// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Clients, groups and role assignments: effective roles from direct, group and
// inherited client grants; the one-integration-manager rule; who may grant;
// 404 for invisible scopes and 403 for insufficient roles.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, clientFor, createClient, createGroup, createUser, grant, q, setupIntegrationFile, USER_PASSWORD,
  type TestClient,
} from "./helpers.ts";

const E = {
  cadmin: "rb-cadmin@test.local", im: "rb-im@test.local", ed: "rb-ed@test.local",
  gview: "rb-gview@test.local", outsider: "rb-out@test.local",
};
const ID: Record<keyof typeof E, number> = {} as any;
let admin: TestClient;
let acme: any, other: any;
let p1: number;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  ID.cadmin = await createUser(E.cadmin, "editor");
  ID.im = await createUser(E.im, "editor");
  ID.ed = await createUser(E.ed, "viewer");
  ID.gview = await createUser(E.gview, "viewer");
  ID.outsider = await createUser(E.outsider, "editor");
  acme = await createClient(admin, "ACME", "Acme Corp");
  other = await createClient(admin, "OTHER", "Other Ltd");
  p1 = (await admin.post("/api/v1/projects", { name: "RBAC P1", clientId: acme.id })).id;
});

const login = (email: string) => clientFor(email, USER_PASSWORD);

describe("clients", () => {
  test("admin CRUD, validation, and duplicate codes", async () => {
    expect(acme.code).toBe("ACME");
    expect(acme.my_role).toBe("client_admin");
    expect((await admin.call("POST", "/api/v1/clients", { code: "ACME", name: "Dup" })).status).toBe(409);
    expect((await admin.call("POST", "/api/v1/clients", { code: "bad code!", name: "x" })).status).toBe(422);
    const list = await admin.get<any[]>("/api/v1/clients");
    expect(list.find((c) => c.id === acme.id)!.project_count).toBe(1);
    const patched = await admin.patch(`/api/v1/clients/${other.id}`, { description: "second" });
    expect(patched.description).toBe("second");
  });

  test("non-admin cannot create clients; invisible clients are 404", async () => {
    const out = await login(E.outsider);
    expect((await out.call("POST", "/api/v1/clients", { code: "X", name: "X" })).status).toBe(403);
    expect((await out.call("GET", `/api/v1/clients/${acme.id}`)).status).toBe(404);
    expect((await out.get<any[]>("/api/v1/clients")).length).toBe(0);
  });

  test("archive is refused while the client has active projects", async () => {
    expect((await admin.call("POST", `/api/v1/clients/${acme.id}/archive`, {})).status).toBe(409);
    const tmp = await createClient(admin, "TMP");
    const archived = await admin.post(`/api/v1/clients/${tmp.id}/archive`);
    expect(archived.archived_at_UTC).not.toBeNull();
    expect((await admin.call("POST", "/api/v1/projects", { name: "x", clientId: tmp.id })).status).toBe(422);
    expect((await admin.get<any[]>("/api/v1/clients")).some((c) => c.id === tmp.id)).toBe(false);
    expect((await admin.get<any[]>("/api/v1/clients?includeArchived=true")).some((c) => c.id === tmp.id)).toBe(true);
    await admin.post(`/api/v1/clients/${tmp.id}/restore`);
  });
});

describe("projects and clients", () => {
  test("project rows carry client and IM details; ?clientId filter", async () => {
    const p = await admin.get(`/api/v1/projects/${p1}`);
    expect(p.client_id).toBe(acme.id);
    expect(p.client_name).toBe("Acme Corp");
    expect(p.my_role).toBe("integration_manager");
    const un = await admin.post("/api/v1/projects", { name: "RBAC unassigned" });
    expect(un.client_id).toBeNull();
    const inAcme = await admin.get<any[]>(`/api/v1/projects?clientId=${acme.id}`);
    expect(inAcme.map((x) => x.id)).toEqual([p1]);
    const none = await admin.get<any[]>("/api/v1/projects?clientId=none");
    expect(none.some((x) => x.id === un.id)).toBe(true);
    expect(none.some((x) => x.id === p1)).toBe(false);
    expect((await admin.get<any[]>(`/api/v1/clients/${acme.id}/projects`)).map((x) => x.id)).toEqual([p1]);
  });

  test("the creator becomes integration manager", async () => {
    const ed = await login(E.outsider);
    const own = await ed.post("/api/v1/projects", { name: "RBAC own" });
    expect(own.my_role).toBe("integration_manager");
    expect(own.im_user_id).toBe(ID.outsider);
    const im = await ed.get(`/api/v1/projects/${own.id}/integration-manager`);
    expect(im.user_id).toBe(ID.outsider);
    // A global editor without a client role may not create inside a client.
    expect((await ed.call("POST", "/api/v1/projects", { name: "x", clientId: acme.id })).status).toBe(403);
    // ...nor move a project into one.
    expect((await ed.call("PATCH", `/api/v1/projects/${own.id}`, { clientId: acme.id })).status).toBe(403);
  });
});

describe("client grants", () => {
  test("client_admin sees the client's projects as integration manager and may grant", async () => {
    await grant(admin, { clientId: acme.id }, { userId: ID.cadmin }, "client_admin");
    const ca = await login(E.cadmin);
    const me = await ca.get("/api/v1/auth/me");
    expect(me.clients).toEqual([{ clientId: acme.id, role: "client_admin" }]);
    expect(me.projects).toEqual(expect.arrayContaining([{ projectId: p1, role: "integration_manager" }]));
    expect((await ca.get(`/api/v1/clients/${acme.id}`)).my_role).toBe("client_admin");
    expect((await ca.get(`/api/v1/projects/${p1}`)).my_role).toBe("integration_manager");
    // client_admin may create projects in the client, but not edit another client.
    const p = await ca.post("/api/v1/projects", { name: "RBAC by cadmin", clientId: acme.id });
    expect(p.client_id).toBe(acme.id);
    expect((await ca.call("PATCH", `/api/v1/clients/${other.id}`, { name: "nope" })).status).toBe(404);
    expect((await ca.call("PATCH", `/api/v1/projects/${p.id}`, { clientId: other.id })).status).toBe(403);
    // Directory pickers are open to people who manage something.
    expect((await ca.get<any[]>("/api/v1/directory/users?q=rb-")).length).toBe(5);
    const viewer = await login(E.gview);
    expect((await viewer.call("GET", "/api/v1/directory/users")).status).toBe(403);
  });

  test("client grants are listed as inherited on the project", async () => {
    const roles = await admin.get<any[]>(`/api/v1/projects/${p1}/roles`);
    const inh = roles.find((r) => r.user_id === ID.cadmin)!;
    expect(inh.inherited).toBe(true);
    expect(inh.scope_type).toBe("client");
    const direct = roles.find((r) => r.role === "integration_manager")!;
    expect(direct.inherited).toBe(false);
  });

  test("client_admin is only valid at client scope; IM only at project scope", async () => {
    expect((await admin.call("POST", `/api/v1/projects/${p1}/roles`,
      { principalType: "user", userId: ID.ed, role: "client_admin" })).status).toBe(422);
    expect((await admin.call("POST", `/api/v1/clients/${acme.id}/roles`,
      { principalType: "user", userId: ID.ed, role: "integration_manager" })).status).toBe(422);
  });
});

describe("group grants", () => {
  test("group viewer on a client grants view on its projects; archiving removes access", async () => {
    const g = await createGroup(admin, "RBAC viewers", [ID.gview]);
    const gv = await login(E.gview);
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(404);
    const ra = await grant(admin, { clientId: acme.id }, { groupId: g.id }, "viewer");
    expect(ra.group_name).toBe("RBAC viewers");
    expect((await gv.get(`/api/v1/projects/${p1}`)).my_role).toBe("viewer");
    expect((await gv.call("PATCH", `/api/v1/projects/${p1}`, { name: "nope" })).status).toBe(403);
    expect((await gv.get(`/api/v1/clients/${acme.id}`)).my_role).toBe("viewer");

    const access = await admin.get<any[]>(`/api/v1/admin/users/${ID.gview}/access`);
    expect(access).toEqual([expect.objectContaining({ source: "group", group_name: "RBAC viewers", scope_type: "client", role: "viewer" })]);

    // Removing the membership removes access...
    const [mem] = await admin.get<any[]>(`/api/v1/admin/groups/${g.id}/members`);
    await admin.post(`/api/v1/admin/groups/${g.id}/members/${mem.id}/archive`);
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(404);
    // ...and so does revoking the grant.
    await admin.post(`/api/v1/admin/groups/${g.id}/members`, { userId: ID.gview });
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(200);
    await admin.post(`/api/v1/roles/${ra.id}/archive`);
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(404);
    await admin.post(`/api/v1/roles/${ra.id}/restore`);
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(200);
    // ...and archiving the group.
    await admin.post(`/api/v1/admin/groups/${g.id}/archive`);
    expect((await gv.call("GET", `/api/v1/projects/${p1}`)).status).toBe(404);
    await admin.post(`/api/v1/admin/groups/${g.id}/restore`);
  });

  test("effective role is the highest of direct and group grants", async () => {
    const g = await createGroup(admin, "RBAC editors", [ID.ed]);
    await admin.post(`/api/v1/projects/${p1}/members`, { email: E.ed, role: "viewer" });
    const ed = await login(E.ed);
    expect((await ed.get(`/api/v1/projects/${p1}`)).my_role).toBe("viewer");
    await grant(admin, { projectId: p1 }, { groupId: g.id }, "editor");
    expect((await ed.get(`/api/v1/projects/${p1}`)).my_role).toBe("editor");
    expect((await ed.call("PATCH", `/api/v1/projects/${p1}`, { name: "RBAC P1" })).status).toBe(200);
    // Duplicate grant for the same principal and scope → 409.
    expect((await admin.call("POST", `/api/v1/projects/${p1}/roles`,
      { principalType: "group", groupId: g.id, role: "viewer" })).status).toBe(409);
  });

  test("a group can't be integration manager", async () => {
    const g = await createGroup(admin, "RBAC no-im");
    expect((await admin.call("POST", `/api/v1/projects/${p1}/roles`,
      { principalType: "group", groupId: g.id, role: "integration_manager" })).status).toBe(422);
  });
});

describe("integration manager", () => {
  test("exactly one per project; appoint adds them to People; only admin/client_admin may appoint", async () => {
    const cur = await admin.get(`/api/v1/projects/${p1}/integration-manager`);
    expect(cur.user_id).not.toBe(ID.im);
    // A second IM via the roles API is refused.
    expect((await admin.call("POST", `/api/v1/projects/${p1}/roles`,
      { principalType: "user", userId: ID.im, role: "integration_manager" })).status).toBe(409);

    // Editors and IMs may not appoint.
    const ed = await login(E.ed);
    expect((await ed.call("PUT", `/api/v1/projects/${p1}/integration-manager`, { userId: ID.im })).status).toBe(403);
    // Outsiders don't see the project.
    const out = await login(E.outsider);
    expect((await out.call("GET", `/api/v1/projects/${p1}/integration-manager`)).status).toBe(404);

    const ca = await login(E.cadmin);
    const appointed = await ca.put(`/api/v1/projects/${p1}/integration-manager`, { userId: ID.im });
    expect(appointed.user_id).toBe(ID.im);
    expect(appointed.email).toBe(E.im);
    // Appointing also puts the user on the project's People list.
    const onList = await q(
      "SELECT 1 FROM project_member WHERE project_id = ? AND user_id = ? AND archived_at_UTC IS NULL", [p1, ID.im],
    );
    expect(onList.length).toBe(1);
    const active = await q(
      "SELECT COUNT(*)::int AS n FROM role_assignment WHERE project_id = ? AND role = 'integration_manager' AND archived_at_UTC IS NULL",
      [p1],
    );
    expect(Number(active[0]!.n)).toBe(1);
    expect((await admin.get(`/api/v1/projects/${p1}`)).im_user_id).toBe(ID.im);

    // The new IM manages members (editor/viewer only) but can't change the IM role.
    const im = await login(E.im);
    expect((await im.get(`/api/v1/projects/${p1}`)).my_role).toBe("integration_manager");
    const m = await im.post(`/api/v1/projects/${p1}/members`, { email: E.outsider, role: "viewer" });
    expect(m.role).toBe("viewer");
    expect((await im.call("POST", `/api/v1/projects/${p1}/members`, { email: E.gview, role: "integration_manager" })).status).toBe(422);
    expect((await im.call("PUT", `/api/v1/projects/${p1}/integration-manager`, { userId: ID.ed })).status).toBe(403);
    const mine = (await im.get<any[]>(`/api/v1/projects/${p1}/members`)).find((x) => x.user_id === ID.im)!;
    expect(mine.role).toBe("integration_manager");
    expect((await im.call("PATCH", `/api/v1/projects/${p1}/members/${mine.id}`, { role: "viewer" })).status).toBe(409);
    expect((await im.call("POST", `/api/v1/roles/${mine.id}/archive`, {})).status).toBe(403);

    // Re-appointing the same user is a no-op; an unknown project has no IM.
    expect((await ca.put(`/api/v1/projects/${p1}/integration-manager`, { userId: ID.im })).user_id).toBe(ID.im);
    const fresh = await admin.post("/api/v1/projects", { name: "RBAC IM null" });
    await admin.post(`/api/v1/roles/${(await admin.get<any[]>(`/api/v1/projects/${fresh.id}/roles`))[0].id}/archive`);
    expect(await admin.get(`/api/v1/projects/${fresh.id}/integration-manager`)).toBeNull();
  });
});

describe("auth/me", () => {
  test("lists effective project roles and managed projects", async () => {
    const im = await login(E.im);
    const me = await im.get("/api/v1/auth/me");
    expect(me.mustChangePassword).toBe(false);
    expect(me.projects).toEqual(expect.arrayContaining([{ projectId: p1, role: "integration_manager" }]));
    const out = await login(E.outsider);
    const meOut = await out.get("/api/v1/auth/me");
    expect(meOut.projects).toEqual(expect.arrayContaining([{ projectId: p1, role: "viewer" }]));
    expect(meOut.clients).toEqual([]);
  });
});
