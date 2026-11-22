// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, exec, q, setupIntegrationFile, upsertCrmCustomer, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

// Users (global role → project role):
//   admin          admin                       (bypasses membership)
//   gEditor        global editor, P1 editor    (may run PROD)
//   projEditor     global viewer, P1 editor    (may run DEV, not PROD)
//   viewer         global viewer, P1 viewer
//   outsider       global editor, no membership of P1; owns P2
const E = {
  gEditor: "geditor@test.local", projEditor: "peditor@test.local", viewer: "viewer@test.local",
  outsider: "outsider@test.local", member: "member@test.local",
};

let admin: TestClient, gEditor: TestClient, projEditor: TestClient, viewer: TestClient, outsider: TestClient;
let p1: BuiltProject;
let p2: BuiltProject;
let deadLetterId: number;

beforeAll(async () => {
  await setupIntegrationFile();
  await createUser(E.gEditor, "editor");
  await createUser(E.projEditor, "viewer");
  await createUser(E.viewer, "viewer");
  await createUser(E.outsider, "editor");
  await createUser(E.member, "viewer");
  admin = await adminClient();
  gEditor = await clientFor(E.gEditor, USER_PASSWORD);
  projEditor = await clientFor(E.projEditor, USER_PASSWORD);
  viewer = await clientFor(E.viewer, USER_PASSWORD);
  outsider = await clientFor(E.outsider, USER_PASSWORD);
  p1 = await buildProject(admin, "Authz P1");
  await admin.post(`/api/v1/projects/${p1.projId}/members`, { email: E.gEditor, role: "editor" });
  await admin.post(`/api/v1/projects/${p1.projId}/members`, { email: E.projEditor, role: "editor" });
  await admin.post(`/api/v1/projects/${p1.projId}/members`, { email: E.viewer, role: "viewer" });
  // The outsider (a global editor) creates P2 and becomes its editor automatically.
  p2 = await buildProject(outsider, "Authz P2");

  // One dead letter in P1 (billing stub rejects an email without '@').
  await upsertCrmCustomer({ id: "c-bad", email: "bad", fullName: "Bad Mail", status: "A" });
  const r = await admin.post(`/api/v1/flows/${p1.flow.id}/run?env=DEV&inline=true`);
  expect(r.run.records_failed).toBe(1);
  const dls = await admin.get<any[]>(`/api/v1/projects/${p1.projId}/dead-letter`);
  deadLetterId = dls[0].id;
});

describe("non-member → 404", () => {
  test("project-level routes", async () => {
    for (const path of [
      `/api/v1/projects/${p1.projId}`, `/api/v1/projects/${p1.projId}/flows`, `/api/v1/projects/${p1.projId}/systems`,
      `/api/v1/projects/${p1.projId}/members`, `/api/v1/projects/${p1.projId}/audit`, `/api/v1/projects/${p1.projId}/dead-letter`,
    ]) {
      expect({ path, status: (await outsider.call("GET", path)).status }).toEqual({ path, status: 404 });
    }
    const list = await outsider.get<any>("/api/v1/projects");
    const items: any[] = Array.isArray(list) ? list : list.items;
    expect(items.some((p) => p.id === p1.projId)).toBe(false);
    expect(items.some((p) => p.id === p2.projId)).toBe(true);
  });

  test("by-id routes", async () => {
    for (const path of [
      `/api/v1/flows/${p1.flow.id}`, `/api/v1/systems/${p1.sysA.id}`, `/api/v1/mappings/${p1.map.id}`,
      `/api/v1/mappings/${p1.map.id}/field-rules`,
    ]) {
      expect({ path, status: (await outsider.call("GET", path)).status }).toEqual({ path, status: 404 });
    }
    for (const path of [
      `/api/v1/flows/${p1.flow.id}/run?env=DEV`, `/api/v1/flows/${p1.flow.id}/preflight`,
      `/api/v1/dead-letter/${deadLetterId}/reprocess`, `/api/v1/systems/${p1.sysA.id}/archive`,
    ]) {
      expect({ path, status: (await outsider.call("POST", path, {})).status }).toEqual({ path, status: 404 });
    }
    expect((await outsider.call("PATCH", `/api/v1/flows/${p1.flow.id}`, { name: "pwned" })).status).toBe(404);
    expect((await outsider.call("POST", `/api/v1/projects/${p1.projId}/systems`, { name: "X", baseUrl: "http://x" })).status).toBe(404);
  });

  test("missing and invisible rows give the same 404", async () => {
    const missing = await outsider.call("GET", "/api/v1/flows/987654");
    const hidden = await outsider.call("GET", `/api/v1/flows/${p1.flow.id}`);
    expect(missing.status).toBe(404);
    expect(hidden.status).toBe(404);
  });
});

