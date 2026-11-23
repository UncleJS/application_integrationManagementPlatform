// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Person role options: the allowed values of project_user_role.role are the
// built-in roles + the client's options + the project's own options. Covers
// who may manage each layer, locks, duplicates, inherited codes, the merged
// /effective list and validation of project-people writes.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, clientFor, createClient, createUser, grant, setupIntegrationFile, USER_PASSWORD, type TestClient,
} from "./helpers.ts";
import { PROJECT_USER_ROLE } from "../src/shared/enums.ts";

const E = {
  cadmin: "pro-cadmin@test.local", im: "pro-im@test.local", ed: "pro-ed@test.local", out: "pro-out@test.local",
};
let admin: TestClient, cadmin: TestClient, im: TestClient, ed: TestClient, outsider: TestClient;
let clientId: number;
let projId: number;      // in the client; `im` is its integration manager, `ed` an editor
let sibling: number;     // another project of the same client
let loose: number;       // a project without a client
let userId: number;

const cPath = (sub = "") => `/api/v1/clients/${clientId}/project-role-options${sub}`;
const pPath = (sub = "", id = projId) => `/api/v1/projects/${id}/project-role-options${sub}`;
const effective = (id = projId) => admin.get<any[]>(pPath("/effective", id));
const assign = (role: string, c: TestClient = admin, id = projId, pid = userId) =>
  c.call("POST", `/api/v1/projects/${id}/project-people`, { userId: pid, role });

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  const ids = {
    cadmin: await createUser(E.cadmin, "editor"),
    im: await createUser(E.im, "editor"),
    ed: await createUser(E.ed, "editor"),
    out: await createUser(E.out, "viewer"),
  };
  clientId = (await createClient(admin, "PRO", "Role options client")).id;
  await grant(admin, { clientId }, { userId: ids.cadmin }, "client_admin");
  // A client editor may create projects there and becomes their integration manager.
  await grant(admin, { clientId }, { userId: ids.im }, "editor");
  im = await clientFor(E.im, USER_PASSWORD);
  projId = (await im.post("/api/v1/projects", { name: "Role options P", clientId })).id;
  await im.post(`/api/v1/projects/${projId}/members`, { email: E.ed, role: "editor" });
  sibling = (await admin.post("/api/v1/projects", { name: "Role options sibling", clientId })).id;
  loose = (await admin.post("/api/v1/projects", { name: "Role options loose" })).id;
  userId = (await admin.post(`/api/v1/projects/${projId}/people`, { displayName: "Rita Roles", email: "rita@x.test" })).id;
  cadmin = await clientFor(E.cadmin, USER_PASSWORD);
  ed = await clientFor(E.ed, USER_PASSWORD);
  outsider = await clientFor(E.out, USER_PASSWORD);
});

describe("client options", () => {
  test("client_admin adds one; row shape is snake_case", async () => {
    const o = await cadmin.post(cPath(), { code: "change_manager", label: "Change manager", sortOrder: 2 });
    expect(o).toMatchObject({
      scope_type: "client", client_id: clientId, project_id: null, code: "change_manager",
      label: "Change manager", sort_order: 2, archived_at_UTC: null,
    });
    expect(o.id).toBeGreaterThan(0);
    expect(o.created_at_UTC).toBeTruthy();
    expect(o.updated_at_UTC).toBeTruthy();
    await admin.post(cPath(), { code: "auditor", label: "Auditor", sortOrder: 1 });
  });

  test("a client editor and an integration manager can read but not write", async () => {
    expect((await im.get<any[]>(cPath())).map((o) => o.code)).toEqual(["auditor", "change_manager"]);
    expect((await im.call("POST", cPath(), { code: "x_role", label: "X" })).status).toBe(403);
    const first = (await im.get<any[]>(cPath()))[0];
    expect((await im.call("PATCH", cPath(`/${first.id}`), { label: "Y" })).status).toBe(403);
    expect((await im.call("POST", cPath(`/${first.id}/archive`))).status).toBe(403);
  });

  test("an outsider gets 404", async () => {
    expect((await outsider.call("GET", cPath())).status).toBe(404);
    expect((await outsider.call("POST", cPath(), { code: "x_role", label: "X" })).status).toBe(404);
  });

  test("bad code format, empty label, built-in code and duplicates are rejected", async () => {
    for (const code of ["Change", "1abc", "has-dash", "a".repeat(65), "_x"]) {
      expect((await cadmin.call("POST", cPath(), { code, label: "Bad" })).status).toBe(422);
    }
    expect((await cadmin.call("POST", cPath(), { code: "ok_code", label: "   " })).status).toBe(422);
    expect((await cadmin.call("POST", cPath(), { code: "ok_code", label: "" })).status).toBe(422);
    const inh = await cadmin.call("POST", cPath(), { code: "sponsor", label: "Sponsor again" });
    expect(inh.status).toBe(422);
    expect(inh.body.error).toBe("role_code_inherited");
    expect((await cadmin.call("POST", cPath(), { code: "change_manager", label: "Dup" })).status).toBe(409);
  });

  test("PATCH relabels and reorders; the code never changes", async () => {
    const o = (await cadmin.get<any[]>(cPath())).find((x) => x.code === "auditor")!;
    const r = await cadmin.patch(cPath(`/${o.id}`), { label: "External auditor", sortOrder: 5, code: "nope" });
    expect(r).toMatchObject({ code: "auditor", label: "External auditor", sort_order: 5 });
    expect((await cadmin.get<any[]>(cPath())).map((x) => x.code)).toEqual(["change_manager", "auditor"]);
  });
});

