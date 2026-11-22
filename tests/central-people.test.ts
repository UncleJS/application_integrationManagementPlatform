// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Central people: global contacts and client contacts that projects use
// through a membership instead of copying rows. Covers the directory routes
// and their permissions, adding/removing members, directory search, links to
// members (RACI, systems, project roles), the central_person guard on the
// project routes, promotion and the integration manager's global person.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, clientFor, createClient, createUser, grant, q, setupIntegrationFile, USER_PASSWORD, type TestClient,
} from "./helpers.ts";

const E = {
  cadmin: "cp-cadmin@test.local", ed: "cp-ed@test.local", viewer: "cp-viewer@test.local",
  out: "cp-out@test.local", im: "cp-im@test.local", picked: "cp-picked@test.local",
};
let ID: Record<keyof typeof E, number>;
let admin: TestClient, cadmin: TestClient, ed: TestClient, viewer: TestClient, outsider: TestClient;
let clientA: number, clientB: number;
let p1: number, p2: number, pB: number;
let globalId: number, clientContactId: number;

const people = (pid: number) => `/api/v1/projects/${pid}/people`;
const members = (pid: number) => `/api/v1/projects/${pid}/people/members`;
const directory = (pid: number, qs = "") => `/api/v1/projects/${pid}/people/directory${qs}`;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  ID = {
    cadmin: await createUser(E.cadmin, "editor"),
    ed: await createUser(E.ed, "editor"),
    viewer: await createUser(E.viewer, "viewer"),
    out: await createUser(E.out, "editor"),
    im: await createUser(E.im, "editor"),
    picked: await createUser(E.picked, "viewer"),
  };
  clientA = (await createClient(admin, "CPA", "Central A")).id;
  clientB = (await createClient(admin, "CPB", "Central B")).id;
  await grant(admin, { clientId: clientA }, { userId: ID.cadmin }, "client_admin");
  p1 = (await admin.post("/api/v1/projects", { name: "Central P1", clientId: clientA })).id;
  p2 = (await admin.post("/api/v1/projects", { name: "Central P2", clientId: clientA })).id;
  pB = (await admin.post("/api/v1/projects", { name: "Central PB", clientId: clientB })).id;
  for (const p of [p1, p2]) {
    await admin.post(`/api/v1/projects/${p}/members`, { email: E.ed, role: "editor" });
    await admin.post(`/api/v1/projects/${p}/members`, { email: E.viewer, role: "viewer" });
  }
  cadmin = await clientFor(E.cadmin, USER_PASSWORD);
  ed = await clientFor(E.ed, USER_PASSWORD);
  viewer = await clientFor(E.viewer, USER_PASSWORD);
  outsider = await clientFor(E.out, USER_PASSWORD);
});

describe("directory", () => {
  test("only a platform admin creates global contacts; everyone can read them", async () => {
    expect((await ed.call("POST", "/api/v1/people", { fullName: "Nope" })).status).toBe(403);
    const g = await admin.post("/api/v1/people", { fullName: "Gail Global", email: "gail@vendor.example", org: "Vendor" });
    expect(g).toMatchObject({ scope_type: "global", project_id: null, client_id: null, full_name: "Gail Global", member_project_count: 0 });
    globalId = g.id;
    expect((await outsider.get<any[]>("/api/v1/people")).map((r) => r.id)).toContain(globalId);
    expect((await ed.call("PATCH", `/api/v1/people/${globalId}`, { phone: "1" })).status).toBe(403);
    expect((await admin.patch(`/api/v1/people/${globalId}`, { phone: "+1 555" })).phone).toBe("+1 555");
  });

  test("client contacts: client_admin writes, client members read, outsiders get 404", async () => {
    const c = await cadmin.post(`/api/v1/clients/${clientA}/people`, { fullName: "Carl Client", email: "carl@a.example" });
    expect(c).toMatchObject({ scope_type: "client", client_id: clientA, project_id: null });
    clientContactId = c.id;
    expect((await ed.get<any[]>(`/api/v1/clients/${clientA}/people`)).map((r) => r.id)).toEqual([clientContactId]);
    expect((await ed.call("POST", `/api/v1/clients/${clientA}/people`, { fullName: "X" })).status).toBe(403);
    expect((await outsider.call("GET", `/api/v1/clients/${clientA}/people`)).status).toBe(404);
    // Not reachable under another client or as a global contact.
    expect((await admin.call("GET", `/api/v1/clients/${clientB}/people/${clientContactId}`)).status).toBe(404);
    expect((await admin.call("GET", `/api/v1/people/${clientContactId}`)).status).toBe(404);
  });

  test("archive / restore in the directory", async () => {
    const t = await admin.post("/api/v1/people", { fullName: "Temp Global" });
    expect((await admin.post(`/api/v1/people/${t.id}/archive`)).archived_at_UTC).not.toBeNull();
    expect((await admin.call("POST", `/api/v1/people/${t.id}/archive`)).status).toBe(409);
    expect((await admin.get<any[]>("/api/v1/people")).map((r) => r.id)).not.toContain(t.id);
    expect((await admin.get<any[]>("/api/v1/people?includeArchived=true")).map((r) => r.id)).toContain(t.id);
    expect((await admin.post(`/api/v1/people/${t.id}/restore`)).archived_at_UTC).toBeNull();
  });
});

