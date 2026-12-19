// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Access hardening: approving needs the integration manager, export roles are
// granted only by the integration manager, the bootstrap admin is not
// recreated once archived, the login limit counts attempts before the
// password check, contact edits stay inside the project's client, the audit
// masks contact details below integration manager, listing a client's grants
// needs client_admin or an integration manager there, RACI "mapping" is an
// alias of "data_mapping", archived rows are restored before they are edited,
// and a restore re-runs the create checks.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createClient, createUser, exec, grant, q, setupIntegrationFile,
  TestClient, USER_PASSWORD, type BuiltProject,
} from "./helpers.ts";
import { bootstrapAdmin } from "../scripts/bootstrap-admin.ts";

const E = {
  im: "ah-im@test.local", ed: "ah-ed@test.local", view: "ah-view@test.local",
  cadmin: "ah-cadmin@test.local", outsider: "ah-out@test.local",
};
const ID: Record<keyof typeof E, number> = {} as any;
let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let clientX: any, clientY: any;
let px: number;            // project in client X; `im` is its integration manager
let B: BuiltProject;       // admin-built design used by the RACI / crud tests

const login = (email: string) => clientFor(email, USER_PASSWORD);
const people = (pid: number) => `/api/v1/projects/${pid}/people`;
const roleRows = (pid: number) => `/api/v1/projects/${pid}/project-people`;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  ID.im = await createUser(E.im, "editor");   // may create projects (approval test)
  ID.ed = await createUser(E.ed, "none");
  ID.view = await createUser(E.view, "none");
  ID.cadmin = await createUser(E.cadmin, "none");
  ID.outsider = await createUser(E.outsider, "editor");
  clientX = await createClient(admin, "AHX", "Hardening X");
  clientY = await createClient(admin, "AHY", "Hardening Y");
  px = (await admin.post("/api/v1/projects", { name: "AH PX", clientId: clientX.id })).id;
  await admin.put(`/api/v1/projects/${px}/integration-manager`, { userId: ID.im });
  await grant(admin, { projectId: px }, { userId: ID.ed }, "editor");
  await grant(admin, { projectId: px }, { userId: ID.view }, "viewer");
  // Project-people rows need the user on the project's People list.
  await admin.post(people(px), { userId: ID.ed });
  await grant(admin, { clientId: clientX.id }, { userId: ID.cadmin }, "client_admin");
  im = await login(E.im);
  ed = await login(E.ed);
  viewer = await login(E.view);
  B = await buildProject(admin, "AH Design");
});

describe("approving a project", () => {
  test("an editor can't approve; the integration manager can", async () => {
    const p = await buildProject(im, "AH Approve");
    await grant(im, { projectId: p.projId }, { userId: ID.ed }, "editor");
    const r = await ed.call("PATCH", `/api/v1/projects/${p.projId}`, { status: "approved" });
    expect(r.status).toBe(403);
    expect((await q("SELECT status FROM project WHERE id = ?", [p.projId]))[0]!.status).not.toBe("approved");
    expect((await im.patch(`/api/v1/projects/${p.projId}`, { status: "approved" })).status).toBe("approved");
  });
});

describe("export roles on project people", () => {
  test("only the integration manager (or admin) grants, changes, archives or restores an export role", async () => {
    // An editor may give themselves an ordinary role ...
    const plain = await ed.post(roleRows(px), { userId: ID.ed, role: "sponsor" });
    // ... but not one that unlocks design export, directly or by changing a row.
    expect((await ed.call("POST", roleRows(px), { userId: ID.ed, role: "product_owner" })).status).toBe(403);
    expect((await ed.call("PATCH", `${roleRows(px)}/${plain.id}`, { role: "integration_developer" })).status).toBe(403);
    expect((await q("SELECT role FROM project_user_role WHERE id = ?", [plain.id]))[0]!.role).toBe("sponsor");
    // The integration manager can.
    const po = await im.post(roleRows(px), { userId: ID.ed, role: "product_owner" });
    expect(po.role).toBe("product_owner");
    // Moving an export role away or archiving / restoring it is also theirs.
    expect((await ed.call("PATCH", `${roleRows(px)}/${po.id}`, { role: "sponsor" })).status).toBe(403);
    expect((await ed.call("POST", `${roleRows(px)}/${po.id}/archive`)).status).toBe(403);
    await im.post(`${roleRows(px)}/${po.id}/archive`);
    expect((await ed.call("POST", `${roleRows(px)}/${po.id}/restore`)).status).toBe(403);
    expect((await admin.post(`${roleRows(px)}/${po.id}/restore`)).archived_at_UTC).toBeNull();
    // Non-export rows stay with editors.
    expect((await ed.patch(`${roleRows(px)}/${plain.id}`, { notes: "kept" })).notes).toBe("kept");
  });
});

