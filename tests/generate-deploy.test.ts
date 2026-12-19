// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Generate and deploy, Phase 4: an approved flow becomes an n8n workflow
// skeleton on a review branch (local bare repository, file://) with a pull
// request (mock Forgejo pulls API), is merged, and is deployed to a mock n8n
// (both served by this process) from the UI route and from CI.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adminClient, buildProject, clientFor, createClient, createUser, exec, q, setupIntegrationFile, TestClient, USER_PASSWORD,
  type BuiltProject,
} from "./helpers.ts";
import { n8nDriftFacts } from "../src/adapters/driftFacts.ts";
import { compareFlow } from "../src/drift/compare.ts";
import { resolveBaseUrls } from "../src/generate/n8nSkeleton.ts";

const KEY = process.env.IMP_SECRET_N8N_TEST ?? "n8n-test-key";
const GIT_TOKEN = process.env.IMP_SECRET_GIT_TEST ?? "imp-test-git-token";
const N8N_PORT = Number(process.env.IMP_TEST_N8N_DEPLOY_MOCK_PORT ?? 28623);
const PR_PORT = Number(process.env.IMP_TEST_GIT_HOST_MOCK_PORT ?? 28624);
const N8N = `http://127.0.0.1:${N8N_PORT}`;
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

// ── Mock n8n: workflows written by IMP, executions added by the tests ──────
const workflows = new Map<string, any>();
const calls: string[] = [];
let executions: any[] = [];
let nextId = 1;
let n8nDown = false;
let activateFails = false;   // n8n refuses to activate (e.g. a credential to pick)
let failMainCreate = false;  // creating a non-error workflow fails
const n8n = Bun.serve({
  port: N8N_PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (n8nDown) return new Response("down", { status: 503 });
    if (req.headers.get("x-n8n-api-key") !== KEY) return Response.json({ message: "unauthorized" }, { status: 401 });
    const url = new URL(req.url);
    const p = url.pathname;
    calls.push(`${req.method} ${p}`);
    if (p === "/api/v1/workflows" && req.method === "GET") return Response.json({ data: [...workflows.values()], nextCursor: null });
    if (p === "/api/v1/workflows" && req.method === "POST") {
      const body = await req.json() as any;
      if ("active" in body || "id" in body) return Response.json({ message: "request/body must NOT have additional properties" }, { status: 400 });
      if (failMainCreate && !body.nodes.some((n: any) => n.type === "n8n-nodes-base.errorTrigger")) return Response.json({ message: "boom" }, { status: 500 });
      const id = `wf${nextId++}`;
      const wf = { ...body, id, active: false, versionId: `v-${id}-1`, updatedAt: "2026-11-23T08:00:00.000Z" };
      workflows.set(id, wf);
      return Response.json(wf);
    }
    const m = p.match(/^\/api\/v1\/workflows\/([^/]+)(?:\/(activate|deactivate))?$/);
    if (m) {
      const wf = workflows.get(m[1]!);
      if (!wf) return Response.json({ message: "not found" }, { status: 404 });
      if (m[2] === "activate" && activateFails) return Response.json({ message: "Workflow has issues: credentials missing" }, { status: 400 });
      if (m[2]) { wf.active = m[2] === "activate"; return Response.json(wf); }
      if (req.method === "DELETE") { workflows.delete(wf.id); return Response.json(wf); }
      if (req.method === "PUT") {
        const body = await req.json() as any;
        Object.assign(wf, body, { versionId: `v-${wf.id}-${Date.now()}`, updatedAt: "2026-11-23T09:00:00.000Z" });
        return Response.json(wf);
      }
      return Response.json(wf);
    }
    if (p === "/api/v1/executions") {
      const wid = url.searchParams.get("workflowId");
      return Response.json({ data: executions.filter((e) => e.workflowId === wid), nextCursor: null });
    }
    return Response.json({ message: "nf" }, { status: 404 });
  },
});

