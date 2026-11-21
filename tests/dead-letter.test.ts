// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, billingCustomers, buildProject, q, setupIntegrationFile, upsertCrmCustomer,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

// The billing stub answers 422 for an email without '@', so CRM customer
// c-bad fails at load time (retryable) while c-1001..c-1003 succeed.

let c: TestClient;
let p: BuiltProject;

async function activeDeadLetters() {
  return q("SELECT * FROM dead_letter WHERE flow_id = ? AND archived_at_UTC IS NULL ORDER BY id", [p.flow.id]);
}

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "Dead letters");
  await upsertCrmCustomer({ id: "c-bad", email: "bad", fullName: "Bad Mail", status: "A" });
});

describe("dead letters", () => {
  test("one failing record → one dead letter; the run is partial", async () => {
    const r = await c.post(`/api/v1/flows/${p.flow.id}/run?env=DEV&inline=true`);
    expect(r.run.status).toBe("partial");
    expect(r.run.records_succeeded).toBe(3);
    expect(r.run.records_failed).toBe(1);
    const dls = await activeDeadLetters();
    expect(dls.length).toBe(1);
    expect(dls[0]!.source_pk).toBe("c-bad");
    expect(Number(dls[0]!.attempt_count)).toBe(1);
    expect(Boolean(dls[0]!.retryable)).toBe(true);
    const api = await c.get<any[]>(`/api/v1/projects/${p.projId}/dead-letter`);
    expect(api.map((d) => d.id)).toEqual([dls[0]!.id]);
  });

  test("a repeated failure bumps attempt_count instead of adding rows", async () => {
    const r = await c.post(`/api/v1/flows/${p.flow.id}/run?env=DEV&inline=true`);
    expect(r.run.records_failed).toBe(1);
    expect(r.run.records_skipped).toBe(3);
    const dls = await q("SELECT * FROM dead_letter WHERE flow_id = ?", [p.flow.id]);
    expect(dls.length).toBe(1);
    expect(Number(dls[0]!.attempt_count)).toBe(2);
    expect(Number(dls[0]!.last_flow_run_id)).toBe(r.run.id);
  });

  test("reprocess that still fails keeps the dead letter active", async () => {
    const [dl] = await activeDeadLetters();
    const r = await c.post(`/api/v1/dead-letter/${dl!.id}/reprocess?inline=true`);
    expect(r.run.trigger_source).toBe("reprocess");
    expect(r.run.records_failed).toBe(1);
    const [after] = await q("SELECT * FROM dead_letter WHERE id = ?", [dl!.id]);
    expect(after!.archived_at_UTC).toBeNull();
    expect(Number(after!.attempt_count)).toBe(3);
    expect(Number(after!.reprocessed_run_id)).toBe(r.run.id);
    expect((await q("SELECT id FROM dead_letter WHERE flow_id = ?", [p.flow.id])).length).toBe(1);
  });

  test("reprocess after fixing the rule succeeds and archives the dead letter", async () => {
    const emailRule = p.fieldRules.find((f) => f.target_field === "email");
    expect(emailRule).toBeDefined();
    await c.patch(`/api/v1/field-rules/${emailRule.id}`, { transform: "constant", transformArgs: { value: "fixed@example.com" } });
    const [dl] = await activeDeadLetters();
    const r = await c.post(`/api/v1/dead-letter/${dl!.id}/reprocess?inline=true`);
    expect(r.run.records_succeeded).toBe(1);
    expect(r.run.records_failed).toBe(0);
    const [after] = await q("SELECT * FROM dead_letter WHERE id = ?", [dl!.id]);
    expect(after!.archived_at_UTC).not.toBeNull();
    expect((await billingCustomers()).find((b: any) => b.externalId === "c-bad")?.email).toBe("fixed@example.com");
    expect((await activeDeadLetters()).length).toBe(0);
    // Archived → reprocess again is a conflict.
    expect((await c.call("POST", `/api/v1/dead-letter/${dl!.id}/reprocess?inline=true`, {})).status).toBe(409);
    // Still visible with archived=true.
    const all = await c.get<any[]>(`/api/v1/projects/${p.projId}/dead-letter?archived=true`);
    expect(all.some((d) => d.id === dl!.id)).toBe(true);
  });

  test("non-numeric / unknown dead-letter id", async () => {
    expect((await c.call("POST", "/api/v1/dead-letter/abc/reprocess", {})).status).toBe(422);
    expect((await c.call("POST", "/api/v1/dead-letter/987654/reprocess", {})).status).toBe(404);
  });
});