describe("membership", () => {
  test("directory search offers global + own client contacts and users", async () => {
    const all = await ed.get<any[]>(directory(p1, "?limit=50"));
    const personIds = all.filter((c) => c.kind === "person").map((c) => c.personId);
    expect(personIds).toContain(globalId);
    expect(personIds).toContain(clientContactId);
    const picked = all.find((c) => c.kind === "user" && c.userId === ID.picked);
    expect(picked).toMatchObject({ kind: "user", email: E.picked, personId: null });
    // pB belongs to another client: no client A contact there.
    const b = await admin.get<any[]>(directory(pB, "?limit=50"));
    expect(b.some((c) => c.personId === clientContactId)).toBe(false);
    // q matches name or email, case-insensitive.
    const byQ = await ed.get<any[]>(directory(p1, "?q=GAIL"));
    expect(byQ.map((c) => c.personId)).toEqual([globalId]);
    // Viewers can't search.
    expect((await viewer.call("GET", directory(p1))).status).toBe(403);
  });

  test("add a global and a client contact to two projects", async () => {
    for (const p of [p1, p2]) {
      const r = await ed.call("POST", members(p), { personId: globalId });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ personId: globalId });
      expect(r.body.membershipId).toBeGreaterThan(0);
      expect((await ed.call("POST", members(p), { personId: clientContactId })).status).toBe(201);
    }
    const again = await ed.call("POST", members(p1), { personId: globalId });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_member");
    const list = await ed.get<any[]>(people(p1));
    const g = list.find((r) => r.id === globalId)!;
    expect(g).toMatchObject({ scope_type: "global", client_id: null });
    expect(g.membership_id).toBeGreaterThan(0);
    expect(list.find((r) => r.id === clientContactId)).toMatchObject({ scope_type: "client", client_id: clientA });
    // Already-members are no longer offered.
    const cand = await ed.get<any[]>(directory(p1, "?limit=50"));
    expect(cand.some((c) => c.personId === globalId || c.personId === clientContactId)).toBe(false);
    const projects = await admin.get<any[]>(`/api/v1/people/${globalId}/projects`);
    expect(projects.map((x) => x.project_id).sort()).toEqual([p1, p2].sort());
    expect((await admin.get(`/api/v1/people/${globalId}`)).member_project_count).toBe(2);
  });

  test("a client contact of another client, a project person and bad bodies are 422", async () => {
    expect((await admin.call("POST", members(pB), { personId: clientContactId })).status).toBe(422);
    const own = await admin.post(people(p2), { fullName: "P2 Own" });
    expect((await admin.call("POST", members(p1), { personId: own.id })).status).toBe(422);
    const ownHere = await admin.call("POST", members(p2), { personId: own.id });
    expect(ownHere.status).toBe(409);
    expect(ownHere.body.error).toBe("already_member");
    expect((await admin.call("POST", members(p1), {})).status).toBe(422);
    expect((await admin.call("POST", members(p1), { personId: globalId, userId: ID.picked })).status).toBe(422);
    const archived = await admin.post("/api/v1/people", { fullName: "Gone Global" });
    await admin.post(`/api/v1/people/${archived.id}/archive`);
    expect((await admin.call("POST", members(p1), { personId: archived.id })).status).toBe(422);
  });

  test("add a user: creates their global person once", async () => {
    const r = await ed.call("POST", members(p1), { userId: ID.picked });
    expect(r.status).toBe(201);
    const pid = r.body.personId;
    const [row] = await q("SELECT scope_type, user_id, full_name, email FROM person WHERE id = ?", [pid]);
    expect(row).toMatchObject({ scope_type: "global", full_name: "cp-picked", email: E.picked });
    expect(Number(row!.user_id)).toBe(ID.picked);
    // On p2 the same user maps to the same person, offered with its personId.
    const cand = (await ed.get<any[]>(directory(p2, "?q=cp-picked"))).find((c) => c.kind === "user");
    expect(cand).toMatchObject({ userId: ID.picked, personId: pid });
    const r2 = await ed.post(members(p2), { userId: ID.picked });
    expect(r2.personId).toBe(pid);
    expect((await ed.call("POST", members(p2), { userId: ID.picked })).status).toBe(409);
    expect((await ed.get<any[]>(directory(p2, "?q=cp-picked"))).length).toBe(0);
    const n = await q("SELECT COUNT(*)::int AS n FROM person WHERE user_id = ?", [ID.picked]);
    expect(Number(n[0]!.n)).toBe(1);
  });

  test("viewers can't add or remove members", async () => {
    expect((await viewer.call("POST", members(p1), { personId: globalId })).status).toBe(403);
    const m = (await ed.get<any[]>(people(p1))).find((r) => r.id === globalId)!;
    expect((await viewer.call("POST", `${members(p1)}/${m.membership_id}/archive`)).status).toBe(403);
  });
});

