// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Drift check, Phase 3: a linked workflow (mock n8n served by this process,
// API key IMP_SECRET_N8N_TEST) is compared with the project's latest design
// release (pushed to a local bare repository, file://). Also covers the API
// tokens and the CI routes that use them.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  adminClient, buildProject, clientFor, createClient, createUser, q, resetApiCaches, setupIntegrationFile, TestClient,
  USER_PASSWORD, type BuiltProject,
} from "./helpers.ts";

const KEY = process.env.IMP_SECRET_N8N_TEST ?? "n8n-test-key";
const MOCK_PORT = Number(process.env.IMP_TEST_N8N_DRIFT_MOCK_PORT ?? 28622);
const BASE = `http://127.0.0.1:${MOCK_PORT}`;

// A workflow that does what the design of buildProject() says: on demand,
// read CRM, write Billing with the documented credential, map the four fields.
function baseNodes(): any[] {
  return [
    { name: "Start", type: "n8n-nodes-base.manualTrigger", parameters: {} },
    { name: "Read CRM", type: "n8n-nodes-base.httpRequest", parameters: { url: "https://crm.example.test/customers" } },
    { name: "Map", type: "n8n-nodes-base.set", parameters: { assignments: { assignments: [
      { name: "externalId", value: "={{ $json.id }}" }, { name: "email", value: "={{ $json.email }}" },
      { name: "fullName", value: "={{ $json.fullName }}" }, { name: "status", value: "={{ $json.status }}" },
    ] } } },
    { name: "Write Billing", type: "n8n-nodes-base.httpRequest", parameters: { method: "POST", url: "https://billing.example.test/customers" },
      credentials: { httpHeaderAuth: { id: "5", name: "Billing key" } } },
  ];
}
let nodes = baseNodes();
let missing = false;

const mock = Bun.serve({
  port: MOCK_PORT,
  hostname: "127.0.0.1",
  fetch(req) {
    if (req.headers.get("x-n8n-api-key") !== KEY) return Response.json({ message: "unauthorized" }, { status: 401 });
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === "/api/v1/workflows") return Response.json({ data: [{ id: "wfd", name: "Customer sync", active: true }], nextCursor: null });
    if (p === "/api/v1/workflows/wfd" && !missing) {
      return Response.json({ id: "wfd", name: "Customer sync", active: true, versionId: "v-1", updatedAt: "2026-11-22T10:00:00.000Z", nodes, connections: {} });
    }
    if (p === "/api/v1/executions") return Response.json({ data: [], nextCursor: null });
    return Response.json({ message: "nf" }, { status: 404 });
  },
});

let root: string;
let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let P: BuiltProject;
let stable: string;
let impl: any;
const anon = new TestClient();

const flowDrift = () => viewer.get(`/api/v1/flows/${P.flow.id}/drift`);
const check = () => ed.post(`/api/v1/flows/${P.flow.id}/drift/check`, {});
const rules = (item: any) => item.findings.filter((f: any) => f.severity !== "info").map((f: any) => `${f.severity}:${f.rule}`);
const release = () => im.post(`/api/v1/projects/${P.projId}/releases`, {});

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "imp-drift-test-"));
  await setupIntegrationFile();
  admin = await adminClient();
  await createUser("dr-im@test.local", "editor");
  await createUser("dr-ed@test.local", "editor");
  await createUser("dr-view@test.local", "viewer");
  im = await clientFor("dr-im@test.local", USER_PASSWORD);
  P = await buildProject(im, "Drift P");
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "dr-ed@test.local", role: "editor" });
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "dr-view@test.local", role: "viewer" });
  ed = await clientFor("dr-ed@test.local", USER_PASSWORD);
  viewer = await clientFor("dr-view@test.local", USER_PASSWORD);
  stable = (await q<{ stable_id: string }>("SELECT stable_id FROM project WHERE id = ?", [P.projId]))[0]!.stable_id;
  // The n8n credential the workflow uses, documented by the naming convention.
  await im.post(`/api/v1/projects/${P.projId}/credential-locations`, { endpointId: P.epB.id, secretType: "api_key", storeLocation: "n8n:Billing key" });
  const dir = join(root, "designs.git");
  const p = Bun.spawn(["git", "init", "--bare", "-q", "-b", "main", dir], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  if ((await p.exited) !== 0) throw new Error("git init failed");
  await admin.post("/api/v1/admin/git-targets", { name: "Drift designs", remoteUrl: `file://${dir}`, releaseOnLock: false });
});