// ── Mock Forgejo pulls API ────────────────────────────────────────────────
const pulls: any[] = [];
const prAuth: (string | null)[] = [];
const forgejo = Bun.serve({
  port: PR_PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    prAuth.push(req.headers.get("authorization"));
    if (req.headers.get("authorization") !== `token ${GIT_TOKEN}`) return Response.json({ message: "unauthorized" }, { status: 401 });
    if (!/^\/api\/v1\/repos\/.+\/pulls$/.test(url.pathname)) return Response.json({ message: "nf" }, { status: 404 });
    if (req.method === "GET") return Response.json(pulls.filter((x) => x.state === "open"));
    const b = await req.json() as any;
    if (pulls.some((x) => x.head.ref === b.head && x.state === "open")) return Response.json({ message: "pull request already exists" }, { status: 409 });
    const pr = { number: pulls.length + 1, html_url: `http://127.0.0.1:${PR_PORT}/o/r/pulls/${pulls.length + 1}`, head: { ref: b.head }, base: { ref: b.base }, title: b.title, body: b.body, state: "open" };
    pulls.push(pr);
    return Response.json(pr, { status: 201 });
  },
});

let root: string;
let bare: string;
let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let P: BuiltProject;
let stable: string;
let flowStable: string;
let gitTarget: any;
const anon = new TestClient();

async function git(args: string[], cwd?: string): Promise<string> {
  const p = Bun.spawn(["git", ...args], { cwd, env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
  return out.trim();
}
const show = (ref: string, path: string) => git(["--git-dir", bare, "show", `${ref}:${path}`]);
const head = (branch: string) => git(["--git-dir", bare, "rev-parse", `refs/heads/${branch}`]);
/** "Merge" the review branch: fast-forward main (the branch starts at main's head). */
const merge = async (branch: string) => git(["--git-dir", bare, "update-ref", "refs/heads/main", await head(branch)]);

const generate = () => im.call("POST", `/api/v1/flows/${P.flow.id}/generate`, {});
const deploy = (body: any, c: TestClient = im) => c.call("POST", `/api/v1/flows/${P.flow.id}/deploy`, body);
const code = (r: { body: any }) => String(r.body?.error ?? r.body?.message ?? JSON.stringify(r.body));

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "imp-deploy-test-"));
  bare = join(root, "client.git");
  await git(["init", "--bare", "-q", "-b", "main", bare]);
  // main needs a first commit to branch from.
  const work = join(root, "work");
  await git(["clone", "-q", bare, work]);
  await Bun.write(join(work, "README.md"), "client repo\n");
  await git(["-c", "user.name=t", "-c", "user.email=t@x", "add", "README.md"], work);
  await git(["-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "init"], work);
  await git(["push", "-q", "origin", "HEAD:main"], work);

  await setupIntegrationFile();
  admin = await adminClient();
  await createUser("gd-im@test.local", "editor");
  await createUser("gd-ed@test.local", "editor");
  await createUser("gd-view@test.local", "viewer");
  im = await clientFor("gd-im@test.local", USER_PASSWORD);
  P = await buildProject(im, "Deploy P");
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "gd-ed@test.local", role: "editor" });
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "gd-view@test.local", role: "viewer" });
  ed = await clientFor("gd-ed@test.local", USER_PASSWORD);
  viewer = await clientFor("gd-view@test.local", USER_PASSWORD);
  stable = (await q<{ stable_id: string }>("SELECT stable_id FROM project WHERE id = ?", [P.projId]))[0]!.stable_id;
  flowStable = (await q<{ stable_id: string }>("SELECT stable_id FROM flow WHERE id = ?", [P.flow.id]))[0]!.stable_id;
  // The Billing credential lives in n8n; the generator refers to it by name.
  await im.post(`/api/v1/projects/${P.projId}/credential-locations`, { endpointId: P.epB.id, secretType: "api_key", storeLocation: "n8n:Billing key" });
  gitTarget = await admin.post("/api/v1/admin/git-targets", {
    name: "Client repo", hostKind: "forgejo", remoteUrl: `file://${bare}`, apiBaseUrl: `http://127.0.0.1:${PR_PORT}/api/v1`,
    tokenSecretName: "IMP_SECRET_GIT_TEST", releaseOnApprove: false, releaseOnLock: false,
  });
});

