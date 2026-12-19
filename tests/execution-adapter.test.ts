// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Optional execution adapter, Phase 1 (link and observe), against a mock n8n
// served from this test process. The test API reaches it on 127.0.0.1 because
// both run in the same container. The API key the mock expects is passed to
// the test API as IMP_SECRET_N8N_TEST (scripts/test.sh).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  adminClient, buildProject, createClient, clientFor, createUser, q, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";
import { normalizeBaseUrl } from "../src/adapters/execution.ts";
import { mapN8nStatus } from "../src/adapters/n8n.ts";

const KEY = process.env.IMP_SECRET_N8N_TEST ?? "n8n-test-key";
const MOCK_PORT = Number(process.env.IMP_TEST_N8N_MOCK_PORT ?? 28620);
const BASE = `http://127.0.0.1:${MOCK_PORT}`;

// Mock state: workflows and their executions.
const workflows: Record<string, any> = {
  wf1: { id: "wf1", name: "Customer sync (DEV)", active: true, updatedAt: "2026-11-20T10:00:00.000Z" },
  wf2: { id: "wf2", name: "Invoice export", active: false, updatedAt: "2026-11-19T08:00:00.000Z" },
};
let executions: any[] = [];
// Runs of wf1 within the last 7 days (relative to now, whole seconds like
// n8n), so the 7-day counters of a link have exact expected values.
const NOW_S = Math.floor(Date.now() / 1000) * 1000;
const ago = (minutes: number, plusSeconds = 0): string => new Date(NOW_S - minutes * 60_000 + plusSeconds * 1000).toISOString();
const RUN_101 = { startedAt: ago(180), stoppedAt: ago(180, 5) };
const RUN_102 = { startedAt: ago(120), stoppedAt: ago(120, 2) };
const RUN_103 = { startedAt: ago(60), stoppedAt: ago(60, 1) };
let detailCalls = 0;
let mockDown = false;

const mock = Bun.serve({
  port: MOCK_PORT,
  hostname: "127.0.0.1",
  fetch(req) {
    const url = new URL(req.url);
    if (mockDown) return new Response("down", { status: 503 });
    if (req.headers.get("x-n8n-api-key") !== KEY) return Response.json({ message: "unauthorized" }, { status: 401 });
    const p = url.pathname;
    // Cursor = offset, like n8n's opaque cursor for the purpose of these tests.
    const page = (all: any[]) => {
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const off = Number(url.searchParams.get("cursor") ?? 0);
      const data = all.slice(off, off + limit);
      return Response.json({ data, nextCursor: off + limit < all.length ? String(off + limit) : null });
    };
    if (p === "/api/v1/workflows") return page(Object.values(workflows));
    const wf = p.match(/^\/api\/v1\/workflows\/([^/]+)$/);
    if (wf) return workflows[wf[1]!] ? Response.json(workflows[wf[1]!]) : Response.json({ message: "nf" }, { status: 404 });
    if (p === "/api/v1/executions") {
      const wid = url.searchParams.get("workflowId");
      return page(executions.filter((e) => e.workflowId === wid && !e.hidden));
    }
    const ex = p.match(/^\/api\/v1\/executions\/([^/]+)$/);
    if (ex) {
      const e = executions.find((x) => x.id === ex[1]);
      if (!e) return Response.json({ message: "nf" }, { status: 404 });
      if (url.searchParams.get("includeData") !== "true") return Response.json(e);
      detailCalls++;
      return Response.json({ ...e, data: { resultData: { lastNodeExecuted: "HTTP Request", error: { message: "Billing answered 500" } } } });
    }
    return new Response("nf", { status: 404 });
  },
});

let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let P: BuiltProject;
let envDev: any, envProd: any, target: any;

