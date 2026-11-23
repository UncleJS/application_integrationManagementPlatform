// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// People on a connection (responsibility + side), exercised the way the
// connection "people" panel does: attach, list, change side/notes, remove
// (archive), re-attach. Links are only reachable through their own connection,
// and a locked project refuses changes.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

let admin: TestClient;
let viewer: TestClient;
let outsider: TestClient;
let p: BuiltProject;
let other: BuiltProject;
let conn2: any;
const ids: Record<string, number> = {};

const peoplePath = (connectionId: number = p.conn.id) => `/api/v1/connections/${connectionId}/people`;
const list = async (connectionId: number = p.conn.id) => admin.get<any[]>(`${peoplePath(connectionId)}?limit=1000`);
const triples = async () =>
  (await list()).map((r) => `${r.display_name}:${r.responsibility}:${r.side}`).sort();

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Connection people");
  other = await buildProject(admin, "Connection people (other)");
  conn2 = await admin.post(`/api/v1/projects/${p.projId}/connections`, {
    name: "Billing → CRM", sourceEndpointId: p.epB.id, destEndpointId: p.epA.id, direction: "inbound",
  });
  for (const [k, name] of [["cara", "Cara Conn"], ["nils", "Nils Network"]] as const) {
    ids[k] = (await admin.post(`/api/v1/projects/${p.projId}/people`, { displayName: name, email: `${k}@cp.test` })).id;
  }
  await createUser("cp-viewer@test.local", "viewer");
  await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "cp-viewer@test.local", role: "viewer" });
  viewer = await clientFor("cp-viewer@test.local", USER_PASSWORD);
  await createUser("cp-outsider@test.local", "editor");
  outsider = await clientFor("cp-outsider@test.local", USER_PASSWORD);
});

describe("connection people", () => {
  test("attach and list", async () => {
    const r = await admin.post(peoplePath(), { userId: ids.cara, responsibility: "source_sme", side: "source" });
    expect(r).toMatchObject({ connection_id: p.conn.id, user_id: ids.cara, responsibility: "source_sme", side: "source" });
    await admin.post(peoplePath(), { userId: ids.nils, responsibility: "firewall_engineer", side: "network", notes: "change window Tue" });
    expect(await triples()).toEqual(["Cara Conn:source_sme:source", "Nils Network:firewall_engineer:network"]);
    expect(await list(conn2.id)).toEqual([]);
  });

  test("a free-text responsibility is accepted, an unknown side is not", async () => {
    const r = await admin.call("POST", peoplePath(conn2.id), { userId: ids.cara, responsibility: "mq_admin", side: "both" });
    expect(r.status).toBe(200);
    const bad = await admin.call("POST", peoplePath(), { userId: ids.cara, responsibility: "dest_sme", side: "middle" });
    expect(bad.status).toBe(422);
  });

  test("the same person, responsibility and side twice → 409", async () => {
    const dup = await admin.call("POST", peoplePath(), { userId: ids.cara, responsibility: "source_sme", side: "source" });
    expect(dup.status).toBe(409);
  });

  test("changing side and notes", async () => {
    const link = (await list()).find((r) => r.display_name === "Cara Conn")!;
    const r = await admin.patch(`${peoplePath()}/${link.id}`, { side: "both", notes: "pager 24/7" });
    expect(r).toMatchObject({ id: link.id, side: "both", notes: "pager 24/7", responsibility: "source_sme" });
    // null responsibility / side are ignored (both are required columns).
    const n = await admin.patch(`${peoplePath()}/${link.id}`, { responsibility: null, side: null, notes: null });
    expect(n).toMatchObject({ side: "both", responsibility: "source_sme", notes: null });
    const r2 = await admin.patch(`${peoplePath()}/${link.id}`, { responsibility: "dest_sme" });
    expect(r2.responsibility).toBe("dest_sme");
    expect(await triples()).toContain("Cara Conn:dest_sme:both");
    const bad = await admin.call("PATCH", `${peoplePath()}/${link.id}`, { side: "middle" });
    expect(bad.status).toBe(422);
  });

  test("a change that collides with another active link → 409", async () => {
    await admin.post(peoplePath(), { userId: ids.cara, responsibility: "dest_sme", side: "destination" });
    const link = (await list()).find((r) => r.display_name === "Cara Conn" && r.side === "destination")!;
    const r = await admin.call("PATCH", `${peoplePath()}/${link.id}`, { side: "both" });
    expect(r.status).toBe(409);
  });

  test("a link is only reachable through its own connection", async () => {
    const link = (await list()).find((r) => r.display_name === "Nils Network")!;
    for (const connectionId of [conn2.id, other.conn.id]) {
      expect((await admin.call("PATCH", `${peoplePath(connectionId)}/${link.id}`, { notes: "x" })).status).toBe(404);
      expect((await admin.call("POST", `${peoplePath(connectionId)}/${link.id}/archive`)).status).toBe(404);
    }
    expect((await admin.call("PATCH", `${peoplePath()}/999999`, { notes: "x" })).status).toBe(404);
  });

  test("removing hides the link and the triple can be attached again", async () => {
    const link = (await list()).find((r) => r.display_name === "Nils Network")!;
    const archived = await admin.post(`${peoplePath()}/${link.id}/archive`);
    expect(archived.archived_at_UTC).not.toBeNull();
    expect(await triples()).not.toContain("Nils Network:firewall_engineer:network");
    expect((await admin.call("POST", `${peoplePath()}/${link.id}/archive`)).status).toBe(409);
    await admin.post(peoplePath(), { userId: ids.nils, responsibility: "firewall_engineer", side: "network" });
    expect(await triples()).toContain("Nils Network:firewall_engineer:network");
  });

  test("changes are audited", async () => {
    const rows = await admin.get<any[]>(`/api/v1/projects/${p.projId}/audit?limit=1000`);
    const actions = new Set(rows.filter((r) => r.entity_type === "connection_user_link").map((r) => r.action));
    expect(actions).toEqual(new Set(["create", "update", "archive"]));
  });

  test("a viewer can read but not change; an outsider sees nothing", async () => {
    const link = (await list())[0]!;
    expect((await viewer.call("GET", peoplePath())).status).toBe(200);
    expect((await viewer.call("PATCH", `${peoplePath()}/${link.id}`, { notes: "v" })).status).toBe(403);
    expect((await viewer.call("POST", `${peoplePath()}/${link.id}/archive`)).status).toBe(403);
    expect((await outsider.call("GET", peoplePath())).status).toBe(404);
    expect((await outsider.call("PATCH", `${peoplePath()}/${link.id}`, { notes: "o" })).status).toBe(404);
    expect((await outsider.call("POST", `${peoplePath()}/${link.id}/archive`)).status).toBe(404);
  });

  test("a locked project refuses changes", async () => {
    const link = (await list())[0]!;
    await admin.post(`/api/v1/projects/${p.projId}/lock`, { reason: "frozen" });
    try {
      expect((await admin.call("PATCH", `${peoplePath()}/${link.id}`, { notes: "locked" })).status).toBe(409);
      expect((await admin.call("POST", `${peoplePath()}/${link.id}/archive`)).status).toBe(409);
      expect((await list()).find((r) => r.id === link.id)).toBeDefined();
    } finally {
      await admin.post(`/api/v1/projects/${p.projId}/unlock`);
    }
    expect((await admin.call("PATCH", `${peoplePath()}/${link.id}`, { notes: "unlocked" })).status).toBe(200);
  });
});