describe("bootstrap admin", () => {
  test("creates once, keeps an existing account, and doesn't recreate an archived one", async () => {
    const email = "ah-boot@test.local";
    const saved = { e: process.env.IMP_BOOTSTRAP_ADMIN_EMAIL, p: process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD };
    process.env.IMP_BOOTSTRAP_ADMIN_EMAIL = email;
    process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD = "bootstrap-pass-123456";
    try {
      expect(await bootstrapAdmin()).toBe("created");
      const rows = await q("SELECT id, role FROM app_user WHERE lower(email) = ?", [email]);
      expect(rows.length).toBe(1);
      expect(rows[0]!.role).toBe("admin");
      // The creation is audited.
      const audit = await q(
        "SELECT action FROM audit_entry WHERE entity_type = 'app_user' AND entity_id = ? AND action = 'create'", [rows[0]!.id],
      );
      expect(audit.length).toBe(1);
      expect(await bootstrapAdmin()).toBe("exists");
      await exec("UPDATE app_user SET archived_at_UTC = now() WHERE id = ?", [rows[0]!.id]);
      expect(await bootstrapAdmin()).toBe("archived");
      expect((await q("SELECT id FROM app_user WHERE lower(email) = ?", [email])).length).toBe(1);
    } finally {
      if (saved.e === undefined) delete process.env.IMP_BOOTSTRAP_ADMIN_EMAIL; else process.env.IMP_BOOTSTRAP_ADMIN_EMAIL = saved.e;
      if (saved.p === undefined) delete process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD; else process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD = saved.p;
    }
  });
});

describe("login rate limit", () => {
  const max = Number(process.env.IMP_LOGIN_MAX_ATTEMPTS ?? "10");
  const attempts = async (email: string) =>
    q<{ succeeded: boolean }>("SELECT succeeded FROM login_attempt WHERE email_norm = ? ORDER BY id", [email]);

  test("every attempt is recorded, a success resets the account count", async () => {
    const email = "ah-limit@test.local";
    await createUser(email, "viewer");
    const anon = new TestClient();
    for (let i = 0; i < 3; i++) expect((await anon.login(email, "wrong-password")).status).toBe(401);
    expect((await attempts(email)).length).toBe(3);
    expect((await anon.login(email, USER_PASSWORD)).status).toBe(200);
    const rows = await attempts(email);
    expect(rows.length).toBe(4);
    expect(rows[3]!.succeeded).toBe(true);
    // Failures before the success no longer count: `max` more are answered.
    const fresh = new TestClient();
    for (let i = 0; i < max; i++) expect((await fresh.login(email, "wrong-password")).status).toBe(401);
    expect((await fresh.login(email, USER_PASSWORD)).status).toBe(429);
    // A refused attempt is not kept, so retrying does not extend the block.
    expect((await attempts(email)).length).toBe(4 + max);
  });

  test("parallel guesses can't all reach the password check", async () => {
    const email = "ah-parallel@test.local";
    await createUser(email, "viewer");
    const statuses = await Promise.all(
      Array.from({ length: max + 1 }, () => new TestClient().login(email, "wrong-password").then((r) => r.status)),
    );
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(max);
    expect(statuses).toContain(429);
    // Each attempt is recorded before the count; refused ones are removed again.
    expect((await attempts(email)).length).toBe(statuses.filter((s) => s !== 429).length);
  });
});