describe("project options", () => {
  test("integration manager adds one; an editor gets 403, an outsider 404", async () => {
    const o = await im.post(pPath(), { code: "cutover_lead", label: "Cutover lead" });
    expect(o).toMatchObject({ scope_type: "project", client_id: null, project_id: projId, code: "cutover_lead" });
    expect((await ed.call("POST", pPath(), { code: "other_role", label: "Other" })).status).toBe(403);
    expect((await ed.call("PATCH", pPath(`/${o.id}`), { label: "Z" })).status).toBe(403);
    expect((await ed.call("POST", pPath(`/${o.id}/archive`))).status).toBe(403);
    expect((await ed.get<any[]>(pPath())).map((x) => x.code)).toEqual(["cutover_lead"]);
    expect((await outsider.call("GET", pPath())).status).toBe(404);
  });

  test("duplicate → 409; built-in or client code → 422 role_code_inherited; bad format → 422", async () => {
    expect((await im.call("POST", pPath(), { code: "cutover_lead", label: "Dup" })).status).toBe(409);
    for (const code of ["tester", "change_manager"]) {
      const r = await im.call("POST", pPath(), { code, label: "Inherited" });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("role_code_inherited");
    }
    expect((await im.call("POST", pPath(), { code: "Bad Code", label: "Bad" })).status).toBe(422);
  });

  test("an option is only reachable through its own parent", async () => {
    const proj = (await im.get<any[]>(pPath()))[0];
    const cli = (await admin.get<any[]>(cPath()))[0];
    expect((await admin.call("PATCH", pPath(`/${proj.id}`, sibling), { label: "X" })).status).toBe(404);
    expect((await admin.call("POST", pPath(`/${proj.id}/archive`, sibling))).status).toBe(404);
    // A client row is not a project row, and vice versa.
    expect((await admin.call("PATCH", pPath(`/${cli.id}`), { label: "X" })).status).toBe(404);
    expect((await admin.call("PATCH", cPath(`/${proj.id}`), { label: "X" })).status).toBe(404);
  });
});

describe("effective list", () => {
  test("built-ins in enum order, then client, then project options", async () => {
    const r = await effective();
    expect(r.slice(0, PROJECT_USER_ROLE.length).map((x) => x.code)).toEqual([...PROJECT_USER_ROLE]);
    expect(r.slice(0, PROJECT_USER_ROLE.length).every((x) => x.source === "builtin")).toBe(true);
    expect(r.find((x) => x.code === "system_sme")).toEqual({ code: "system_sme", label: "System SME", source: "builtin" });
    expect(r.slice(PROJECT_USER_ROLE.length)).toEqual([
      { code: "change_manager", label: "Change manager", source: "client" },
      { code: "auditor", label: "External auditor", source: "client" },
      { code: "cutover_lead", label: "Cutover lead", source: "project" },
    ]);
    expect((await ed.get<any[]>(pPath("/effective"))).length).toBe(r.length);
  });

  test("a sibling project sees the client options only; a project without client only built-ins", async () => {
    expect((await effective(sibling)).slice(PROJECT_USER_ROLE.length).map((x) => x.code)).toEqual(["change_manager", "auditor"]);
    expect((await effective(loose)).map((x) => x.code)).toEqual([...PROJECT_USER_ROLE]);
    expect((await outsider.call("GET", pPath("/effective"))).status).toBe(404);
  });
});