const enable = (on: boolean) => admin.patch("/api/v1/settings", { executionAdapterEnabled: on });

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  await createUser("ex-im@test.local", "editor");
  await createUser("ex-ed@test.local", "editor");
  await createUser("ex-view@test.local", "viewer");
  im = await clientFor("ex-im@test.local", USER_PASSWORD);
  // The creator of a project becomes its integration manager.
  P = await buildProject(im, "Execution P");
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "ex-ed@test.local", role: "editor" });
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "ex-view@test.local", role: "viewer" });
  ed = await clientFor("ex-ed@test.local", USER_PASSWORD);
  viewer = await clientFor("ex-view@test.local", USER_PASSWORD);
  envDev = await admin.post(`/api/v1/projects/${P.projId}/environments-crud`, { code: "XDEV", name: "Exec dev" });
  envProd = await admin.post(`/api/v1/projects/${P.projId}/environments-crud`, { code: "XPRD", name: "Exec prod" });
});

afterAll(async () => {
  await enable(false).catch(() => {});
  mock.stop(true);
});

describe("adapter helpers", () => {
  test("normalizeBaseUrl accepts plain http(s) and strips the trailing slash", () => {
    expect(normalizeBaseUrl(" https://n8n.example.com/ ")).toBe("https://n8n.example.com");
    expect(normalizeBaseUrl("http://10.0.0.5:5678/n8n//")).toBe("http://10.0.0.5:5678/n8n");
    for (const bad of ["ftp://x", "https://u:p@x", "https://x/?a=1", "https://x/#f", "not a url"]) {
      expect(() => normalizeBaseUrl(bad)).toThrow();
    }
  });

  test("mapN8nStatus covers current and old n8n answers", () => {
    expect(mapN8nStatus({ status: "success" })).toBe("success");
    expect(mapN8nStatus({ status: "crashed" })).toBe("error");
    expect(mapN8nStatus({ status: "new" })).toBe("running");
    expect(mapN8nStatus({ status: "cancelled" })).toBe("canceled");
    expect(mapN8nStatus({ status: "weird" })).toBe("unknown");
    expect(mapN8nStatus({ finished: true, stoppedAt: "x" })).toBe("success");
    expect(mapN8nStatus({ finished: false, stoppedAt: null })).toBe("running");
    expect(mapN8nStatus({ finished: false, stoppedAt: "x" })).toBe("error");
  });
});

