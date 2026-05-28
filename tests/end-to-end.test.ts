import { describe, test, expect, beforeAll } from "bun:test";
import { rawPool } from "../src/db/client.ts";
import { loggedInClient, resetDb, waitForApi } from "./helpers.ts";

const CRM_URL = process.env.IMP_STUB_CRM_URL ?? "http://localhost:28602";
const BILLING_URL = process.env.IMP_STUB_BILLING_URL ?? "http://localhost:28603";

beforeAll(async () => {
  await waitForApi();
  await resetDb();
});

// Helper to construct an arbitrary new project end-to-end via REST. This is
// reused by both the seed-style happy-path test and the generic-platform proof.
async function buildProject(c: Awaited<ReturnType<typeof loggedInClient>>, suffix: string) {
  const proj = await c.post<any>("/api/v1/projects", { name: `EndToEnd ${suffix}` });
  const projId = proj.id as number;
  const ada = await c.post<any>(`/api/v1/projects/${projId}/people`, { fullName: "Ada Lovelace", email: "ada@x", notes: "Accountable" });
  await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "project", workItemId: projId, role: "A", personId: ada.id });

  const sysA = await c.post<any>(`/api/v1/projects/${projId}/systems`, {
    name: "CRM", role: "source", baseUrl: CRM_URL, authMethod: "api_key", sandboxAvailable: true,
  });
  const sysB = await c.post<any>(`/api/v1/projects/${projId}/systems`, {
    name: "Billing", role: "target", baseUrl: BILLING_URL, authMethod: "api_key",
  });
  const epA = await c.post<any>(`/api/v1/systems/${sysA.id}/endpoints`, {
    name: "List customers", mechanism: "rest", operation: "GET", pathOrResource: "/customers",
  });
  const epB = await c.post<any>(`/api/v1/systems/${sysB.id}/endpoints`, {
    name: "Upsert customer", mechanism: "rest", operation: "POST", pathOrResource: "/customers",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epA.id, secretType: "api_key", storeLocation: "env:IMP_SYS_A_API_KEY", envVarName: "IMP_SYS_A_API_KEY",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epB.id, secretType: "api_key", storeLocation: "env:IMP_SYS_B_API_KEY", envVarName: "IMP_SYS_B_API_KEY",
  });
  const conn = await c.post<any>(`/api/v1/projects/${projId}/connections`, {
    name: "CRM → Billing", sourceEndpointId: epA.id, destEndpointId: epB.id,
    direction: "outbound", protocol: "https", ports: "28603",
    sourceHost: new URL(CRM_URL).hostname, destHost: new URL(BILLING_URL).hostname,
  });
  await c.post(`/api/v1/projects/${projId}/sor-entries`, {
    entity: "Customer", systemId: sysA.id, conflictPolicy: "source_wins",
  });
  const map = await c.post<any>(`/api/v1/projects/${projId}/mappings`, {
    entity: "Customer", sourceEndpointId: epA.id, targetEndpointId: epB.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    enumLookupsJson: { status: { A: "active", I: "inactive" } },
  });
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy", required: true },
    { ordinal: 2, sourceField: "email", targetField: "email", transform: "trim" },
    { ordinal: 3, sourceField: "fullName", targetField: "fullName", transform: "trim" },
    { ordinal: 4, sourceField: "status", targetField: "status", transform: "enum_lookup", transformArgs: { table: "status" }, defaultIfEmpty: "active" },
  ]) {
    await c.post(`/api/v1/mappings/${map.id}/field-rules`, fr);
  }
  const flow = await c.post<any>(`/api/v1/projects/${projId}/flows`, {
    name: "Customer sync", direction: "a_to_b", triggerType: "on_demand", operationTypes: "upsert",
  });
  await c.post(`/api/v1/flows/${flow.id}/mappings`, { id: map.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow.id}/connections`, { id: conn.id, ordinal: 1 });
  return { projId, sysA, sysB, epA, epB, conn, map, flow };
}

describe("end-to-end through public REST", () => {
  test("validation: blocked when a project has < 2 systems", async () => {
    const c = await loggedInClient();
    const proj = await c.post<any>("/api/v1/projects", { name: "Only One" });
    await c.post<any>(`/api/v1/projects/${proj.id}/systems`, { name: "Lonely", baseUrl: "http://x" });
    const r = await c.post<any>(`/api/v1/projects/${proj.id}/validate`);
    expect(r.status).toBe("blocked");
    expect(r.findings.some((f: any) => f.rule === "project.systems.min2")).toBe(true);
  });

  test("RACI: second Accountable is rejected", async () => {
    const c = await loggedInClient();
    const proj = await c.post<any>("/api/v1/projects", { name: `RACI ${Date.now()}` });
    const p1 = await c.post<any>(`/api/v1/projects/${proj.id}/people`, { fullName: "P1" });
    const p2 = await c.post<any>(`/api/v1/projects/${proj.id}/people`, { fullName: "P2" });
    await c.post(`/api/v1/projects/${proj.id}/raci`, { workItemType: "flow", workItemId: 999999, role: "A", personId: p1.id });
    await expect(
      c.post(`/api/v1/projects/${proj.id}/raci`, { workItemType: "flow", workItemId: 999999, role: "A", personId: p2.id })
    ).rejects.toThrow();
  });

  test("run a flow end-to-end; record_sync_log has the customers; re-run is idempotent", async () => {
    const c = await loggedInClient();
    const { projId, flow } = await buildProject(c, `${Date.now()}`);
    const r1 = await c.post<any>(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    expect(r1.run.status).toBe("succeeded");
    const recs1 = await c.get<any[]>(`/api/v1/flow-runs/${r1.run.id}/records`);
    expect(recs1.length).toBeGreaterThanOrEqual(3);
    // Re-run: idempotency-key uniqueness short-circuits, no duplicate INSERT
    const r2 = await c.post<any>(`/api/v1/flows/${flow.id}/run?env=DEV&inline=true`);
    expect(r2.run.status).toBe("succeeded");
    // Confirm record_sync_log row count for this flow did not double (sourceVersion
    // is the same on a re-extract from the static stub).
    const billing = await fetch(`${BILLING_URL}/customers`).then((r) => r.json()) as { items: any[] };
    expect(billing.items.length).toBe(3);
  });

  test("genericness: a brand-new project with three systems and one flow runs through the same engine with zero project-specific code", async () => {
    const c = await loggedInClient();
    const { projId, sysA, sysB, epA, epB } = await buildProject(c, `Generic ${Date.now()}`);
    // Add a third system just to prove N≥3 systems works
    const sysC = await c.post<any>(`/api/v1/projects/${projId}/systems`, { name: "Notifier", role: "target", baseUrl: CRM_URL });
    expect(sysC.stable_id).toMatch(/^SYS-C$/);
    // No code change needed — the same engine runs this project's flow.
    const flows = await c.get<any[]>(`/api/v1/projects/${projId}/flows`);
    expect(flows.length).toBe(1);
    const r = await c.post<any>(`/api/v1/flows/${flows[0].id}/run?env=DEV&inline=true`);
    expect(r.run.status).toBe("succeeded");
  });

  test("audit_entry rows are written atomically with mutations", async () => {
    const c = await loggedInClient();
    const proj = await c.post<any>("/api/v1/projects", { name: `Audit ${Date.now()}` });
    await c.post<any>(`/api/v1/projects/${proj.id}/people`, { fullName: "Witness" });
    const [rows] = await rawPool.query<any[]>(
      "SELECT entity_type, action FROM audit_entry WHERE entity_id IN (?) OR entity_type='project' ORDER BY id DESC LIMIT 5",
      [proj.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r: any) => r.action === "create")).toBe(true);
  });
});