describe("cross-project references", () => {
  test("a row of P1 addressed through P2's URL is 404 (even for admin)", async () => {
    const members = await admin.get<any[]>(`/api/v1/projects/${p1.projId}/members`);
    const m = members.find((x) => x.email === E.viewer)!;
    expect((await admin.call("PATCH", `/api/v1/projects/${p2.projId}/members/${m.id}`, { role: "editor" })).status).toBe(404);
    expect((await admin.call("POST", `/api/v1/projects/${p2.projId}/members/${m.id}/archive`, {})).status).toBe(404);
    // Unchanged in P1.
    const after = await admin.get<any[]>(`/api/v1/projects/${p1.projId}/members`);
    expect(after.find((x) => x.id === m.id)?.role).toBe("viewer");
  });

  test("a foreign key into another project is 422", async () => {
    const mapping = await admin.call("POST", `/api/v1/projects/${p2.projId}/mappings`, {
      entity: "Customer", sourceEndpointId: p1.epA.id, targetEndpointId: p2.epB.id,
      direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    });
    expect(mapping.status).toBe(422);
    const connection = await admin.call("POST", `/api/v1/projects/${p2.projId}/connections`, {
      name: "x", sourceEndpointId: p2.epA.id, destEndpointId: p1.epB.id, direction: "outbound", protocol: "https",
    });
    expect(connection.status).toBe(422);
    const flow = await admin.call("POST", `/api/v1/projects/${p2.projId}/flows`, {
      name: "x", triggerType: "webhook", triggerEndpointId: p1.epA.id,
    });
    expect(flow.status).toBe(422);
    const raci = await admin.call("POST", `/api/v1/projects/${p2.projId}/raci`, {
      workItemType: "flow", workItemId: p1.flow.id, role: "R",
      personId: (await admin.post(`/api/v1/projects/${p2.projId}/people`, { fullName: "Z" })).id,
    });
    expect(raci.status).toBe(422);
    const link = await admin.call("POST", `/api/v1/flows/${p2.flow.id}/mappings`, { id: p1.map.id, ordinal: 2 });
    expect(link.status).toBe(422);
  });
});

describe("viewer → 403 on writes", () => {
  test("reads are allowed", async () => {
    expect((await viewer.call("GET", `/api/v1/flows/${p1.flow.id}`)).status).toBe(200);
    expect((await viewer.call("GET", `/api/v1/projects/${p1.projId}/dead-letter`)).status).toBe(200);
  });
  test("run, preflight, reprocess and create are forbidden", async () => {
    const before = await q("SELECT COUNT(*) AS n FROM job_queue WHERE flow_id = ?", [p1.flow.id]);
    for (const [method, path, body] of [
      ["POST", `/api/v1/flows/${p1.flow.id}/run?env=DEV&inline=true`, {}],
      ["POST", `/api/v1/flows/${p1.flow.id}/preflight`, {}],
      ["POST", `/api/v1/dead-letter/${deadLetterId}/reprocess?inline=true`, {}],
      ["POST", `/api/v1/projects/${p1.projId}/systems`, { name: "V", baseUrl: "http://v" }],
      ["POST", `/api/v1/projects/${p1.projId}/members`, { email: E.member, role: "viewer" }],
      ["PATCH", `/api/v1/flows/${p1.flow.id}`, { name: "renamed" }],
    ] as const) {
      expect({ path, status: (await viewer.call(method, path, body)).status }).toEqual({ path, status: 403 });
    }
    const after = await q("SELECT COUNT(*) AS n FROM job_queue WHERE flow_id = ?", [p1.flow.id]);
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n));
  });
  test("a global viewer cannot create projects", async () => {
    expect((await viewer.call("POST", "/api/v1/projects", { name: "nope" })).status).toBe(403);
  });
});

describe("PROD runs need the global admin/editor role", () => {
  test("project editor with global viewer role: DEV ok, PROD 403", async () => {
    const dev = await projEditor.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=DEV&inline=true`);
    expect(dev.status).toBe(200);
    const prod = await projEditor.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=PROD&inline=true`);
    expect(prod.status).toBe(403);
  });
  test("global editor member and admin may run PROD", async () => {
    const r = await gEditor.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=PROD`);
    expect(r.status).toBe(202);
    expect(r.body.queued).toBe(true);
    const a = await admin.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=PROD`);
    expect(a.status).toBe(202);
  });
  test("project editor with global viewer role cannot reprocess a PROD dead letter", async () => {
    // The original run was DEV, but the reprocess runs in the dead letter's
    // own environment (PROD): the guard must follow that.
    const [prodEnv] = await q(
      "SELECT id FROM environment WHERE project_id = ? AND code = 'PROD' AND archived_at_UTC IS NULL", [p1.projId],
    );
    expect(prodEnv).toBeDefined();
    const [dl] = await q("SELECT * FROM dead_letter WHERE id = ?", [deadLetterId]);
    const res = await exec(
      `INSERT INTO dead_letter (idempotency_key, flow_run_id, flow_id, project_id, environment_id, source_pk,
                                payload_json, error, retryable, created_at_UTC, updated_at_UTC)
       VALUES (?, ?, ?, ?, ?, 'c-prod', '{"id":"c-prod"}', 'boom', TRUE, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
      [`authz-prod-${Date.now()}`, dl!.flow_run_id, p1.flow.id, p1.projId, prodEnv!.id],
    );
    const prodDl = Number(res.insertId);
    expect((await projEditor.call("POST", `/api/v1/dead-letter/${prodDl}/reprocess`, {})).status).toBe(403);
    expect(await q("SELECT id FROM job_queue WHERE dead_letter_id = ?", [prodDl])).toEqual([]);
    await exec("UPDATE dead_letter SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [prodDl]);
  });
  test("unknown environment → 404", async () => {
    expect((await admin.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=NOPE`)).status).toBe(404);
  });
});

