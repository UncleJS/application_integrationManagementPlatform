// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// GET /projects/:id/relationship-map — nodes and edges drawn by the Map tab
// (src/web/screens/RelationshipMap.tsx).
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

let admin: TestClient;
let p: BuiltProject;

interface MapData {
  nodes: { key: string; type: string; id: number; stableId: string | null; label: string; tab: string }[];
  edges: { from: string; to: string; label: string }[];
}
const getMap = (c: TestClient = admin) => c.get<MapData>(`/api/v1/projects/${p.projId}/relationship-map`);
const k = (type: string, id: number) => `${type}:${id}`;
const has = (m: MapData, from: string, to: string, label?: string) =>
  m.edges.some((e) => e.from === from && e.to === to && (label === undefined || e.label === label));

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Relationship map");
});

describe("relationship map", () => {
  test("contains systems, endpoints and the links between them", async () => {
    const m = await getMap();
    const keys = new Set(m.nodes.map((n) => n.key));
    for (const key of [
      k("system", p.sysA.id), k("system", p.sysB.id), k("endpoint", p.epA.id), k("endpoint", p.epB.id),
      k("connection", p.conn.id), k("data_mapping", p.map.id), k("flow", p.flow.id),
    ]) expect(keys).toContain(key);

    expect(has(m, k("system", p.sysA.id), k("endpoint", p.epA.id), "exposes")).toBe(true);
    expect(has(m, k("system", p.sysB.id), k("endpoint", p.epB.id), "exposes")).toBe(true);
    expect(has(m, k("endpoint", p.epA.id), k("connection", p.conn.id), "source")).toBe(true);
    expect(has(m, k("connection", p.conn.id), k("endpoint", p.epB.id), "destination")).toBe(true);
    expect(has(m, k("endpoint", p.epA.id), k("data_mapping", p.map.id), "source")).toBe(true);
    expect(has(m, k("data_mapping", p.map.id), k("endpoint", p.epB.id), "target")).toBe(true);
    expect(has(m, k("flow", p.flow.id), k("data_mapping", p.map.id))).toBe(true);
    expect(has(m, k("flow", p.flow.id), k("connection", p.conn.id), "uses")).toBe(true);

    const sor = m.nodes.find((n) => n.type === "system_of_record")!;
    expect(has(m, sor.key, k("system", p.sysA.id), "owned by")).toBe(true);
    const cred = m.nodes.find((n) => n.type === "credential_location")!;
    expect(has(m, cred.key, k("endpoint", p.epA.id), "secret for")).toBe(true);

    expect(m.nodes.find((n) => n.key === k("flow", p.flow.id))!.tab).toBe(`flows/${p.flow.id}`);
    // Each node links to its own record, not just its tab.
    const tabOf = (key: string) => m.nodes.find((n) => n.key === key)!.tab;
    expect(tabOf(k("connection", p.conn.id))).toBe(`connections/${p.conn.id}`);
    expect(tabOf(k("system", p.sysA.id))).toBe(`systems/${p.sysA.id}`);
    expect(tabOf(k("data_mapping", p.map.id))).toBe(`mappings/${p.map.id}`);
    expect(tabOf(k("endpoint", p.epA.id))).toBe(`systems?system=${p.sysA.id}&endpoint=${p.epA.id}`);
    // Every edge points at a node in the map.
    for (const e of m.edges) { expect(keys).toContain(e.from); expect(keys).toContain(e.to); }
  });

  test("a person on a system shows up with their role", async () => {
    const person = await admin.post(`/api/v1/projects/${p.projId}/people`, { displayName: "Mia Map", email: "mia@x.test" });
    await admin.post(`/api/v1/systems/${p.sysB.id}/people`, { userId: person.id, responsibility: "manager" });
    const m = await getMap();
    expect(m.nodes.find((n) => n.key === k("person", person.id))?.label).toBe("Mia Map");
    expect(has(m, k("person", person.id), k("system", p.sysB.id), "Manager")).toBe(true);
  });

  test("an archived system and its edges disappear", async () => {
    const extra = await admin.post(`/api/v1/projects/${p.projId}/systems`, { name: "Gone", baseUrl: "http://gone.invalid" });
    const ep = await admin.post(`/api/v1/systems/${extra.id}/endpoints`, { name: "gone", mechanism: "rest", operation: "GET", pathOrResource: "/gone" });
    let m = await getMap();
    expect(has(m, k("system", extra.id), k("endpoint", ep.id))).toBe(true);
    await admin.post(`/api/v1/endpoints/${ep.id}/archive`);
    await admin.post(`/api/v1/systems/${extra.id}/archive`);
    m = await getMap();
    expect(m.nodes.some((n) => n.key === k("system", extra.id) || n.key === k("endpoint", ep.id))).toBe(false);
    expect(m.edges.some((e) => e.from === k("system", extra.id))).toBe(false);
  });

  test("a viewer can read it; a non-member gets 404", async () => {
    await createUser("map-viewer@test.local", "viewer");
    await createUser("map-outsider@test.local", "viewer");
    await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "map-viewer@test.local", role: "viewer" });
    const viewer = await clientFor("map-viewer@test.local", USER_PASSWORD);
    const outsider = await clientFor("map-outsider@test.local", USER_PASSWORD);
    expect((await viewer.call("GET", `/api/v1/projects/${p.projId}/relationship-map`)).status).toBe(200);
    expect((await outsider.call("GET", `/api/v1/projects/${p.projId}/relationship-map`)).status).toBe(404);
  });
});
