// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import { createHmac } from "node:crypto";
import {
  adminClient, API_BASE, billingCustomers, buildProject, q, setupIntegrationFile, waitForJobDone,
  type BuiltProject, type TestClient,
} from "./helpers.ts";
import { assertWebhookSecretAllowedForEnv, resolveWebhookSecret } from "../src/api/routes/webhooks.ts";

// The test API/worker get IMP_WEBHOOK_TEST_SECRET from scripts/test.sh and an
// empty IMP_WEBHOOK_SHARED_SECRET, so an endpoint without its own secret env
// var is "not configured".
const SECRET = process.env.IMP_WEBHOOK_TEST_SECRET ?? "";

function sign(body: string, env = "DEV", secret = SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(`${env}.${body}`).digest("hex")}`;
}
async function send(projId: number, epId: number, body: string, headers: Record<string, string> = {}) {
  const r = await fetch(`${API_BASE}/api/v1/webhooks/${projId}/${epId}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: r.status, body: json };
}

let c: TestClient;
let p: BuiltProject;
let hookEp: any;
let unconfiguredEp: any;
let versionedEp: any;

async function addWebhookSource(name: string, secretVar?: string, versionJsonpath?: string) {
  const sys = await c.post(`/api/v1/projects/${p.projId}/systems`, { name, role: "source", baseUrl: "http://webhook.invalid" });
  const ep = await c.post(`/api/v1/systems/${sys.id}/endpoints`, {
    name: `${name} inbound`, mechanism: "webhook", operation: "POST", idempotencyKeyJsonpath: "$.id",
    ...(secretVar ? { webhookSecretEnvVar: secretVar } : {}),
    ...(versionJsonpath ? { versionJsonpath } : {}),
  });
  const map = await c.post(`/api/v1/projects/${p.projId}/mappings`, {
    entity: "Customer", sourceEndpointId: ep.id, targetEndpointId: p.epB.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
  });
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy", required: true },
    { ordinal: 2, sourceField: "email", targetField: "email", transform: "trim" },
    { ordinal: 3, sourceField: "fullName", targetField: "fullName", transform: "trim" },
  ]) await c.post(`/api/v1/mappings/${map.id}/field-rules`, fr);
  const conn = await c.post(`/api/v1/projects/${p.projId}/connections`, {
    name: `${name} → Billing`, sourceEndpointId: ep.id, destEndpointId: p.epB.id, direction: "inbound", protocol: "https",
  });
  const flow = await c.post(`/api/v1/projects/${p.projId}/flows`, {
    name: `${name} push`, triggerType: "webhook", triggerEndpointId: ep.id, operationTypes: "upsert",
  });
  await c.post(`/api/v1/flows/${flow.id}/mappings`, { id: map.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow.id}/connections`, { id: conn.id, ordinal: 1 });
  return { sys, ep, map, flow };
}

beforeAll(async () => {
  if (!SECRET) throw new Error("IMP_WEBHOOK_TEST_SECRET is not set (run ./scripts/test.sh)");
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "Webhooks");
  hookEp = (await addWebhookSource("Pusher", "IMP_WEBHOOK_TEST_SECRET")).ep;
  unconfiguredEp = (await addWebhookSource("Silent")).ep;
  versionedEp = (await addWebhookSource("Versioned", "IMP_WEBHOOK_TEST_SECRET", "$.version")).ep;
});

async function runOf(jobId: number) {
  const [run] = await q(
    "SELECT records_total, records_succeeded, records_skipped, records_failed FROM flow_run WHERE job_id = ?", [jobId],
  );
  return run!;
}

describe("inbound webhooks", () => {
  test("no secret configured → 503", async () => {
    const body = JSON.stringify({ id: "w-x" });
    const r = await send(p.projId, unconfiguredEp.id, body, { "x-imp-signature": sign(body) });
    expect(r.status).toBe(503);
  });

  test("bad or missing signature → 401, nothing enqueued", async () => {
    const body = JSON.stringify({ id: "w-bad" });
    const before = await q("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ?", [p.projId]);
    expect((await send(p.projId, hookEp.id, body)).status).toBe(401);
    expect((await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body, "DEV", "wrong-secret") })).status).toBe(401);
    expect((await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body, "PROD") })).status).toBe(401);
    expect((await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(`${body} `) })).status).toBe(401);
    expect((await send(p.projId, hookEp.id, body, { "x-imp-signature": "sha256=zz" })).status).toBe(401);
    const after = await q("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ?", [p.projId]);
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n));
  });

  test("oversize body → 413", async () => {
    const body = JSON.stringify({ id: "w-big", pad: "x".repeat(1024 * 1024 + 10) });
    const r = await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body) });
    expect(r.status).toBe(413);
  });

  test("signed but not JSON → 400; unknown endpoint → 404", async () => {
    const body = "not json";
    expect((await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body) })).status).toBe(400);
    const ok = JSON.stringify({ id: "w" });
    expect((await send(p.projId, p.epA.id, ok, { "x-imp-signature": sign(ok) })).status).toBe(404);
    expect((await send(p.projId, 987654, ok, { "x-imp-signature": sign(ok) })).status).toBe(404);
  });

  test("good signature → 202; each job processes its own payload", async () => {
    const b1 = JSON.stringify({ id: "w-1", email: "w1@example.com", fullName: "Webhook One" });
    const b2 = JSON.stringify({ id: "w-2", email: "w2@example.com", fullName: "Webhook Two" });
    const r1 = await send(p.projId, hookEp.id, b1, { "x-imp-signature": sign(b1) });
    const r2 = await send(p.projId, hookEp.id, b2, { "x-imp-signature": sign(b2) });
    expect(r1.status).toBe(202);
    expect(r2.status).toBe(202);
    expect(r1.body.queued).toBe(true);
    expect(r1.body.jobId).not.toBe(r2.body.jobId);

    const j1 = await waitForJobDone(r1.body.jobId);
    const j2 = await waitForJobDone(r2.body.jobId);
    expect(j1.status).toBe("done");
    expect(j2.status).toBe("done");

    const billing = await billingCustomers();
    expect(billing.find((b: any) => b.externalId === "w-1")?.fullName).toBe("Webhook One");
    expect(billing.find((b: any) => b.externalId === "w-2")?.fullName).toBe("Webhook Two");

    for (const [jobId, pk] of [[r1.body.jobId, "w-1"], [r2.body.jobId, "w-2"]] as const) {
      const runs = await q("SELECT id, records_total, records_succeeded, trigger_source FROM flow_run WHERE job_id = ?", [jobId]);
      expect(runs.length).toBe(1);
      expect(runs[0]!.trigger_source).toBe("webhook");
      expect(runs[0]!.records_total).toBe(1);
      expect(runs[0]!.records_succeeded).toBe(1);
      const recs = await q("SELECT source_pk FROM record_sync_log WHERE flow_run_id = ?", [runs[0]!.id]);
      expect(recs.map((r) => r.source_pk)).toEqual([pk]);
    }
  });

  test("environment header selects the environment and is covered by the signature", async () => {
    const body = JSON.stringify({ id: "w-stg", email: "stg@example.com", fullName: "Staging" });
    const r = await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body, "STG"), "x-imp-environment": "stg" });
    expect(r.status).toBe(202);
    const [job] = await q(
      "SELECT e.code FROM job_queue j JOIN environment e ON e.id = j.environment_id WHERE j.id = ?", [r.body.jobId],
    );
    expect(job!.code).toBe("STG");
    expect((await waitForJobDone(r.body.jobId)).status).toBe("done");
  });

  test("signed empty body or non-object JSON → 422, nothing enqueued", async () => {
    const before = await q("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ?", [p.projId]);
    for (const body of ["", "   ", "null", "[]", "[{\"id\":\"w\"}]", "\"str\"", "42", "{}"]) {
      const r = await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body) });
      expect({ body, status: r.status }).toEqual({ body, status: 422 });
    }
    const after = await q("SELECT COUNT(*) AS n FROM job_queue WHERE project_id = ?", [p.projId]);
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n));
  });

  test("PROD with the endpoint's own secret is accepted", async () => {
    const body = JSON.stringify({ id: "w-prod", email: "prod@example.com", fullName: "Prod" });
    const r = await send(p.projId, hookEp.id, body, { "x-imp-signature": sign(body, "PROD"), "x-imp-environment": "PROD" });
    expect(r.status).toBe(202);
    await waitForJobDone(r.body.jobId);
  });

  test("same id with a changed version (version_jsonpath) is processed again", async () => {
    const ep = await c.get(`/api/v1/endpoints/${versionedEp.id}`);
    expect(ep.version_jsonpath).toBe("$.version");
    const v1 = JSON.stringify({ id: "w-v", version: "1", email: "v1@example.com", fullName: "Version One" });
    const r1 = await send(p.projId, versionedEp.id, v1, { "x-imp-signature": sign(v1) });
    expect(r1.status).toBe(202);
    expect((await waitForJobDone(r1.body.jobId)).status).toBe("done");
    expect((await runOf(r1.body.jobId)).records_succeeded).toBe(1);

    // Redelivery of the same version → skipped.
    const again = await send(p.projId, versionedEp.id, v1, { "x-imp-signature": sign(v1) });
    expect((await waitForJobDone(again.body.jobId)).status).toBe("done");
    const ra = await runOf(again.body.jobId);
    expect(ra.records_succeeded).toBe(0);
    expect(ra.records_skipped).toBe(1);

    // Same id, new version → loaded again.
    const v2 = JSON.stringify({ id: "w-v", version: "2", email: "v2@example.com", fullName: "Version Two" });
    const r2 = await send(p.projId, versionedEp.id, v2, { "x-imp-signature": sign(v2) });
    expect((await waitForJobDone(r2.body.jobId)).status).toBe("done");
    const rr = await runOf(r2.body.jobId);
    expect(rr.records_succeeded).toBe(1);
    expect(rr.records_skipped).toBe(0);
    expect((await billingCustomers()).find((b: any) => b.externalId === "w-v")?.fullName).toBe("Version Two");
  });
});

describe("webhook secret policy (unit)", () => {
  test("endpoint secret wins; shared fallback is flagged", () => {
    expect(resolveWebhookSecret("IMP_WEBHOOK_X", { IMP_WEBHOOK_X: "own", IMP_WEBHOOK_SHARED_SECRET: "shared" }))
      .toEqual({ secret: "own", perEndpoint: true });
    expect(resolveWebhookSecret("IMP_WEBHOOK_X", { IMP_WEBHOOK_SHARED_SECRET: "shared" }))
      .toEqual({ secret: "shared", perEndpoint: false });
    expect(resolveWebhookSecret(null, { IMP_WEBHOOK_SHARED_SECRET: "shared" }))
      .toEqual({ secret: "shared", perEndpoint: false });
    // Naming the shared variable explicitly is still the shared secret.
    expect(resolveWebhookSecret("IMP_WEBHOOK_SHARED_SECRET", { IMP_WEBHOOK_SHARED_SECRET: "shared" }))
      .toEqual({ secret: "shared", perEndpoint: false });
    // A name outside the allowed pattern is never read.
    expect(resolveWebhookSecret("PATH", { PATH: "/usr/bin", IMP_WEBHOOK_SHARED_SECRET: "" })).toBeNull();
    expect(resolveWebhookSecret(null, {})).toBeNull();
  });

  test("the shared fallback secret cannot target PROD", () => {
    const shared = { secret: "s", perEndpoint: false };
    const own = { secret: "s", perEndpoint: true };
    expect(() => assertWebhookSecretAllowedForEnv(shared, "PROD")).toThrow("webhook_prod_requires_endpoint_secret");
    try { assertWebhookSecretAllowedForEnv(shared, "PROD"); } catch (e) { expect((e as { status: number }).status).toBe(403); }
    expect(() => assertWebhookSecretAllowedForEnv(shared, "DEV")).not.toThrow();
    expect(() => assertWebhookSecretAllowedForEnv(shared, "STG")).not.toThrow();
    expect(() => assertWebhookSecretAllowedForEnv(own, "PROD")).not.toThrow();
  });
});