describe("links to members", () => {
  test("RACI, system and project-role links accept a member; a non-member is 422", async () => {
    const sys = await admin.post(`/api/v1/projects/${p1}/systems`, { name: "Central CRM" });
    expect((await ed.call("POST", `/api/v1/projects/${p1}/raci`, {
      workItemType: "system", workItemId: sys.id, role: "C", personId: globalId,
    })).status).toBe(200);
    expect((await ed.call("POST", `/api/v1/systems/${sys.id}/people`, { personId: clientContactId, responsibility: "sme" })).status).toBe(200);
    expect((await ed.call("POST", `/api/v1/projects/${p1}/project-people`, { personId: globalId, role: "sponsor" })).status).toBe(200);
    const links = await ed.get(`${people(p1)}/${globalId}/links`);
    expect(links.raci.length).toBe(1);
    expect(links.projectRoles.map((r: any) => r.role)).toEqual(["sponsor"]);
    expect((await ed.get(`${people(p1)}/${clientContactId}/links`)).systems.length).toBe(1);
    // pB has no membership for the global contact.
    const sysB = await admin.post(`/api/v1/projects/${pB}/systems`, { name: "B CRM" });
    expect((await admin.call("POST", `/api/v1/projects/${pB}/raci`, {
      workItemType: "system", workItemId: sysB.id, role: "C", personId: globalId,
    })).status).toBe(422);
    expect((await admin.call("POST", `/api/v1/systems/${sysB.id}/people`, { personId: globalId, responsibility: "sme" })).status).toBe(422);
    expect((await admin.call("GET", `${people(pB)}/${globalId}`)).status).toBe(404);
    expect((await admin.call("GET", `${people(pB)}/${globalId}/links`)).status).toBe(404);
  });

  test("the relationship map shows members", async () => {
    const map = await ed.get(`/api/v1/projects/${p1}/relationship-map`);
    expect(map.nodes.some((n: any) => n.key === `person:${clientContactId}`)).toBe(true);
    expect(map.edges.some((e: any) => e.from === `person:${clientContactId}`)).toBe(true);
  });

  test("central rows are read-only on the project route (409 central_person)", async () => {
    for (const [m, sub, body] of [["PATCH", "", { phone: "2" }], ["POST", "/archive", undefined], ["POST", "/restore", undefined]] as const) {
      const r = await ed.call(m, `${people(p1)}/${globalId}${sub}`, body);
      expect(r.status).toBe(409);
      expect(r.body.error).toBe("central_person");
    }
    expect((await ed.get(`${people(p1)}/${globalId}`)).scope_type).toBe("global");
  });

  test("a centrally archived member stays listed with its archived_at_UTC and can't get new links", async () => {
    const t = await admin.post("/api/v1/people", { fullName: "Archie Member" });
    await ed.post(members(p1), { personId: t.id });
    await admin.post(`/api/v1/people/${t.id}/archive`);
    const row = (await ed.get<any[]>(people(p1))).find((r) => r.id === t.id)!;
    expect(row.archived_at_UTC).not.toBeNull();
    expect((await ed.call("POST", `/api/v1/projects/${p1}/project-people`, { personId: t.id, role: "sponsor" })).status).toBe(422);
  });

  test("removing a membership keeps links; the person stays readable but can't be linked again", async () => {
    const m = (await ed.get<any[]>(people(p2))).find((r) => r.id === globalId)!;
    const sys = await admin.post(`/api/v1/projects/${p2}/systems`, { name: "P2 CRM" });
    await ed.post(`/api/v1/projects/${p2}/raci`, { workItemType: "system", workItemId: sys.id, role: "I", personId: globalId });
    const removed = await ed.post(`${members(p2)}/${m.membership_id}/archive`);
    expect(removed.archived_at_UTC).not.toBeNull();
    expect((await ed.call("POST", `${members(p2)}/${m.membership_id}/archive`)).status).toBe(409);
    expect((await ed.call("POST", `${members(p1)}/${m.membership_id}/archive`)).status).toBe(404);
    expect((await ed.get<any[]>(people(p2))).some((r) => r.id === globalId)).toBe(false);
    const got = await ed.get(`${people(p2)}/${globalId}`);
    expect(got.membership_id).toBeNull();
    expect((await ed.get<any[]>(`/api/v1/projects/${p2}/raci`)).some((r) => r.person_id === globalId)).toBe(true);
    expect((await ed.call("POST", `/api/v1/projects/${p2}/raci`, {
      workItemType: "system", workItemId: sys.id, role: "C", personId: globalId,
    })).status).toBe(422);
    // Re-adding works.
    expect((await ed.call("POST", members(p2), { personId: globalId })).status).toBe(201);
  });
});

