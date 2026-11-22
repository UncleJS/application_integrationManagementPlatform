// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Per-environment overlays on endpoints and connections: upsert, list, remove
// (archive), upsert again. An overlay is only reachable through its own parent,
// and a locked project refuses changes.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

let admin: TestClient;
let viewer: TestClient;
let p: BuiltProject;
let other: BuiltProject;
let env: any;

const epPath = (endpointId: number = p.epA.id) => `/api/v1/endpoints/${endpointId}/overlays`;
const connPath = (connectionId: number = p.conn.id) => `/api/v1/connections/${connectionId}/overlays`;
const listOf = (path: string) => admin.get<any[]>(`${path}?limit=1000`);

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Env overlays");
  other = await buildProject(admin, "Env overlays (other)");
  env = await admin.post(`/api/v1/projects/${p.projId}/environments-crud`, { code: "OVL", name: "Overlay test" });
  await createUser("ov-viewer@test.local", "viewer");
  await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "ov-viewer@test.local", role: "viewer" });
  viewer = await clientFor("ov-viewer@test.local", USER_PASSWORD);
});

describe("endpoint overlays", () => {
  test("upsert, list, archive, upsert again", async () => {
    const a = await admin.post(epPath(), { environmentId: env.id, baseUrl: "https://a.example.com" });
    expect(a).toMatchObject({ endpoint_id: p.epA.id, environment_id: env.id, base_url: "https://a.example.com" });
    // Same environment again updates the active overlay in place.
    const b = await admin.post(epPath(), { environmentId: env.id, baseUrl: "https://b.example.com" });
    expect(b.id).toBe(a.id);
    let rows = await listOf(epPath());
    expect(rows.map((r) => [r.id, r.base_url])).toEqual([[a.id, "https://b.example.com"]]);

    const archived = await admin.post(`${epPath()}/${a.id}/archive`);
    expect(archived.archived_at_UTC).not.toBeNull();
    expect(await listOf(epPath())).toEqual([]);
    expect((await admin.call("POST", `${epPath()}/${a.id}/archive`)).status).toBe(409);

    const c = await admin.post(epPath(), { environmentId: env.id, baseUrl: "https://c.example.com" });
    expect(c.id).not.toBe(a.id);
    rows = await listOf(epPath());
    expect(rows.map((r) => [r.id, r.base_url])).toEqual([[c.id, "https://c.example.com"]]);
  });

  test("an overlay is only reachable through its own endpoint", async () => {
    const ov = (await listOf(epPath()))[0]!;
    for (const endpointId of [p.epB.id, other.epA.id]) {
      expect((await admin.call("POST", `${epPath(endpointId)}/${ov.id}/archive`)).status).toBe(404);
    }
    expect((await admin.call("POST", `${epPath()}/999999/archive`)).status).toBe(404);
  });

  test("a viewer cannot archive", async () => {
    const ov = (await listOf(epPath()))[0]!;
    expect((await viewer.call("GET", epPath())).status).toBe(200);
    expect((await viewer.call("POST", `${epPath()}/${ov.id}/archive`)).status).toBe(403);
  });
});

describe("connection overlays", () => {
  test("upsert, list, archive, upsert again", async () => {
    const a = await admin.post(connPath(), {
      environmentId: env.id, sourceHost: "src.example.com", destHost: "dst.example.com", ports: "443",
    });
    expect(a).toMatchObject({
      connection_id: p.conn.id, environment_id: env.id, source_host: "src.example.com", dest_host: "dst.example.com", ports: "443",
    });
    expect((await listOf(connPath())).map((r) => r.id)).toEqual([a.id]);

    await admin.post(`${connPath()}/${a.id}/archive`);
    expect(await listOf(connPath())).toEqual([]);
    expect((await admin.call("POST", `${connPath()}/${a.id}/archive`)).status).toBe(409);

    const b = await admin.post(connPath(), {
      environmentId: env.id, sourceHost: "src2.example.com", destHost: "dst2.example.com", ports: "8443",
    });
    expect(b.id).not.toBe(a.id);
    const rows = await listOf(connPath());
    expect(rows.map((r) => [r.id, r.ports])).toEqual([[b.id, "8443"]]);
  });

  test("an overlay is only reachable through its own connection", async () => {
    const ov = (await listOf(connPath()))[0]!;
    expect((await admin.call("POST", `${connPath(other.conn.id)}/${ov.id}/archive`)).status).toBe(404);
    expect((await admin.call("POST", `${connPath()}/999999/archive`)).status).toBe(404);
  });

  test("archives are audited", async () => {
    const rows = await admin.get<any[]>(`/api/v1/projects/${p.projId}/audit?limit=1000`);
    const archives = rows.filter((r) => r.action === "archive").map((r) => r.entity_type);
    expect(new Set(archives)).toEqual(new Set(["endpoint_env_overlay", "connection_env_overlay"]));
  });

  test("a locked project refuses archive", async () => {
    const epOv = (await listOf(epPath()))[0]!;
    const connOv = (await listOf(connPath()))[0]!;
    await admin.post(`/api/v1/projects/${p.projId}/lock`, { reason: "frozen" });
    try {
      expect((await admin.call("POST", `${epPath()}/${epOv.id}/archive`)).status).toBe(409);
      expect((await admin.call("POST", `${connPath()}/${connOv.id}/archive`)).status).toBe(409);
    } finally {
      await admin.post(`/api/v1/projects/${p.projId}/unlock`);
    }
    expect(await listOf(epPath())).toHaveLength(1);
    expect(await listOf(connPath())).toHaveLength(1);
  });
});