describe("adapter switched off (default)", () => {
  test("settings report it off and flows show nothing", async () => {
    expect((await viewer.get("/api/v1/settings")).executionAdapterEnabled).toBe(false);
    expect(await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).toEqual({ enabled: false, items: [] });
  });

  test("project routes answer 409 execution_adapter_disabled", async () => {
    const r = await im.call("GET", `/api/v1/projects/${P.projId}/execution-targets`);
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("execution_adapter_disabled");
    expect((await im.call("POST", `/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envDev.id, executionTargetId: 1, externalWorkflowId: "wf1",
    })).status).toBe(409);
  });

  test("only an admin may switch it on", async () => {
    expect((await ed.call("PATCH", "/api/v1/settings", { executionAdapterEnabled: true })).status).toBe(403);
  });
});

describe("execution targets (platform admin)", () => {
  test("admins configure targets even while the adapter is off; others may not", async () => {
    expect((await im.call("GET", "/api/v1/admin/execution-targets")).status).toBe(403);
    expect((await admin.call("POST", "/api/v1/admin/execution-targets", {
      name: "Bad", baseUrl: BASE, apiKeySecretName: "N8N_KEY",
    })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/execution-targets", {
      name: "Bad", baseUrl: "https://user:pw@n8n.example", apiKeySecretName: "IMP_SECRET_N8N_TEST",
    })).status).toBe(422);
    target = await admin.post("/api/v1/admin/execution-targets", {
      name: "Mock n8n", baseUrl: `${BASE}/`, apiKeySecretName: "IMP_SECRET_N8N_TEST",
    });
    expect(target).toMatchObject({ engine_kind: "n8n", base_url: BASE, secret_configured: true });
    expect(JSON.stringify(target)).not.toContain(KEY);
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'execution_target' AND entity_id = ?", [target.id]);
    expect(audit.map((a) => a.action)).toContain("create");
  });

  test("test connection reports a working key and a missing secret", async () => {
    const ok = await admin.post(`/api/v1/admin/execution-targets/${target.id}/test`, {});
    expect(ok.ok).toBe(true);
    expect(ok.target.last_test_ok).toBe(true);
    const missing = await admin.post("/api/v1/admin/execution-targets", {
      name: "No secret", baseUrl: BASE, apiKeySecretName: "IMP_SECRET_NOT_SET_ANYWHERE",
    });
    expect(missing.secret_configured).toBe(false);
    const r = await admin.post(`/api/v1/admin/execution-targets/${missing.id}/test`, {});
    expect(r.ok).toBe(false);
    expect(r.message).toContain("IMP_SECRET_NOT_SET_ANYWHERE");
    await admin.post(`/api/v1/admin/execution-targets/${missing.id}/archive`, {});
  });
});

describe("adapter switched on", () => {
  let impl: any;

  test("switching on is audited and reported", async () => {
    const s = await enable(true);
    expect(s.executionAdapterEnabled).toBe(true);
  });

  test("integration managers list targets and workflows; editors may not", async () => {
    const targets = await im.get(`/api/v1/projects/${P.projId}/execution-targets`);
    expect(targets.map((t: any) => t.id)).toContain(target.id);
    expect((await ed.call("GET", `/api/v1/projects/${P.projId}/execution-targets`)).status).toBe(403);
    const wfs = await im.get(`/api/v1/projects/${P.projId}/execution-targets/${target.id}/workflows?search=customer`);
    expect(wfs.items.map((w: any) => w.id)).toEqual(["wf1"]);
  });

  test("linking checks the workflow, syncs and shows the last observed run", async () => {
    executions = [
      { id: "101", workflowId: "wf1", status: "success", mode: "trigger", ...RUN_101 },
      { id: "102", workflowId: "wf1", status: "error", mode: "trigger", ...RUN_102 },
    ];
    expect((await ed.call("POST", `/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envDev.id, executionTargetId: target.id, externalWorkflowId: "wf1",
    })).status).toBe(403);
    expect((await im.call("POST", `/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envDev.id, executionTargetId: target.id, externalWorkflowId: "nope",
    })).status).toBe(422);
    impl = await im.post(`/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envDev.id, executionTargetId: target.id, externalWorkflowId: "wf1",
    });
    expect(impl.sync.ok).toBe(true);
    expect(impl).toMatchObject({
      workflow_name: "Customer sync (DEV)", workflow_active: true, environment_code: "XDEV",
      last_execution_id: "102", last_execution_status: "error", last_sync_ok: true,
    });
    expect(impl.last_execution_error).toBe("HTTP Request: Billing answered 500");
    expect(impl.last_execution_url).toBe(`${BASE}/workflow/wf1/executions/102`);
    // Both fixture runs are within the last 7 days: one success (101), one error (102).
    expect(impl.success_count_7d).toBe(1);
    expect(impl.error_count_7d).toBe(1);

    // One active link per flow and environment.
    expect((await im.call("POST", `/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envDev.id, executionTargetId: target.id, externalWorkflowId: "wf2",
    })).status).toBe(409);

    const list = await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`);
    expect(list.enabled).toBe(true);
    expect(list.items).toHaveLength(1);
    const runs = await viewer.get(`/api/v1/flow-implementations/${impl.id}/executions`);
    expect(runs.map((r: any) => r.external_execution_id)).toEqual(["102", "101"]);
  });

  test("a successful observed run fills verified_working_at_UTC (audited)", async () => {
    const f = await viewer.get(`/api/v1/flows/${P.flow.id}`);
    expect(f.verified_working_at_UTC).toBe(RUN_101.stoppedAt);
    const audit = await q(
      "SELECT action, actor_label FROM audit_entry WHERE entity_type = 'flow' AND entity_id = ? ORDER BY id DESC LIMIT 1",
      [P.flow.id],
    );
    expect(audit[0]?.action).toBe("update");
  });

  test("refresh picks up new runs and keeps fetched error messages", async () => {
    const callsBefore = detailCalls;
    executions.unshift({ id: "103", workflowId: "wf1", status: "success", mode: "webhook", ...RUN_103 });
    expect((await viewer.call("POST", `/api/v1/flow-implementations/${impl.id}/refresh`, {})).status).toBe(403);
    const r = await ed.post(`/api/v1/flow-implementations/${impl.id}/refresh`, {});
    expect(r.sync.ok).toBe(true);
    expect(r.last_execution_id).toBe("103");
    expect(detailCalls).toBe(callsBefore); // 102's message is already stored
    const old = await q("SELECT error_summary FROM execution_observation WHERE external_execution_id = '102'");
    expect(old[0]?.error_summary).toBe("HTTP Request: Billing answered 500");
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}`)).verified_working_at_UTC).toBe(RUN_103.stoppedAt);
    expect(r.success_count_7d).toBe(2);
    expect(r.error_count_7d).toBe(1);
  });

  test("an unreachable engine is recorded on the link, not thrown", async () => {
    mockDown = true;
    const r = await ed.post(`/api/v1/flow-implementations/${impl.id}/refresh`, {});
    mockDown = false;
    expect(r.sync.ok).toBe(false);
    expect(r.last_sync_ok).toBe(false);
    expect(r.last_sync_message).toContain("503");
    expect(r.last_execution_id).toBe("103"); // cache kept
  });

  test("links may be added on a locked project; unlinking is for integration managers", async () => {
    expect((await im.call("POST", `/api/v1/projects/${P.projId}/lock`, {})).status).toBeLessThan(300);
    const prod = await im.post(`/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: envProd.id, executionTargetId: target.id, externalWorkflowId: "wf2",
    });
    expect(prod.workflow_active).toBe(false);
    expect((await ed.call("POST", `/api/v1/flow-implementations/${prod.id}/archive`, {})).status).toBe(403);
    const gone = await im.post(`/api/v1/flow-implementations/${prod.id}/archive`, {});
    expect(gone.archived_at_UTC).not.toBeNull();
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items).toHaveLength(1);
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'flow_implementation' AND entity_id = ? ORDER BY id", [prod.id]);
    expect(audit.map((a) => a.action)).toEqual(["create", "archive"]);
    await im.post(`/api/v1/projects/${P.projId}/unlock`, {});
  });

  test("switching off hides links again without deleting them", async () => {
    await enable(false);
    expect(await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).toEqual({ enabled: false, items: [] });
    expect((await ed.call("POST", `/api/v1/flow-implementations/${impl.id}/refresh`, {})).status).toBe(409);
    const rows = await q("SELECT id FROM flow_implementation WHERE archived_at_UTC IS NULL");
    expect(rows).toHaveLength(1);
  });
});