describe("members API", () => {
  test("add → role change → archive → restore, with access following membership", async () => {
    const member = await clientFor(E.member, USER_PASSWORD);
    const base = `/api/v1/projects/${p1.projId}/members`;
    expect((await member.call("GET", `/api/v1/projects/${p1.projId}`)).status).toBe(404);

    expect((await admin.call("POST", base, { email: "nobody@test.local", role: "viewer" })).status).toBe(404);
    expect((await admin.call("POST", base, { email: E.member, role: "owner" })).status).toBe(422);
    const m = await admin.post(base, { email: E.member, role: "viewer" });
    expect(m.role).toBe("viewer");
    expect(m.email).toBe(E.member);
    expect((await admin.call("POST", base, { email: E.member, role: "editor" })).status).toBe(409);

    expect((await member.call("GET", `/api/v1/projects/${p1.projId}`)).status).toBe(200);
    expect((await member.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=DEV&inline=true`)).status).toBe(403);

    // A project editor may not manage members; the integration manager may.
    expect((await projEditor.call("PATCH", `${base}/${m.id}`, { role: "editor" })).status).toBe(403);
    expect((await projEditor.call("POST", base, { email: E.gEditor, role: "viewer" })).status).toBe(403);
    expect((await projEditor.call("POST", `${base}/${m.id}/archive`, {})).status).toBe(403);
    const projEditorId = (await q("SELECT id FROM app_user WHERE email = ?", [E.projEditor]))[0]!.id;
    await admin.call("PUT", `/api/v1/projects/${p1.projId}/integration-manager`, { userId: projEditorId });
    const patched = await projEditor.patch(`${base}/${m.id}`, { role: "editor" });
    expect(patched.role).toBe("editor");
    expect((await member.call("POST", `/api/v1/flows/${p1.flow.id}/run?env=DEV&inline=true`)).status).toBe(200);

    const archived = await admin.post(`${base}/${m.id}/archive`);
    expect(archived.archived_at_UTC).not.toBeNull();
    expect((await admin.call("POST", `${base}/${m.id}/archive`, {})).status).toBe(409);
    expect((await member.call("GET", `/api/v1/projects/${p1.projId}`)).status).toBe(404);
    const listed = await admin.get<any[]>(base);
    expect(listed.some((x) => x.id === m.id)).toBe(false);
    const withArchived = await admin.get<any[]>(`${base}?archived=true`);
    expect(withArchived.some((x) => x.id === m.id)).toBe(true);

    const restored = await admin.post(`${base}/${m.id}/restore`);
    expect(restored.archived_at_UTC).toBeNull();
    expect((await admin.call("POST", `${base}/${m.id}/restore`, {})).status).toBe(409);
    expect((await member.call("GET", `/api/v1/projects/${p1.projId}`)).status).toBe(200);

    const audit = await q(
      "SELECT action FROM audit_entry WHERE entity_type = 'role_assignment' AND entity_id = ? ORDER BY id", [m.id],
    );
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["update", "archive", "restore"]));
  });

  test("member writes on an archived project → 409", async () => {
    const proj = await admin.post("/api/v1/projects", { name: "Authz archived members" });
    const base = `/api/v1/projects/${proj.id}/members`;
    const m = await admin.post(base, { email: E.viewer, role: "viewer" });
    await admin.post(`/api/v1/projects/${proj.id}/archive`);
    expect((await admin.call("POST", base, { email: E.gEditor, role: "viewer" })).status).toBe(409);
    expect((await admin.call("PATCH", `${base}/${m.id}`, { role: "editor" })).status).toBe(409);
    expect((await admin.call("POST", `${base}/${m.id}/archive`, {})).status).toBe(409);
    const [row] = await q("SELECT role, archived_at_UTC FROM role_assignment WHERE id = ?", [m.id]);
    expect(row!.role).toBe("viewer");
    expect(row!.archived_at_UTC).toBeNull();
  });
});
