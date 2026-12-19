// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Archive → restore round trips across the modules that expose them, plus the
// two guards around archived rows:
//   - restoring a child whose parent is still archived is refused (422);
//   - editing an archived row is refused (409) until it is restored.
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, q, setupIntegrationFile, type BuiltProject, type TestClient } from "./helpers.ts";

let c: TestClient;
let p: BuiltProject;

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "Restore");
});

async function isArchived(table: string, id: number): Promise<boolean> {
  const rows = await q(`SELECT archived_at_UTC FROM "${table}" WHERE id = ?`, [id]);
  expect(rows.length).toBe(1);
  return rows[0]!.archived_at_UTC != null;
}

// Archive, check the row is archived and a second archive is 409; restore,
// check it is active again and a second restore is 409.
async function roundTrip(base: string, table: string, id: number): Promise<void> {
  const archived = await c.post(`${base}/archive`);
  expect(archived.archived_at_UTC).not.toBeNull();
  expect(await isArchived(table, id)).toBe(true);
  expect((await c.call("POST", `${base}/archive`, {})).status).toBe(409);

  const restored = await c.post(`${base}/restore`);
  expect(restored.archived_at_UTC).toBeNull();
  expect(await isArchived(table, id)).toBe(false);
  expect((await c.call("POST", `${base}/restore`, {})).status).toBe(409);
}

describe("archive → restore round trips", () => {
  test("hand-written by-id routes", async () => {
    await roundTrip(`/api/v1/systems/${p.sysA.id}`, "system", p.sysA.id);
    await roundTrip(`/api/v1/endpoints/${p.epA.id}`, "endpoint", p.epA.id);
    await roundTrip(`/api/v1/connections/${p.conn.id}`, "connection", p.conn.id);
    await roundTrip(`/api/v1/mappings/${p.map.id}`, "data_mapping", p.map.id);
    await roundTrip(`/api/v1/field-rules/${p.fieldRules[1].id}`, "field_rule", p.fieldRules[1].id);
    await roundTrip(`/api/v1/flows/${p.flow.id}`, "flow", p.flow.id);
  });

  test("generic project-scoped CRUD modules", async () => {
    const base = `/api/v1/projects/${p.projId}`;
    const cases: Array<{ path: string; table: string; body: Record<string, unknown> }> = [
      { path: "glossary", table: "glossary_term", body: { term: "SoR", definition: "System of record" } },
      { path: "risks", table: "risk", body: { description: "Rate limits" } },
      { path: "assumptions", table: "assumption", body: { statement: "CRM is the source" } },
      { path: "open-questions", table: "open_question", body: { question: "Who owns Billing?" } },
      { path: "functional-reqs", table: "functional_req", body: { statement: "Sync customers hourly" } },
      { path: "non-functional-reqs", table: "non_functional_req", body: { category: "latency", target: "< 1 h" } },
      { path: "business-rules", table: "business_rule", body: { rule: "CRM wins on email" } },
      { path: "path-intermediaries", table: "path_intermediary", body: { component: "proxy" } },
    ];
    for (const k of cases) {
      const row = await c.post(`${base}/${k.path}`, k.body);
      await roundTrip(`${base}/${k.path}/${row.id}`, k.table, row.id);
    }
    // A project is created with its one error-handling policy; round-trip that row.
    const [policy] = await c.get(`${base}/error-handling`);
    expect(policy).toBeDefined();
    await roundTrip(`${base}/error-handling/${policy.id}`, "error_handling_policy", policy.id);
  });
});

describe("restore is refused while the parent is archived", () => {
  test("endpoint under an archived system → 422, then fine once the system is back", async () => {
    const sys = await c.post(`/api/v1/projects/${p.projId}/systems`, { name: "Legacy", role: "source", authMethod: "none" });
    const ep = await c.post(`/api/v1/systems/${sys.id}/endpoints`, {
      name: "Old list", mechanism: "rest", operation: "GET", pathOrResource: "/old",
    });
    await c.post(`/api/v1/endpoints/${ep.id}/archive`);
    await c.post(`/api/v1/systems/${sys.id}/archive`);

    const r = await c.call("POST", `/api/v1/endpoints/${ep.id}/restore`, {});
    expect(r.status).toBe(422);
    expect(await isArchived("endpoint", ep.id)).toBe(true);

    await c.post(`/api/v1/systems/${sys.id}/restore`);
    expect((await c.post(`/api/v1/endpoints/${ep.id}/restore`)).archived_at_UTC).toBeNull();
  });

  test("field rule under an archived mapping → 422", async () => {
    const map = await c.post(`/api/v1/projects/${p.projId}/mappings`, {
      entity: "Invoice", sourceEndpointId: p.epA.id, targetEndpointId: p.epB.id,
      direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    });
    const fr = await c.post(`/api/v1/mappings/${map.id}/field-rules`, {
      ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy",
    });
    await c.post(`/api/v1/field-rules/${fr.id}/archive`);
    await c.post(`/api/v1/mappings/${map.id}/archive`);

    expect((await c.call("POST", `/api/v1/field-rules/${fr.id}/restore`, {})).status).toBe(422);
    expect(await isArchived("field_rule", fr.id)).toBe(true);

    await c.post(`/api/v1/mappings/${map.id}/restore`);
    expect((await c.post(`/api/v1/field-rules/${fr.id}/restore`)).archived_at_UTC).toBeNull();
  });
});

describe("editing an archived row is refused", () => {
  test("PATCH on an archived system → 409; works again after restore", async () => {
    const sys = await c.post(`/api/v1/projects/${p.projId}/systems`, { name: "Frozen", role: "target", authMethod: "none" });
    await c.post(`/api/v1/systems/${sys.id}/archive`);
    expect((await c.call("PATCH", `/api/v1/systems/${sys.id}`, { name: "Changed" })).status).toBe(409);
    expect((await q('SELECT name FROM "system" WHERE id = ?', [sys.id]))[0]!.name).toBe("Frozen");

    await c.post(`/api/v1/systems/${sys.id}/restore`);
    expect((await c.patch(`/api/v1/systems/${sys.id}`, { name: "Changed" })).name).toBe("Changed");
  });

  test("PATCH on an archived generic CRUD row → 409", async () => {
    const base = `/api/v1/projects/${p.projId}/glossary`;
    const term = await c.post(base, { term: "ETL", definition: "Extract, transform, load" });
    await c.post(`${base}/${term.id}/archive`);
    expect((await c.call("PATCH", `${base}/${term.id}`, { definition: "changed" })).status).toBe(409);
    expect((await q("SELECT definition FROM glossary_term WHERE id = ?", [term.id]))[0]!.definition)
      .toBe("Extract, transform, load");
  });
});