afterAll(async () => {
  await admin.patch("/api/v1/settings", { gitTargetEnabled: false, executionAdapterEnabled: false }).catch(() => {});
  n8n.stop(true);
  forgejo.stop(true);
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

describe("switched off", () => {
  test("generate and deploy are 409 unless both adapters are on", async () => {
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/generations`)).enabled).toBe(false);
    expect((await generate()).status).toBe(409);
    expect((await deploy({ environment: "DEV" })).status).toBe(409);
    await admin.patch("/api/v1/settings", { executionAdapterEnabled: true });
    expect((await generate()).status).toBe(409);
    await admin.patch("/api/v1/settings", { gitTargetEnabled: true });
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/generations`)).enabled).toBe(true);
  });

  test("admin fields: API base URL and deploy environment are validated", async () => {
    expect(gitTarget.api_base_url).toBe(`http://127.0.0.1:${PR_PORT}/api/v1`);
    expect((await admin.call("PATCH", `/api/v1/admin/git-targets/${gitTarget.id}`, { apiBaseUrl: "http://evil.example.com/api" })).status).toBe(422);
    expect((await admin.call("PATCH", `/api/v1/admin/git-targets/${gitTarget.id}`, { apiBaseUrl: "https://u:p@x.example.com" })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/execution-targets", { name: "bad", baseUrl: N8N, apiKeySecretName: "IMP_SECRET_N8N_TEST", deployEnvCode: "dev-1" })).status).toBe(422);
  });
});

describe("generate", () => {
  test("a draft project is refused; editors and viewers may not generate", async () => {
    const r = await generate();
    expect(r.status).toBe(409);
    expect(code(r)).toContain("generate_requires_approval");
    expect((await ed.call("POST", `/api/v1/flows/${P.flow.id}/generate`, {})).status).toBe(403);
    expect((await viewer.call("POST", `/api/v1/flows/${P.flow.id}/generate`, {})).status).toBe(403);
  });

  test("an incomplete flow is refused", async () => {
    // A second flow without mappings or connections in the same project.
    const bareFlow = await im.post(`/api/v1/projects/${P.projId}/flows`, { name: "Unfinished", triggerType: "on_demand" });
    await im.patch(`/api/v1/projects/${P.projId}`, { status: "approved" });
    const r = await im.call("POST", `/api/v1/flows/${bareFlow.id}/generate`, {});
    expect(r.status).toBe(409);
    expect(code(r)).toContain("flow_incomplete");
  });

  test("an approved, complete flow: branch pushed, pull request opened (audited)", async () => {
    const r = await generate();
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("pr_open");
    expect(r.body.branch).toBe(`imp/${stable}-${flowStable}-g${r.body.id}`);
    expect(r.body.prUrl).toBe(`http://127.0.0.1:${PR_PORT}/o/r/pulls/1`);
    expect(pulls[0]).toMatchObject({ head: { ref: r.body.branch }, base: { ref: "main" } });
    expect(prAuth.at(-1)).toBe(`token ${GIT_TOKEN}`);
    const list = await viewer.get(`/api/v1/flows/${P.flow.id}/generations`);
    expect(list.items[0]).toMatchObject({ id: r.body.id, status: "pr_open", pr_number: 1 });
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'workflow_generation' AND entity_id = ?", [r.body.id]);
    expect(audit.map((a: any) => a.action)).toEqual(["create"]);
    // The skeleton is inactive and has the generated files.
    const wf = JSON.parse(await show(r.body.branch, `projects/${stable}/src/${flowStable}.json`));
    expect(wf.active).toBeUndefined();
    expect(wf.nodes.map((n: any) => n.type)).toContain("n8n-nodes-base.code");
    expect(JSON.parse(await show(r.body.branch, `projects/${stable}/src/${flowStable}.error.json`)).nodes[0].type).toBe("n8n-nodes-base.errorTrigger");
    expect(await show(r.body.branch, `projects/${stable}/src/${flowStable}.md`)).toContain("deploy");
  });

  test("the skeleton matches its design: drift in_sync, Code node = mapping preview", async () => {
    const g = (await viewer.get(`/api/v1/flows/${P.flow.id}/generations`)).items[0];
    const wf = JSON.parse(await show(g.branch, `projects/${stable}/src/${flowStable}.json`));
    const rel = (await q<{ path_prefix: string; content: string }>(
      `SELECT r.path_prefix, f.content FROM design_release r JOIN design_release_file f ON f.design_release_id = r.id
        WHERE r.id = ? AND f.path = r.path_prefix || '/design/design.json'`, [g.design_release_id],
    ))[0]!;
    const design = JSON.parse(rel.content);
    expect(resolveBaseUrls(wf, design, "DEV")).toEqual([]);
    const report = compareFlow(design, flowStable, "DEV", n8nDriftFacts({ id: "x", name: wf.name, active: true, nodes: wf.nodes, connections: wf.connections }));
    expect(report.findings.filter((f: any) => f.severity !== "info")).toEqual([]);
    expect(report.status).toBe("in_sync");

    const codeNode = wf.nodes.find((n: any) => n.type === "n8n-nodes-base.code");
    const record = { id: 7, email: "  ada@x.test ", fullName: " Ada ", status: "A" };
    const run = new Function("$input", codeNode.parameters.jsCode);
    const out = run({ all: () => [{ json: record }] });
    const preview = await viewer.post(`/api/v1/mappings/${P.map.id}/preview`, { record });
    expect(preview.ok).toBe(true);
    expect(out).toEqual([{ json: preview.out }]);
    // Partial failure "continue" (the default) drops failed records; "halt"
    // throws, so the run fails and reaches the error workflow.
    expect(run({ all: () => [{ json: { email: "x" } }, { json: record }] })).toEqual([{ json: preview.out }]);
    const halt = new Function("$input", codeNode.parameters.jsCode.replace('const IMP_PARTIAL_FAILURE = "continue";', 'const IMP_PARTIAL_FAILURE = "halt";'));
    expect(() => halt({ all: () => [{ json: { email: "x" } }] })).toThrow(/record\(s\) failed/);
  });

  test("generating again opens a new branch; retry of an open PR is refused", async () => {
    const r = await generate();
    expect(r.body.status).toBe("pr_open");
    expect(pulls.length).toBe(2);
    expect((await im.call("POST", `/api/v1/workflow-generations/${r.body.id}/retry`, {})).status).toBe(409);
  });
});

describe("deploy", () => {
  let reviewSha: string;
  let mergedSha: string;
  let devTarget: any;

  test("a commit that is not merged is refused (422, recorded)", async () => {
    const g = (await viewer.get(`/api/v1/flows/${P.flow.id}/generations`)).items.at(-1);
    reviewSha = await head(g.branch);
    devTarget = await admin.post("/api/v1/admin/execution-targets", { name: "Deploy DEV n8n", baseUrl: N8N, apiKeySecretName: "IMP_SECRET_N8N_TEST", deployEnvCode: "dev" });
    expect(devTarget.deploy_env_code).toBe("DEV");
    const r = await deploy({ environment: "DEV", commitSha: reviewSha });
    expect(r.status).toBe(422);
    expect(code(r)).toContain("source_unavailable");
    const rows = await q("SELECT status, commit_sha FROM workflow_deployment WHERE flow_id = ?", [P.flow.id]);
    expect(rows).toEqual([{ status: "refused", commit_sha: reviewSha }]);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });

  test("a second DEV target is a 409 (one per client and environment)", async () => {
    expect((await admin.call("POST", "/api/v1/admin/execution-targets", { name: "Other DEV", baseUrl: N8N, apiKeySecretName: "IMP_SECRET_N8N_TEST", deployEnvCode: "DEV" })).status).toBe(409);
  });

  test("after the merge: DEV deploy creates both workflows and links the flow", async () => {
    const g = (await viewer.get(`/api/v1/flows/${P.flow.id}/generations`)).items.at(-1);
    await merge(g.branch);
    mergedSha = await head("main");
    expect(mergedSha).toBe(reviewSha);
    const r = await deploy({ environment: "DEV", activate: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "ok", environment: "DEV", commitSha: mergedSha, created: true, activated: true });
    const main = workflows.get(r.body.workflowId)!;
    const err = workflows.get(r.body.errorWorkflowId)!;
    expect(main.active).toBe(true);
    expect(main.settings.errorWorkflow).toBe(err.id);
    expect(JSON.stringify(main.nodes)).toContain("https://billing.example.test/customers");
    expect(JSON.stringify(main.nodes)).not.toContain("__IMP_BASE_URL__");
    expect(calls).toContain(`POST /api/v1/workflows/${r.body.workflowId}/activate`);
    const impl = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items.find((i: any) => i.id === r.body.flowImplementationId);
    expect(impl).toMatchObject({ external_workflow_id: r.body.workflowId, execution_target_id: devTarget.id });
    // The deploy ran a drift check: in sync with the release.
    const drift = (await q("SELECT status, checked_via FROM flow_drift WHERE flow_implementation_id = ?", [impl.id]))[0];
    expect(drift).toMatchObject({ status: "in_sync", checked_via: "deploy" });
    const audit = await q("SELECT entity_type FROM audit_entry WHERE entity_type IN ('workflow_deployment','flow_implementation') AND project_id = ? ORDER BY id", [P.projId]);
    expect(audit.map((a: any) => a.entity_type)).toEqual(["workflow_deployment", "flow_implementation", "workflow_deployment"]);
  });

  test("an observed successful run marks the flow as verified working (exit criterion)", async () => {
    const last = (await viewer.get(`/api/v1/flows/${P.flow.id}/deployments`)).items[0];
    executions = [{ id: "e1", workflowId: last.workflow_id, status: "success", mode: "manual", startedAt: "2026-11-23T10:00:00.000Z", stoppedAt: "2026-11-23T10:00:02.000Z" }];
    await im.post(`/api/v1/flow-implementations/${last.flow_implementation_id}/refresh`, {});
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}`)).verified_working_at_UTC).toBe("2026-11-23T10:00:02.000Z");
  });

  test("a redeploy updates the same workflows (PUT)", async () => {
    calls.length = 0;
    const r = await deploy({ environment: "DEV" });
    expect(r.body).toMatchObject({ status: "ok", created: false });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    expect(calls.filter((c) => c.startsWith("PUT")).length).toBe(2);
    expect(workflows.size).toBe(2);
  });

  test("a design release keeps the generated sources the deploy reads (only IMP's own release paths are replaced)", async () => {
    const src = `projects/${stable}/src/${flowStable}.json`;
    expect(await show("main", src)).toContain("nodes");
    const rel = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(rel.push).toMatchObject({ ok: true, status: "pushed" });
    expect(await show("main", `projects/${stable}/release.json`)).toContain(`"project": "${stable}"`);
    expect(await show("main", src)).toContain("nodes");
    const r = await deploy({ environment: "DEV" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "ok", created: false });
  });

  test("a link to a workflow IMP did not deploy is never overwritten (409, nothing changed in n8n)", async () => {
    const linked = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items[0];
    await im.post(`/api/v1/flow-implementations/${linked.id}/archive`, {});
    // A hand-made workflow in n8n, linked on the Implementation tab.
    const hand = { id: "hand1", name: "Hand made", nodes: [], connections: {}, settings: {}, active: false, versionId: "v-hand1-1", updatedAt: "2026-11-23T08:00:00.000Z" };
    workflows.set(hand.id, hand);
    const own = await im.post(`/api/v1/flows/${P.flow.id}/implementations`, { environmentId: linked.environment_id, executionTargetId: devTarget.id, externalWorkflowId: hand.id });
    calls.length = 0;
    const r = await deploy({ environment: "DEV" });
    expect(r.status).toBe(409);
    expect(code(r)).toContain("linked_workflow_not_deployed");
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    expect(workflows.get(hand.id)).toEqual(hand);
    // Back to the IMP-deployed workflow for the tests below.
    await im.post(`/api/v1/flow-implementations/${own.id}/archive`, {});
    workflows.delete(hand.id);
    const back = await im.post(`/api/v1/flows/${P.flow.id}/implementations`, { environmentId: linked.environment_id, executionTargetId: devTarget.id, externalWorkflowId: linked.external_workflow_id });
    expect(back.external_workflow_id).toBe(linked.external_workflow_id);
    expect((await deploy({ environment: "DEV" })).body).toMatchObject({ status: "ok", created: false });
  });

  test("a link a deploy made stays deployable after that deploy stopped before recording success", async () => {
    const linked = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items[0];
    await im.post(`/api/v1/flow-implementations/${linked.id}/archive`, {});
    const first = await deploy({ environment: "DEV" });
    expect(first.body).toMatchObject({ status: "ok" });
    const impl = (await q("SELECT id, linked_via, external_workflow_id FROM flow_implementation WHERE id = ?", [first.body.flowImplementationId]))[0]!;
    expect(impl.linked_via).toBe("deploy");
    // As if the process died after linking: no successful deployment recorded.
    await exec("UPDATE workflow_deployment SET status = 'failed' WHERE workflow_id = ?", [impl.external_workflow_id]);
    const again = await deploy({ environment: "DEV" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: "ok", created: false, workflowId: impl.external_workflow_id });
    // Links made on the Implementation tab stay 'manual'.
    const hand = await q("SELECT linked_via FROM flow_implementation WHERE external_workflow_id = 'hand1'");
    expect(hand.map((r) => r.linked_via)).toEqual(["manual"]);
  });

  test("TEST of a draft project is refused; approved, it needs a TEST target", async () => {
    await q("UPDATE project SET status = 'draft' WHERE id = ?", [P.projId]);
    const r = await deploy({ environment: "TEST" });
    expect(r.status).toBe(409);
    expect(code(r)).toContain("deploy_requires_approval");
    await im.patch(`/api/v1/projects/${P.projId}`, { status: "approved" });
    const r2 = await deploy({ environment: "TEST" });
    expect(r2.status).toBe(409);
    expect(code(r2)).toContain("no_deploy_target");
    expect((await deploy({ environment: "NOPE" })).status).toBe(422);
  });

  test("secret-looking values in the merged file are refused", async () => {
    const work = join(root, "work");
    await git(["pull", "-q", "origin", "main"], work);
    const path = `projects/${stable}/src/${flowStable}.json`;
    const wf = JSON.parse(await Bun.file(join(work, path)).text());
    wf.nodes.find((n: any) => n.type === "n8n-nodes-base.httpRequest").parameters.headerParameters = { parameters: [{ name: "Authorization", value: "Bearer abc123def456" }] };
    await Bun.write(join(work, path), JSON.stringify(wf));
    await git(["-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qam", "leak"], work);
    await git(["push", "-q", "origin", "HEAD:main"], work);
    const r = await deploy({ environment: "DEV" });
    expect(r.status).toBe(422);
    expect(code(r)).toContain("source_rejected");
    expect(JSON.stringify(r.body)).not.toContain("abc123def456");
    await git(["-c", "user.name=t", "-c", "user.email=t@x", "revert", "--no-edit", "HEAD"], work);
    await git(["push", "-q", "origin", "HEAD:main"], work);
  });

  test("the engine being down is a 502 and a failed row", async () => {
    n8nDown = true;
    const r = await deploy({ environment: "DEV" });
    n8nDown = false;
    expect(r.status).toBe(502);
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/deployments`)).items[0].status).toBe("failed");
    expect((await viewer.get(`/api/v1/projects/${P.projId}/deployments`)).items.length).toBeGreaterThan(3);
  });

  test("a failed first deploy is recorded and reused; a refused activation still deploys and links", async () => {
    const linked = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items[0];
    await im.post(`/api/v1/flow-implementations/${linked.id}/archive`, {});
    // The main workflow cannot be created: failed row, error workflow id kept, nothing linked.
    failMainCreate = true;
    calls.length = 0;
    const r1 = await deploy({ environment: "DEV", activate: true });
    failMainCreate = false;
    expect(r1.status).toBe(502);
    const row = (await viewer.get(`/api/v1/flows/${P.flow.id}/deployments`)).items[0];
    expect(row).toMatchObject({ status: "failed", workflow_id: null });
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items).toEqual([]);
    const before = workflows.size;
    // Retry: the error workflow is updated (not created again); n8n refuses to activate.
    activateFails = true;
    calls.length = 0;
    const r2 = await deploy({ environment: "DEV", activate: true });
    activateFails = false;
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ status: "ok", created: true, activated: false });
    expect(r2.body.activationError).toContain("400");
    expect(calls.filter((c) => c === "POST /api/v1/workflows").length).toBe(1);
    expect(workflows.size).toBe(before + 1);
    const impl = (await viewer.get(`/api/v1/flows/${P.flow.id}/implementations`)).items[0];
    expect(impl.external_workflow_id).toBe(r2.body.workflowId);
    expect((await viewer.get(`/api/v1/flows/${P.flow.id}/deployments`)).items[0].message).toContain("activation failed");
    // The linked workflow deleted in n8n: a clear 409, not an engine error.
    const saved = workflows.get(r2.body.workflowId);
    workflows.delete(r2.body.workflowId);
    const r3 = await deploy({ environment: "DEV" });
    workflows.set(r2.body.workflowId, saved);
    expect(r3.status).toBe(409);
    expect(code(r3)).toContain("linked_workflow_missing");
  });

  test("editors and viewers may not deploy", async () => {
    expect((await deploy({ environment: "DEV" }, ed)).status).toBe(403);
    expect((await deploy({ environment: "DEV" }, viewer)).status).toBe(403);
  });
});

