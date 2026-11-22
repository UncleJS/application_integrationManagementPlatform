// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Flow ↔ mapping / connection linking, exercised the way the web UI's
// "Mappings & connections" panel (src/web/components/FlowLinksPanel.tsx) does:
// link with an ordinal, reorder by re-posting ordinals, unlink (archive),
// relink, and readiness flipping from blocked to ready.
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, setupIntegrationFile, type BuiltProject, type TestClient } from "./helpers.ts";

let admin: TestClient;
let p: BuiltProject;
let flowId: number;
let map2: any;

async function readiness(): Promise<{ ready: boolean; reasons: string[] }> {
  const r = await admin.post(`/api/v1/projects/${p.projId}/validate`);
  const f = r.flows.find((x: any) => x.flowId === flowId);
  expect(f).toBeDefined();
  return f;
}
const mappingOrder = async () =>
  (await admin.get<any[]>(`/api/v1/flows/${flowId}/mappings`)).map((r) => [Number(r.mapping_id), Number(r.ordinal)]);

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Flow links");
  map2 = await admin.post(`/api/v1/projects/${p.projId}/mappings`, {
    entity: "Customer", sourceEndpointId: p.epA.id, targetEndpointId: p.epB.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    enumLookupsJson: { status: { A: "active", I: "inactive" } },
  });
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy", required: true },
    { ordinal: 2, sourceField: "email", targetField: "email", transform: "trim" },
    { ordinal: 3, sourceField: "fullName", targetField: "fullName", transform: "trim" },
    { ordinal: 4, sourceField: "status", targetField: "status", transform: "enum_lookup", transformArgs: { table: "status" }, defaultIfEmpty: "active" },
  ]) await admin.post(`/api/v1/mappings/${map2.id}/field-rules`, fr);
  const flow = await admin.post(`/api/v1/projects/${p.projId}/flows`, {
    name: "Built in the UI", direction: "a_to_b", triggerType: "on_demand", operationTypes: "upsert",
  });
  flowId = flow.id;
});

describe("flow linking", () => {
  test("an unlinked flow is blocked with both reasons", async () => {
    const f = await readiness();
    expect(f.ready).toBe(false);
    expect(f.reasons).toContain("flow has no mappings");
    expect(f.reasons).toContain("flow has no connections");
  });

  test("linking a mapping and a connection makes it ready", async () => {
    await admin.post(`/api/v1/flows/${flowId}/mappings`, { id: p.map.id, ordinal: 0 });
    await admin.post(`/api/v1/flows/${flowId}/mappings`, { id: map2.id, ordinal: 1 });
    await admin.post(`/api/v1/flows/${flowId}/connections`, { id: p.conn.id, ordinal: 0 });
    expect(await mappingOrder()).toEqual([[p.map.id, 0], [map2.id, 1]]);
    const conns = await admin.get<any[]>(`/api/v1/flows/${flowId}/connections`);
    expect(conns.map((r) => Number(r.connection_id))).toEqual([p.conn.id]);
    expect((await readiness()).ready).toBe(true);
  });

  test("re-posting ordinals reorders without duplicating links", async () => {
    await admin.post(`/api/v1/flows/${flowId}/mappings`, { id: map2.id, ordinal: 0 });
    await admin.post(`/api/v1/flows/${flowId}/mappings`, { id: p.map.id, ordinal: 1 });
    expect(await mappingOrder()).toEqual([[map2.id, 0], [p.map.id, 1]]);
  });

  test("unlink archives the link; relink reactivates it", async () => {
    const un = await admin.call("POST", `/api/v1/flows/${flowId}/mappings/${p.map.id}/archive`);
    expect(un.status).toBe(200);
    expect(await mappingOrder()).toEqual([[map2.id, 0]]);
    expect((await admin.call("POST", `/api/v1/flows/${flowId}/mappings/${p.map.id}/archive`)).status).toBe(404);
    await admin.post(`/api/v1/flows/${flowId}/mappings`, { id: p.map.id, ordinal: 1 });
    expect(await mappingOrder()).toEqual([[map2.id, 0], [p.map.id, 1]]);
  });

  test("unlinking the last connection blocks the flow again", async () => {
    await admin.post(`/api/v1/flows/${flowId}/connections/${p.conn.id}/archive`);
    const f = await readiness();
    expect(f.ready).toBe(false);
    expect(f.reasons).toContain("flow has no connections");
    await admin.post(`/api/v1/flows/${flowId}/connections`, { id: p.conn.id, ordinal: 0 });
    expect((await readiness()).ready).toBe(true);
  });

  test("an inline run of the UI-linked flow succeeds", async () => {
    const r = await admin.call("POST", `/api/v1/flows/${flowId}/run?env=DEV&inline=true`);
    expect(r.status).toBe(200);
    if (r.body.run.status !== "succeeded") console.error("run:", JSON.stringify(r.body.run));
    expect(r.body.run.status).toBe("succeeded");
  });
});

describe("flow endpoints A and B", () => {
  test("create and patch set, validate and clear endpoints A and B", async () => {
    const f = await admin.post(`/api/v1/projects/${p.projId}/flows`, {
      name: "A to B", endpointAId: p.epA.id, endpointBId: p.epB.id, direction: "a_to_b", triggerType: "on_demand",
    });
    expect([Number(f.endpoint_a_id), Number(f.endpoint_b_id)]).toEqual([p.epA.id, p.epB.id]);

    // A and B must differ, also when only one side is sent.
    expect((await admin.call("POST", `/api/v1/projects/${p.projId}/flows`, {
      name: "Same", endpointAId: p.epA.id, endpointBId: p.epA.id, triggerType: "on_demand",
    })).status).toBe(422);
    expect((await admin.call("PATCH", `/api/v1/flows/${f.id}`, { endpointBId: p.epA.id })).status).toBe(422);

    // Endpoints from another project are rejected.
    const other = await buildProject(admin, "Flow endpoints other");
    expect((await admin.call("PATCH", `/api/v1/flows/${f.id}`, { endpointAId: other.epA.id })).status).toBe(422);

    // Swap sides, then clear one.
    const swapped = await admin.patch(`/api/v1/flows/${f.id}`, { endpointAId: p.epB.id, endpointBId: p.epA.id });
    expect([Number(swapped.endpoint_a_id), Number(swapped.endpoint_b_id)]).toEqual([p.epB.id, p.epA.id]);
    const cleared = await admin.patch(`/api/v1/flows/${f.id}`, { endpointBId: null });
    expect(cleared.endpoint_b_id).toBeNull();
    expect(Number(cleared.endpoint_a_id)).toBe(p.epB.id);
  });
});