afterAll(async () => {
  await admin.patch("/api/v1/settings", { gitTargetEnabled: false, executionAdapterEnabled: false }).catch(() => {});
  mock.stop(true);
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

describe("drift switched off", () => {
  test("GET says disabled, POST is 409", async () => {
    expect(await flowDrift()).toEqual({ enabled: false, release: null, status: null, counts: null, items: [] });
    expect(await viewer.get(`/api/v1/projects/${P.projId}/drift`)).toMatchObject({ enabled: false });
    const r = await ed.call("POST", `/api/v1/flows/${P.flow.id}/drift/check`, {});
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("drift_check_disabled");
  });

  test("the execution adapter alone is not enough", async () => {
    await admin.patch("/api/v1/settings", { executionAdapterEnabled: true });
    expect((await flowDrift()).enabled).toBe(false);
    expect((await ed.call("POST", `/api/v1/projects/${P.projId}/drift/check`, {})).status).toBe(409);
  });
});

describe("drift check", () => {
  test("switch on and link: no release yet", async () => {
    await admin.patch("/api/v1/settings", { gitTargetEnabled: true });
    const et = await admin.post("/api/v1/admin/execution-targets", { name: "Drift mock n8n", baseUrl: BASE, apiKeySecretName: "IMP_SECRET_N8N_TEST" });
    const env = await admin.post(`/api/v1/projects/${P.projId}/environments-crud`, { code: "DDEV", name: "Drift dev" });
    impl = await im.post(`/api/v1/flows/${P.flow.id}/implementations`, { environmentId: env.id, executionTargetId: et.id, externalWorkflowId: "wfd" });
    const r = await check();
    expect(r.checked).toBe(1);
    expect(r.release).toBeNull();
    expect(r.status).toBe("no_release");
    expect(r.items[0]).toMatchObject({ implementation_id: impl.id, environment: "DDEV", status: "no_release", checked_via: "manual" });
  });

  test("viewers read, only editors check", async () => {
    expect((await viewer.call("POST", `/api/v1/flows/${P.flow.id}/drift/check`, {})).status).toBe(403);
    expect((await viewer.call("POST", `/api/v1/projects/${P.projId}/drift/check`, {})).status).toBe(403);
    const outsider = await createUser("dr-out@test.local", "editor").then(() => clientFor("dr-out@test.local", USER_PASSWORD));
    expect([403, 404]).toContain((await outsider.call("GET", `/api/v1/flows/${P.flow.id}/drift`)).status);
  });

  test("after a release the matching workflow is in sync", async () => {
    const rel = await release();
    expect(rel.push_status).toBe("pushed");
    const r = await check();
    expect(r.release.version).toBe(rel.version);
    const item = r.items[0];
    expect(rules(item)).toEqual([]);
    expect(item.status).toBe("in_sync");
    expect(item.release_version).toBe(rel.version);
    expect(item.stale).toBe(false);
    expect(r.status).toBe("in_sync");
  });

  test("an undocumented host is flagged as an error (exit criterion)", async () => {
    nodes = [...baseNodes(), { name: "Leak", type: "n8n-nodes-base.httpRequest", parameters: { url: "https://pastebin.example.org/api" } }];
    const r = await check();
    expect(r.items[0].status).toBe("drift");
    expect(rules(r.items[0])).toEqual(["error:drift.host.undocumented"]);
    expect(r.items[0].findings[0].message).toContain("pastebin.example.org");
    expect(r.items[0].findings[0].nodeName).toBe("Leak");
    const proj = await viewer.get(`/api/v1/projects/${P.projId}/drift`);
    expect(proj.status).toBe("drift");
    expect(proj.counts.error).toBe(1);
  });

  test("a different trigger is an error", async () => {
    nodes = baseNodes().map((n) => n.name === "Start" ? { name: "Every 5", type: "n8n-nodes-base.scheduleTrigger", parameters: { rule: { interval: [{ field: "cronExpression", expression: "*/5 * * * *" }] } } } : n);
    expect(rules((await check()).items[0])).toEqual(["error:drift.trigger.type"]);
  });

  test("a different schedule is a warning", async () => {
    await im.patch(`/api/v1/flows/${P.flow.id}`, { triggerType: "schedule", triggerCron: "0 * * * *" });
    await release();
    const r = await check();
    expect(r.items[0].release_version).toBe(r.release.version);
    expect(rules(r.items[0])).toEqual(["warning:drift.trigger.schedule"]);
    // Same schedule with a seconds field: in sync.
    nodes = baseNodes().map((n) => n.name === "Start" ? { name: "Hourly", type: "n8n-nodes-base.scheduleTrigger", parameters: { rule: { interval: [{ field: "cronExpression", expression: "0 0 * * * *" }] } } } : n);
    expect((await check()).items[0].status).toBe("in_sync");
  });

  test("an undocumented credential is a warning", async () => {
    nodes = nodes.map((n) => n.name === "Write Billing" ? { ...n, credentials: { httpHeaderAuth: { id: "6", name: "Someone's key" } } } : n);
    const item = (await check()).items[0];
    expect(rules(item)).toEqual(["warning:drift.credential.undocumented"]);
    expect(item.findings.some((f: any) => f.rule === "drift.credential.unused")).toBe(true);
  });

  test("a mapped field the workflow does not set is a warning", async () => {
    nodes = nodes.map((n) => n.name === "Write Billing" ? { ...n, credentials: { httpHeaderAuth: { id: "5", name: "Billing key" } } } : n)
      .map((n) => n.name === "Map" ? { ...n, parameters: { assignments: { assignments: [{ name: "externalId", value: "x" }, { name: "email", value: "y" }, { name: "fullName", value: "z" }] } } } : n);
    const item = (await check()).items[0];
    expect(rules(item)).toEqual(["warning:drift.mapping.field"]);
    expect(item.findings[0].message).toContain("status");
  });

  test("an unreadable workflow is stored as a failed check", async () => {
    missing = true;
    const r = await check();
    expect(r.items[0].status).toBe("error");
    expect(r.items[0].message).toBeTruthy();
    expect(r.status).toBe("error");
    missing = false;
    nodes = baseNodes().map((n) => n.name === "Start" ? { name: "Hourly", type: "n8n-nodes-base.scheduleTrigger", parameters: { rule: { interval: [{ field: "cronExpression", expression: "0 * * * *" }] } } } : n);
    expect((await check()).status).toBe("in_sync");
  });

  test("a newer release marks stored results as stale until checked", async () => {
    await q("UPDATE flow_drift SET release_version = release_version - 1, design_release_id = NULL");
    const r = await flowDrift();
    expect(r.items[0].stale).toBe(true);
    expect(r.status).toBe("unchecked");
    await ed.post(`/api/v1/projects/${P.projId}/drift/check`, {});
    expect((await flowDrift()).items[0].stale).toBe(false);
  });
});

describe("API tokens and CI", () => {
  let token: string;
  let tokenRow: any;
  const ci = (method: string, path: string, tok: string | null = token) =>
    anon.call(method, path, method === "POST" ? {} : undefined, tok ? { authorization: `Bearer ${tok}` } : {});

  test("only platform admins manage tokens", async () => {
    expect((await im.call("GET", "/api/v1/admin/api-tokens")).status).toBe(403);
    expect((await im.call("POST", "/api/v1/admin/api-tokens", { name: "x", scopes: ["drift:read"] })).status).toBe(403);
    expect((await admin.call("POST", "/api/v1/admin/api-tokens", { name: "x", scopes: [] })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/api-tokens", { name: "x", scopes: ["admin"] })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/api-tokens", { name: "x", scopes: ["drift:read"], expiresAtUTC: "2020-01-01T00:00:00Z" })).status).toBe(422);
  });

  test("a new token is shown once; only its hash is stored", async () => {
    tokenRow = await admin.post("/api/v1/admin/api-tokens", { name: "Pipeline", scopes: ["drift:read", "drift:check"] });
    token = tokenRow.token;
    expect(token).toMatch(/^imp_[A-Za-z0-9_-]{43}$/);
    expect(tokenRow.token_prefix).toBe(token.slice(0, 12));
    const db = (await q("SELECT token_sha256 FROM api_token WHERE id = ?", [tokenRow.id]))[0]!;
    expect(db.token_sha256).toBe(createHash("sha256").update(token).digest("hex"));
    const list = await admin.get("/api/v1/admin/api-tokens");
    expect(JSON.stringify(list)).not.toContain(token);
    expect(list[0].token).toBeUndefined();
    expect(list[0].token_sha256).toBeUndefined();
    const audit = await q("SELECT after_json FROM audit_entry WHERE entity_type = 'api_token' AND entity_id = ?", [tokenRow.id]);
    expect(audit.length).toBe(1);
    expect(JSON.stringify(audit)).not.toContain(db.token_sha256);
    expect((await admin.call("POST", "/api/v1/admin/api-tokens", { name: "pipeline", scopes: ["drift:read"] })).status).toBe(409);
  });

  test("CI reads the report and runs a check (throttled)", async () => {
    const r = await ci("GET", `/api/v1/ci/projects/${stable}/drift`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ project: stable, ok: true, status: "in_sync", failOn: "drift" });
    const c1 = await ci("POST", `/api/v1/ci/projects/${stable}/drift/check`);
    expect(c1.body).toMatchObject({ checked: 1, throttled: false, ok: true });
    const stored = (await q("SELECT checked_via FROM flow_drift WHERE flow_implementation_id = ?", [impl.id]))[0]!;
    expect(stored.checked_via).toBe("ci");
    const c2 = await ci("POST", `/api/v1/ci/projects/${stable}/drift/check`);
    expect(c2.body).toMatchObject({ checked: 0, throttled: true });
    expect((await q("SELECT last_used_at_UTC FROM api_token WHERE id = ?", [tokenRow.id]))[0]!.last_used_at_UTC).not.toBeNull();
  });

  test("the test-only cache reset (run by resetDb) clears the CI throttle", async () => {
    await resetApiCaches();
    const c3 = await ci("POST", `/api/v1/ci/projects/${stable}/drift/check`);
    expect(c3.body).toMatchObject({ checked: 1, throttled: false });
  });

  test("drift fails CI; failOn=error ignores warnings", async () => {
    nodes = nodes.map((n) => n.name === "Map" ? { ...n, parameters: {} } : n);
    await check();
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`)).body.ok).toBe(false);
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift?failOn=error`)).body.ok).toBe(true);
    nodes = [...nodes, { name: "Leak", type: "n8n-nodes-base.httpRequest", parameters: { url: "https://pastebin.example.org" } }];
    await check();
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift?failOn=error`)).body.ok).toBe(false);
  });

  test("missing, unknown, revoked and expired tokens are 401; missing scope 403", async () => {
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`, null)).status).toBe(401);
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`, "imp_" + "x".repeat(43))).status).toBe(401);
    const ro = await admin.post("/api/v1/admin/api-tokens", { name: "Read only", scopes: ["drift:read"] });
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`, ro.token)).status).toBe(200);
    expect((await ci("POST", `/api/v1/ci/projects/${stable}/drift/check`, ro.token)).status).toBe(403);
    await q("UPDATE api_token SET expires_at_UTC = now() - interval '1 minute' WHERE id = ?", [ro.id]);
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`, ro.token)).status).toBe(401);
    const rv = await admin.post(`/api/v1/admin/api-tokens/${ro.id}/revoke`, {});
    expect(rv.revoked_at_UTC).not.toBeNull();
    expect((await admin.call("POST", `/api/v1/admin/api-tokens/${ro.id}/revoke`, {})).status).toBe(409);
    expect((await admin.get("/api/v1/admin/api-tokens")).some((t: any) => t.id === ro.id)).toBe(false);
    expect((await admin.get("/api/v1/admin/api-tokens?includeRevoked=true")).some((t: any) => t.id === ro.id)).toBe(true);
  });

  test("a client-restricted token cannot see other clients' projects", async () => {
    const other = await createClient(admin, "DRIFTX");
    const t = await admin.post("/api/v1/admin/api-tokens", { name: "Other client", scopes: ["drift:read"], clientId: other.id });
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`, t.token)).status).toBe(404);
    expect((await ci("GET", "/api/v1/ci/projects/NOPE-99/drift")).status).toBe(404);
  });

  test("tokens and cookies never cross over", async () => {
    expect((await anon.call("GET", `/api/v1/projects/${P.projId}/drift`, undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await anon.call("GET", "/api/v1/auth/me", undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await admin.call("GET", `/api/v1/ci/projects/${stable}/drift`)).status).toBe(401);
  });

  test("drift off: CI answers 409 after authenticating", async () => {
    await admin.patch("/api/v1/settings", { gitTargetEnabled: false });
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`)).status).toBe(409);
    const rv = await admin.post(`/api/v1/admin/api-tokens/${tokenRow.id}/revoke`, {});
    expect(rv.revoked_at_UTC).not.toBeNull();
    expect((await ci("GET", `/api/v1/ci/projects/${stable}/drift`)).status).toBe(401);
  });
});