describe("contact edits by an integration manager", () => {
  test("allowed inside the project's client, refused once the person is on another client's project", async () => {
    const pat = await im.post(people(px), { displayName: "Pat Local", email: "ah-pat@x.test" });
    expect((await im.call("PATCH", `${people(px)}/${pat.id}`, { phone: "1" })).status).toBe(200);
    // Another project of the same client: still the client's own person.
    const px2 = (await admin.post("/api/v1/projects", { name: "AH PX2", clientId: clientX.id })).id;
    await admin.post(people(px2), { userId: pat.id });
    expect((await im.call("PATCH", `${people(px)}/${pat.id}`, { phone: "2" })).status).toBe(200);
    // A project of client Y: only an admin edits their contact details now.
    const py = (await admin.post("/api/v1/projects", { name: "AH PY", clientId: clientY.id })).id;
    await admin.post(people(py), { userId: pat.id });
    expect((await im.call("PATCH", `${people(px)}/${pat.id}`, { phone: "3" })).status).toBe(403);
    const listed = (await im.get<any[]>(people(px))).find((r) => r.id === pat.id);
    expect(listed.contact_editable).toBe(false);
    expect((await admin.call("PATCH", `${people(px)}/${pat.id}`, { phone: "4" })).status).toBe(200);
    expect((await q("SELECT phone FROM app_user WHERE id = ?", [pat.id]))[0]!.phone).toBe("4");
  });

  test("a client-scope grant elsewhere also counts", async () => {
    const sam = await im.post(people(px), { displayName: "Sam Local", email: "ah-sam@x.test" });
    expect((await im.call("PATCH", `${people(px)}/${sam.id}`, { phone: "1" })).status).toBe(200);
    await grant(admin, { clientId: clientY.id }, { userId: sam.id }, "viewer");
    expect((await im.call("PATCH", `${people(px)}/${sam.id}`, { phone: "2" })).status).toBe(403);
  });
});

describe("audit masking", () => {
  test("contact details are masked below integration manager", async () => {
    const kim = await im.post(people(px), { displayName: "Kim Contact", email: "ah-kim@x.test" });
    await im.patch(`${people(px)}/${kim.id}`, {
      phone: "555-0199", notes: "ah-secret-notes", email: "ah-kim-new@x.test",
      channels: [{ type: "slack", handle: "@ah-kim-handle" }],
    });
    const path = `/api/v1/projects/${px}/audit?limit=1000`;
    const seen = JSON.stringify(await viewer.get<any[]>(path));
    for (const secret of ["555-0199", "ah-secret-notes", "ah-kim-new@x.test", "@ah-kim-handle"]) {
      expect(seen).not.toContain(secret);
    }
    const viewerRows = await viewer.get<any[]>(`/api/v1/projects/${px}/audit?entityType=app_user&limit=1000`);
    const masked = viewerRows.find((r) => r.entity_id === kim.id && r.after_json?.phone != null);
    expect(masked.after_json.phone).toBe("•••");
    expect(masked.after_json.email).toBe("•••");
    expect(masked.after_json.display_name).toBe("Kim Contact");   // shape and names stay
    const imRows = await im.get<any[]>(`/api/v1/projects/${px}/audit?entityType=app_user&limit=1000`);
    expect(imRows.find((r) => r.entity_id === kim.id && r.after_json?.phone != null).after_json.phone).toBe("555-0199");
    expect(JSON.stringify(await admin.get<any[]>(path))).toContain("ah-secret-notes");
  });
});

describe("listing a client's grants", () => {
  test("client_admin, an integration manager there, or admin; not a plain member", async () => {
    const path = `/api/v1/clients/${clientX.id}/roles`;
    expect((await admin.call("GET", path)).status).toBe(200);
    expect((await (await login(E.cadmin)).call("GET", path)).status).toBe(200);
    expect((await im.call("GET", path)).status).toBe(200);
    expect((await ed.call("GET", path)).status).toBe(403);
    expect((await viewer.call("GET", path)).status).toBe(403);
    expect((await (await login(E.outsider)).call("GET", path)).status).toBe(404);
  });
});