describe("project-people role validation", () => {
  let linkId: number;

  test("built-in, client and project roles are accepted; anything else is 422", async () => {
    for (const role of ["sponsor", "change_manager", "cutover_lead"]) expect((await assign(role, ed)).status).toBe(200);
    const bad = await assign("chief_vibes_officer", ed);
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("unknown_project_role");
    // Another project's option is not allowed here.
    expect((await assign("cutover_lead", admin, sibling,
      (await admin.post(`/api/v1/projects/${sibling}/people`, { displayName: "Sid Sibling", email: "sid@x.test" })).id)).status).toBe(422);
  });

  test("PATCH to an unknown role is 422; to an allowed one works", async () => {
    const rows = await admin.get<any[]>(`/api/v1/projects/${projId}/project-people`);
    linkId = rows.find((r) => r.role === "sponsor")!.id;
    const bad = await ed.call("PATCH", `/api/v1/projects/${projId}/project-people/${linkId}`, { role: "boss" });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe("unknown_project_role");
    const ok = await ed.patch(`/api/v1/projects/${projId}/project-people/${linkId}`, { role: "auditor", notes: "n" });
    expect(ok.role).toBe("auditor");
    // A PATCH that leaves the role alone is not re-validated.
    expect((await ed.patch(`/api/v1/projects/${projId}/project-people/${linkId}`, { notes: "m" })).notes).toBe("m");
  });

  test("archiving an option keeps existing assignments; new ones are refused; restore brings it back", async () => {
    const opt = (await im.get<any[]>(pPath())).find((o) => o.code === "cutover_lead")!;
    const archived = await im.post(pPath(`/${opt.id}/archive`));
    expect(archived.archived_at_UTC).not.toBeNull();
    expect((await im.call("POST", pPath(`/${opt.id}/archive`))).status).toBe(409);
    expect((await im.get<any[]>(pPath())).map((o) => o.code)).toEqual(["cutover_lead"]); // archived rows listed
    expect((await effective()).some((x) => x.code === "cutover_lead")).toBe(false);

    const links = await admin.get<any>(`/api/v1/projects/${projId}/people/${userId}/links`);
    expect(links.projectRoles.map((x: any) => x.role).sort()).toEqual(["auditor", "change_manager", "cutover_lead"]);
    expect((await assign("cutover_lead")).status).toBe(422);
    // The legacy assignment stays archivable.
    const legacy = (await admin.get<any[]>(`/api/v1/projects/${projId}/project-people`)).find((r) => r.role === "cutover_lead")!;
    expect((await ed.call("POST", `/api/v1/projects/${projId}/project-people/${legacy.id}/archive`)).status).toBe(200);

    const restored = await im.post(pPath(`/${opt.id}/restore`));
    expect(restored.archived_at_UTC).toBeNull();
    expect((await im.call("POST", pPath(`/${opt.id}/restore`))).status).toBe(409);
    expect((await assign("cutover_lead")).status).toBe(200);
  });

  test("restoring next to an active option with the same code is 409", async () => {
    const created = await im.post(pPath(), { code: "dup_restore", label: "First" });
    await im.post(pPath(`/${created.id}/archive`));
    await im.post(pPath(), { code: "dup_restore", label: "Second" });
    expect((await im.call("POST", pPath(`/${created.id}/restore`))).status).toBe(409);
    // ...and next to a client option that took the code meanwhile.
    const other = await im.post(pPath(), { code: "later_client", label: "Project first" });
    await im.post(pPath(`/${other.id}/archive`));
    await cadmin.post(cPath(), { code: "later_client", label: "Client later" });
    const r = await im.call("POST", pPath(`/${other.id}/restore`));
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("role_code_inherited");
  });
});

describe("locks and archived parents", () => {
  test("a locked project rejects option writes with 409 but still lists them", async () => {
    const opt = (await im.get<any[]>(pPath()))[0];
    await im.post(`/api/v1/projects/${projId}/lock`, { reason: "freeze" });
    expect((await im.call("POST", pPath(), { code: "locked_role", label: "Locked" })).status).toBe(409);
    expect((await im.call("PATCH", pPath(`/${opt.id}`), { label: "Locked" })).status).toBe(409);
    expect((await im.call("POST", pPath(`/${opt.id}/archive`))).status).toBe(409);
    expect((await im.get<any[]>(pPath())).length).toBeGreaterThan(0);
    expect((await im.get<any[]>(pPath("/effective"))).length).toBeGreaterThan(PROJECT_USER_ROLE.length);
    // Client options stay manageable; they are not project data.
    expect((await cadmin.call("POST", cPath(), { code: "while_locked", label: "While locked" })).status).toBe(200);
    await im.post(`/api/v1/projects/${projId}/unlock`, {});
    expect((await im.call("POST", pPath(), { code: "locked_role", label: "Unlocked" })).status).toBe(200);
  });

  test("an archived client rejects option writes with 409", async () => {
    const c2 = (await createClient(admin, "PRO2", "Archived client")).id;
    const o = await admin.post(`/api/v1/clients/${c2}/project-role-options`, { code: "temp_role", label: "Temp" });
    await admin.post(`/api/v1/clients/${c2}/archive`);
    expect((await admin.call("POST", `/api/v1/clients/${c2}/project-role-options`, { code: "x_role", label: "X" })).status).toBe(409);
    expect((await admin.call("PATCH", `/api/v1/clients/${c2}/project-role-options/${o.id}`, { label: "X" })).status).toBe(409);
    expect((await admin.get<any[]>(`/api/v1/clients/${c2}/project-role-options`)).length).toBe(1);
  });

  test("every write is audited as project_role_option", async () => {
    const r = await admin.get<any>(`/api/v1/projects/${projId}/audit?entityType=project_role_option&limit=100`);
    const items: any[] = Array.isArray(r) ? r : r.items ?? r.rows ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((x) => x.entity_type === "project_role_option")).toBe(true);
  });
});