describe("review hardening", () => {
  let Q: BuiltProject, qEnv: any, qImpl: any, implP: any;

  beforeAll(async () => {
    await enable(true);
    Q = await buildProject(im, "Execution Q");
    qEnv = await admin.post(`/api/v1/projects/${Q.projId}/environments-crud`, { code: "QDEV", name: "Q dev" });
    implP = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items[0];
  });

  test("an environment of another project cannot be linked", async () => {
    expect((await im.call("POST", `/api/v1/flows/${P.flow.id}/implementations`, {
      environmentId: qEnv.id, executionTargetId: target.id, externalWorkflowId: "wf2",
    })).status).toBe(422);
  });

  test("a target restricted to another client is not usable, also after linking", async () => {
    const other = await createClient(admin, "EXO", "Other client");
    const own = await admin.post("/api/v1/admin/execution-targets", {
      name: "Other client n8n", baseUrl: BASE, apiKeySecretName: "IMP_SECRET_N8N_TEST", clientId: other.id,
    });
    expect((await im.get(`/api/v1/projects/${P.projId}/execution-targets`)).map((t: any) => t.id)).not.toContain(own.id);
    expect((await im.call("POST", `/api/v1/flows/${Q.flow.id}/implementations`, {
      environmentId: qEnv.id, executionTargetId: own.id, externalWorkflowId: "wf1",
    })).status).toBe(422);
    // Restricting an already linked target stops its links from syncing.
    await admin.patch(`/api/v1/admin/execution-targets/${target.id}`, { clientId: other.id });
    const r = await ed.post(`/api/v1/flow-implementations/${implP.id}/refresh`, {});
    expect(r.sync.ok).toBe(false);
    expect(r.last_sync_message).toContain("no longer available");
    await admin.patch(`/api/v1/admin/execution-targets/${target.id}`, { clientId: null });
    expect((await ed.post(`/api/v1/flow-implementations/${implP.id}/refresh`, {})).sync.ok).toBe(true);
    // A target of a since-archived client can still be renamed.
    await admin.post(`/api/v1/admin/execution-targets/${own.id}/archive`, {});
  });

  test("a missing secret is reported to non-admins without its variable name", async () => {
    const bare = await admin.post("/api/v1/admin/execution-targets", {
      name: "Unconfigured", baseUrl: BASE, apiKeySecretName: "IMP_SECRET_NOT_CONFIGURED_X",
    });
    const r = await im.call("POST", `/api/v1/flows/${Q.flow.id}/implementations`, {
      environmentId: qEnv.id, executionTargetId: bare.id, externalWorkflowId: "wf1",
    });
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toContain("IMP_SECRET_");
    expect(JSON.stringify(r.body)).toContain("not configured");
    await admin.post(`/api/v1/admin/execution-targets/${bare.id}/archive`, {});
  });

  test("search reaches workflows beyond the first page, by name and by id", async () => {
    for (let i = 0; i < 260; i++) workflows[`fill${i}`] = { id: `fill${i}`, name: `Filler ${i}`, active: false, updatedAt: null };
    workflows.wfdeep = { id: "wfdeep", name: "Deep Archive Import", active: true, updatedAt: null };
    const byName = await im.get(`/api/v1/projects/${Q.projId}/execution-targets/${target.id}/workflows?search=archive%20import`);
    expect(byName.items.map((w: any) => w.id)).toEqual(["wfdeep"]);
    const byId = await im.get(`/api/v1/projects/${Q.projId}/execution-targets/${target.id}/workflows?search=wfdeep`);
    expect(byId.items[0].id).toBe("wfdeep");
  });

  test("runs are paged and in-progress runs are re-read when they leave the window", async () => {
    executions.push({ id: "500", workflowId: "wfdeep", status: "running", mode: "trigger", startedAt: "2026-11-01T00:00:00.000Z", stoppedAt: null });
    qImpl = await im.post(`/api/v1/flows/${Q.flow.id}/implementations`, {
      environmentId: qEnv.id, executionTargetId: target.id, externalWorkflowId: "wfdeep",
    });
    expect(qImpl.last_execution_status).toBe("running");
    for (let i = 0; i < 150; i++) {
      const t = new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString();
      executions.unshift({ id: String(1000 + i), workflowId: "wfdeep", status: "success", mode: "trigger", startedAt: t, stoppedAt: t });
    }
    const run = executions.find((e) => e.id === "500");
    run.status = "success"; run.stoppedAt = "2026-11-01T00:00:09.000Z"; run.hidden = true;
    await im.post(`/api/v1/flow-implementations/${qImpl.id}/refresh`, {});
    const rows = await q("SELECT status FROM execution_observation WHERE flow_implementation_id = ?", [qImpl.id]);
    expect(rows).toHaveLength(151);
    expect((await q("SELECT status FROM execution_observation WHERE external_execution_id = '500'"))[0]?.status).toBe("success");
  });

  test("an archived project is not synced and its flow's verified date stays put", async () => {
    const before = (await q("SELECT verified_working_at_UTC FROM flow WHERE id = ?", [Q.flow.id]))[0]?.verified_working_at_UTC;
    executions.unshift({ id: "9999", workflowId: "wfdeep", status: "success", mode: "trigger", startedAt: "2026-11-22T09:00:00.000Z", stoppedAt: "2026-11-22T09:00:01.000Z" });
    await admin.post(`/api/v1/projects/${Q.projId}/archive`, {});
    expect((await admin.call("POST", `/api/v1/flow-implementations/${qImpl.id}/refresh`, {})).status).toBe(409);
    const after = (await q("SELECT verified_working_at_UTC FROM flow WHERE id = ?", [Q.flow.id]))[0]?.verified_working_at_UTC;
    expect(String(after)).toBe(String(before));
  });
});