describe("RACI work item aliases", () => {
  test("mapping is stored as data_mapping and shares one Accountable", async () => {
    const person = await admin.post(people(B.projId), { displayName: "Ray Raci", email: "ah-ray@x.test" });
    const a = await admin.post(`/api/v1/projects/${B.projId}/raci`, {
      workItemType: "mapping", workItemId: B.map.id, role: "A", userId: person.id,
    });
    expect(a.work_item_type).toBe("data_mapping");
    const dup = await admin.call("POST", `/api/v1/projects/${B.projId}/raci`, {
      workItemType: "data_mapping", workItemId: B.map.id, role: "A", userId: person.id,
    });
    expect(dup.status).toBe(409);
    for (const t of ["mapping", "data_mapping"]) {
      const rows = await admin.get<any[]>(`/api/v1/projects/${B.projId}/raci?workItemType=${t}&workItemId=${B.map.id}`);
      expect(rows.map((r) => r.id)).toEqual([a.id]);
    }
  });

  test("a legacy row stored as mapping still blocks a second Accountable", async () => {
    const map2 = await admin.post(`/api/v1/projects/${B.projId}/mappings`, {
      entity: "Invoice", sourceEndpointId: B.epA.id, targetEndpointId: B.epB.id,
    });
    const person = await admin.post(people(B.projId), { displayName: "Lee Legacy", email: "ah-lee@x.test" });
    await exec(
      `INSERT INTO raci_assignment (project_id, work_item_type, work_item_id, role, user_id, created_at_UTC, updated_at_UTC)
       VALUES (?, 'mapping', ?, 'A', ?, now(), now())`,
      [B.projId, map2.id, person.id],
    );
    const r = await admin.call("POST", `/api/v1/projects/${B.projId}/raci`, {
      workItemType: "data_mapping", workItemId: map2.id, role: "A", userId: person.id,
    });
    expect(r.status).toBe(409);
  });
});

describe("archived rows", () => {
  test("PATCH on an archived row is 409 until it is restored (generic crud and updateRow)", async () => {
    const person = await admin.post(people(B.projId), { displayName: "Arch Ive", email: "ah-arch@x.test" });
    const row = await admin.post(roleRows(B.projId), { userId: person.id, role: "sponsor" });
    await admin.post(`${roleRows(B.projId)}/${row.id}/archive`);
    const r = await admin.call("PATCH", `${roleRows(B.projId)}/${row.id}`, { notes: "while archived" });
    expect(r.status).toBe(409);
    await admin.post(`${roleRows(B.projId)}/${row.id}/restore`);
    expect((await admin.patch(`${roleRows(B.projId)}/${row.id}`, { notes: "after restore" })).notes).toBe("after restore");

    const spare = await admin.post(`/api/v1/projects/${B.projId}/systems`, { name: "AH Spare", baseUrl: "http://spare" });
    await admin.post(`/api/v1/systems/${spare.id}/archive`);
    expect((await admin.call("PATCH", `/api/v1/systems/${spare.id}`, { notes: "while archived" })).status).toBe(409);
    await admin.post(`/api/v1/systems/${spare.id}/restore`);
    expect((await admin.call("PATCH", `/api/v1/systems/${spare.id}`, { notes: "after restore" })).status).toBe(200);
  });

  test("restore re-runs the create checks (a removed person's role can't come back)", async () => {
    const person = await admin.post(people(B.projId), { displayName: "Res Tore", email: "ah-restore@x.test" });
    const row = await admin.post(roleRows(B.projId), { userId: person.id, role: "sponsor" });
    await admin.post(`${roleRows(B.projId)}/${row.id}/archive`);
    await admin.post(`${people(B.projId)}/${person.id}/archive`);
    expect((await admin.call("POST", `${roleRows(B.projId)}/${row.id}/restore`)).status).toBe(422);
    expect((await q("SELECT archived_at_UTC FROM project_user_role WHERE id = ?", [row.id]))[0]!.archived_at_UTC).not.toBeNull();
    // Back on the project, the restore goes through.
    await admin.post(`${people(B.projId)}/${person.id}/restore`);
    expect((await admin.post(`${roleRows(B.projId)}/${row.id}/restore`)).archived_at_UTC).toBeNull();
  });
});