describe("locked project", () => {
  test("adding or removing members on a locked project is 409", async () => {
    const p = (await admin.post("/api/v1/projects", { name: "Central locked", clientId: clientA })).id;
    const added = await admin.post(members(p), { personId: clientContactId });
    await admin.post(`/api/v1/projects/${p}/lock`, { reason: "freeze" });
    expect((await admin.call("POST", members(p), { personId: globalId })).status).toBe(409);
    expect((await admin.call("POST", `${members(p)}/${added.membershipId}/archive`)).status).toBe(409);
  });
});

describe("promote", () => {
  test("client_admin promotes an own person to a client contact; it stays on the project", async () => {
    const own = await ed.post(people(p1), { fullName: "Olive Own", email: "olive@a.example" });
    // A project editor alone may not promote.
    expect((await ed.call("POST", `${people(p1)}/${own.id}/promote`, { scope: "client" })).status).toBe(403);
    await admin.post(`/api/v1/projects/${p1}/members`, { email: E.cadmin, role: "editor" }).catch(() => undefined);
    const r = await cadmin.post(`${people(p1)}/${own.id}/promote`, { scope: "client" });
    expect(r).toMatchObject({ id: own.id, scope_type: "client", client_id: clientA, project_id: null });
    expect(r.membership_id).toBeGreaterThan(0);
    expect((await ed.get<any[]>(people(p1))).find((x) => x.id === own.id)?.scope_type).toBe("client");
    expect((await ed.get<any[]>(`/api/v1/clients/${clientA}/people`)).map((x) => x.id)).toContain(own.id);
    // Now central: promoting again / editing via the project is 409.
    expect((await admin.call("POST", `${people(p1)}/${own.id}/promote`, { scope: "global" })).body.error).toBe("central_person");
  });

  test("global promotion needs a platform admin; a duplicate user person is 409", async () => {
    const own = await ed.post(people(p2), { fullName: "Glen Own" });
    expect((await cadmin.call("POST", `${people(p2)}/${own.id}/promote`, { scope: "global" })).status).toBe(403);
    const g = await admin.post(`${people(p2)}/${own.id}/promote`, { scope: "global" });
    expect(g).toMatchObject({ scope_type: "global", project_id: null, client_id: null });
    // An own person linked to a user who already has a global person.
    const linked = await admin.post(people(pB), { fullName: "Picked Twin" });
    await q("UPDATE person SET user_id = ? WHERE id = ?", [ID.picked, linked.id]);
    const dup = await admin.call("POST", `${people(pB)}/${linked.id}/promote`, { scope: "global" });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe("duplicate_user_person");
    // A person of another project is 404.
    expect((await admin.call("POST", `${people(p1)}/${linked.id}/promote`, { scope: "global" })).status).toBe(404);
  });
});

describe("integration manager", () => {
  test("the same user appointed on two projects reuses one global person", async () => {
    const a = await admin.put(`/api/v1/projects/${p1}/integration-manager`, { userId: ID.im });
    const b = await admin.put(`/api/v1/projects/${p2}/integration-manager`, { userId: ID.im });
    expect(a.person_id).toBeGreaterThan(0);
    expect(b.person_id).toBe(a.person_id);
    const rows = await q("SELECT id, scope_type FROM person WHERE user_id = ?", [ID.im]);
    expect(rows.length).toBe(1);
    expect(rows[0]!.scope_type).toBe("global");
    for (const p of [p1, p2]) {
      expect((await admin.get<any[]>(people(p))).find((r) => r.id === a.person_id)?.membership_id).toBeGreaterThan(0);
    }
    // Re-appointing doesn't add a second membership.
    await admin.put(`/api/v1/projects/${p1}/integration-manager`, { userId: ID.im });
    const n = await q("SELECT COUNT(*)::int AS n FROM project_person_member WHERE project_id = ? AND person_id = ?", [p1, a.person_id]);
    expect(Number(n[0]!.n)).toBe(1);
  });

  test("an own person with the user's email is linked instead", async () => {
    const own = await admin.post(people(pB), { fullName: "Out Sider", email: E.out });
    const r = await admin.put(`/api/v1/projects/${pB}/integration-manager`, { userId: ID.out });
    expect(r.person_id).toBe(own.id);
  });
});