describe("CI", () => {
  let token: string;
  const ci = (path: string, body: any, tok: string | null = token) =>
    anon.call("POST", path, body, tok ? { authorization: `Bearer ${tok}` } : {});
  const route = () => `/api/v1/ci/projects/${stable}/flows/${flowStable}/deploy`;

  test("scope deploy:write is required", async () => {
    const ro = await admin.post("/api/v1/admin/api-tokens", { name: "Drift only", scopes: ["drift:read"] });
    expect((await ci(route(), { environment: "DEV" }, ro.token)).status).toBe(403);
    expect((await ci(route(), { environment: "DEV" }, null)).status).toBe(401);
    token = (await admin.post("/api/v1/admin/api-tokens", { name: "Deployer", scopes: ["deploy:write"] })).token;
  });

  test("CI deploys a merged commit, recorded as ci with the token name; then throttled", async () => {
    const sha = await head("main");
    const r = await ci(route(), { environment: "DEV", commitSha: sha, activate: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "ok", commitSha: sha });
    const d = (await viewer.get(`/api/v1/flows/${P.flow.id}/deployments`)).items[0];
    expect(d).toMatchObject({ deployed_via: "ci", deployed_by_name: "ci:Deployer", status: "ok" });
    const again = await ci(route(), { environment: "DEV", commitSha: sha });
    expect(again.status).toBe(429);
  });

  test("unknown flows and other clients' tokens are 404", async () => {
    expect((await ci(`/api/v1/ci/projects/${stable}/flows/NOPE-99/deploy`, { environment: "DEV" })).status).toBe(404);
    const other = await createClient(admin, "DEPLOYX");
    const t = await admin.post("/api/v1/admin/api-tokens", { name: "Other deployer", scopes: ["deploy:write"], clientId: other.id });
    expect((await ci(route(), { environment: "DEV" }, t.token)).status).toBe(404);
    expect((await ci(route(), { environment: "DEV", commitSha: "not-a-sha" })).status).toBe(422);
  });

  test("with the Git target off, CI deploy is 409", async () => {
    await admin.patch("/api/v1/settings", { gitTargetEnabled: false });
    expect((await ci(route(), { environment: "TEST" })).status).toBe(409);
    await admin.patch("/api/v1/settings", { gitTargetEnabled: true });
  });
});
