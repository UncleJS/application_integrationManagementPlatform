// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Optional Git target, Phase 2 (version and snapshot). Releases are pushed to
// local bare repositories (file://, allowed by IMP_GIT_ALLOW_FILE_REMOTES=1 in
// scripts/test.sh). The test process and the test API run in the same
// container, so both see the same /tmp. Linked workflows are exported from a
// mock n8n served by this process (API key IMP_SECRET_N8N_TEST).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adminClient, buildProject, clientFor, createClient, createUser, q, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";
import { REDACTED, redactParameters, sanitizeN8nWorkflow } from "../src/adapters/workflowExport.ts";
import { mdCell, renderMarkdown } from "../src/api/export/markdown.ts";
import { assertBranch, commitUrl, normalizeRemoteUrl, tagUrl } from "../src/adapters/git.ts";

const KEY = process.env.IMP_SECRET_N8N_TEST ?? "n8n-test-key";
const MOCK_PORT = Number(process.env.IMP_TEST_N8N_GIT_MOCK_PORT ?? 28621);
const BASE = `http://127.0.0.1:${MOCK_PORT}`;

const mock = Bun.serve({
  port: MOCK_PORT,
  hostname: "127.0.0.1",
  fetch(req) {
    if (req.headers.get("x-n8n-api-key") !== KEY) return Response.json({ message: "unauthorized" }, { status: 401 });
    const m = new URL(req.url).pathname.match(/^\/api\/v1\/workflows\/([^/]+)$/);
    if (m?.[1] === "wfx") {
      return Response.json({
        id: "wfx", name: "Customer sync", active: true, updatedAt: "2026-11-21T09:00:00.000Z", versionId: "v-42",
        staticData: { lastId: 7 }, pinData: { a: 1 },
        nodes: [{
          name: "HTTP", type: "n8n-nodes-base.httpRequest",
          parameters: { url: "https://billing.example/customers", headerParameters: { parameters: [{ name: "Authorization", value: "Bearer s3cr3t" }] } },
          credentials: { httpHeaderAuth: { id: "1", name: "Billing" } },
        }],
        connections: {}, settings: { timezone: "UTC" }, tags: [{ name: "imp" }],
      });
    }
    return Response.json({ message: "nf" }, { status: 404 });
  },
});

async function sh(args: string[], cwd?: string): Promise<string> {
  const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${args.join(" ")}: ${err}`);
  return out;
}

async function bareRepo(name: string): Promise<{ dir: string; url: string }> {
  const dir = join(root, `${name}.git`);
  await sh(["git", "init", "--bare", "-q", "-b", "main", dir]);
  return { dir, url: `file://${dir}` };
}

const gitIn = (dir: string, ...args: string[]) => sh(["git", "--git-dir", dir, ...args]);

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(150);
  }
}

let root: string;
let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let P: BuiltProject;
let stable: string;
let repoA: { dir: string; url: string };
let repoDefault: { dir: string; url: string };
let target: any;

const enable = (on: boolean) => admin.patch("/api/v1/settings", { gitTargetEnabled: on });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "imp-git-test-"));
  await setupIntegrationFile();
  admin = await adminClient();
  await createUser("git-im@test.local", "editor");
  await createUser("git-ed@test.local", "editor");
  await createUser("git-view@test.local", "viewer");
  im = await clientFor("git-im@test.local", USER_PASSWORD);
  P = await buildProject(im, "Git P");
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "git-ed@test.local", role: "editor" });
  await im.post(`/api/v1/projects/${P.projId}/members`, { email: "git-view@test.local", role: "viewer" });
  ed = await clientFor("git-ed@test.local", USER_PASSWORD);
  viewer = await clientFor("git-view@test.local", USER_PASSWORD);
  stable = (await q<{ stable_id: string }>("SELECT stable_id FROM project WHERE id = ?", [P.projId]))[0]!.stable_id;
  repoA = await bareRepo("client-a");
  repoDefault = await bareRepo("default");
});

afterAll(async () => {
  await admin.patch("/api/v1/settings", { gitTargetEnabled: false, executionAdapterEnabled: false }).catch(() => {});
  mock.stop(true);
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

describe("pure helpers", () => {
  test("redactParameters hides sensitive values, keeps the rest", () => {
    const r: any = redactParameters({
      url: "https://x", apiKey: "k", nested: { password: "p", list: [{ name: "X-Api-Key", value: "v" }, { name: "Accept", value: "json" }] },
      token: "", count: 3,
    });
    expect(r.url).toBe("https://x");
    expect(r.apiKey).toBe(REDACTED);
    expect(r.nested.password).toBe(REDACTED);
    expect(r.nested.list[0].value).toBe(REDACTED);
    expect(r.nested.list[1].value).toBe("json");
    expect(r.token).toBe("");
    expect(r.count).toBe(3);
  });

  test("sanitizeN8nWorkflow drops runtime fields and sorts keys", () => {
    const s: any = sanitizeN8nWorkflow({
      id: 5, name: "W", active: true, staticData: { x: 1 }, pinData: {}, updatedAt: "t",
      nodes: [{ name: "N", parameters: { b: 1, a: 2 } }], connections: {}, tags: [{ name: "z" }, { name: "a" }],
    });
    expect(Object.keys(s)).toEqual(["connections", "id", "name", "nodes", "settings", "tags"]);
    expect(s.id).toBe("5");
    expect(s.tags).toEqual(["a", "z"]);
    expect(Object.keys(s.nodes[0].parameters)).toEqual(["a", "b"]);
  });

  test("webhook ids, webhook paths and secrets in URLs are redacted", () => {
    const s: any = sanitizeN8nWorkflow({
      id: 1, name: "W", connections: {},
      nodes: [
        { name: "Hook", type: "n8n-nodes-base.webhook", webhookId: "0b1c", parameters: { path: "0b1c", httpMethod: "POST" } },
        { name: "Call", type: "n8n-nodes-base.httpRequest", parameters: { url: "https://api.x/v1?api_key=abc&page=2" } },
      ],
    });
    expect(s.nodes[0].webhookId).toBeUndefined();
    expect(s.nodes[0].parameters.path).toBe(REDACTED);
    expect(s.nodes[0].parameters.httpMethod).toBe("POST");
    expect(s.nodes[1].parameters.url).toBe(`https://api.x/v1?api_key=${REDACTED}&page=2`);
  });

  test("Markdown rendering escapes cells and ends with the license line", () => {
    expect(mdCell(null)).toBe("—");
    expect(mdCell("a|b\nc")).toBe("a\\|b<br>c");
    const md = renderMarkdown({
      title: "T", subtitle: ["# not a heading"],
      blocks: [{ kind: "heading", level: 1, text: "Systems" }, { kind: "table", columns: ["A", "B"], rows: [["x", null]] }],
    } as any);
    expect(md).toContain("# T\n\n\\# not a heading");
    expect(md).toContain("## Systems");
    expect(md).toContain("| x | — |");
    expect(md.trimEnd().endsWith("[AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)")).toBe(true);
  });

  test("remote URL, branch and web links", () => {
    expect(normalizeRemoteUrl(" https://git.example.com/acme/designs.git/ ")).toBe("https://git.example.com/acme/designs.git");
    expect(normalizeRemoteUrl("http://127.0.0.1:28605/imp-admin/r.git")).toBe("http://127.0.0.1:28605/imp-admin/r.git");
    for (const bad of ["http://git.example.com/r.git", "ssh://git@x/r.git", "https://u:p@x/r.git", "https://x", "https://x/r?a=1", "git@x:r.git"]) {
      expect(() => normalizeRemoteUrl(bad)).toThrow();
    }
    expect(() => assertBranch("main")).not.toThrow();
    for (const bad of ["-x", "a..b", "a b", "refs/../x", "x.lock"]) expect(() => assertBranch(bad)).toThrow();
    expect(commitUrl("forgejo", "https://git.example.com/acme/designs.git", "abc1234")).toBe("https://git.example.com/acme/designs/commit/abc1234");
    expect(tagUrl("github", "https://github.com/acme/designs.git", "PROJ-01-v1")).toBe("https://github.com/acme/designs/tree/PROJ-01-v1");
    expect(tagUrl("generic", "https://x/y.git", "t")).toBeNull();
  });
});

describe("Git switched off (default)", () => {
  test("releases list says disabled; creating one is 409", async () => {
    expect((await viewer.get("/api/v1/settings")).gitTargetEnabled).toBe(false);
    expect(await viewer.get(`/api/v1/projects/${P.projId}/releases`)).toEqual({ enabled: false, target: null, items: [] });
    const r = await im.call("POST", `/api/v1/projects/${P.projId}/releases`, {});
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("git_target_disabled");
  });

  test("design export still works as a file download", async () => {
    const r = await admin.call("GET", `/api/v1/projects/${P.projId}/export.yaml`);
    expect(r.status).toBe(200);
  });
});

describe("Git targets (platform admin)", () => {
  test("only admins manage targets; bad input is rejected", async () => {
    expect((await im.call("GET", "/api/v1/admin/git-targets")).status).toBe(403);
    expect((await im.call("POST", "/api/v1/admin/git-targets", { name: "x", remoteUrl: repoA.url })).status).toBe(403);
    expect((await admin.call("POST", "/api/v1/admin/git-targets", { name: "Bad", remoteUrl: "https://u:p@x/r.git" })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/git-targets", { name: "Bad", remoteUrl: repoA.url, tokenSecretName: "GIT_TOKEN" })).status).toBe(422);
    expect((await admin.call("POST", "/api/v1/admin/git-targets", { name: "Bad", remoteUrl: repoA.url, branch: "-x" })).status).toBe(422);
  });

  test("create a default target; a second default is a conflict", async () => {
    target = await admin.post("/api/v1/admin/git-targets", {
      name: "Default designs", hostKind: "generic", remoteUrl: repoDefault.url, tokenSecretName: "IMP_SECRET_GIT_TEST",
      releaseOnLock: false,
    });
    expect(target.client_id).toBeNull();
    expect(target.secret_configured).toBe(true);
    expect(target.branch).toBe("main");
    expect((await admin.call("POST", "/api/v1/admin/git-targets", { name: "Other default", remoteUrl: repoA.url })).status).toBe(409);
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'git_target' AND entity_id = ?", [target.id]);
    expect(audit.map((a) => a.action)).toEqual(["create"]);
  });

  test("connection test reports an empty repository and a missing remote", async () => {
    const ok = await admin.post(`/api/v1/admin/git-targets/${target.id}/test`, {});
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain("does not exist yet");
    const bad = await admin.post("/api/v1/admin/git-targets", {
      name: "Missing", remoteUrl: `file://${root}/nope.git`, clientId: (await createClient(admin, "GITNOPE")).id,
    });
    const r = await admin.post(`/api/v1/admin/git-targets/${bad.id}/test`, {});
    expect(r.ok).toBe(false);
    expect(r.target.last_test_ok).toBe(false);
    await admin.post(`/api/v1/admin/git-targets/${bad.id}/archive`, {});
  });
});

describe("releases", () => {
  test("switch on; viewers see the target, only the integration manager releases", async () => {
    await enable(true);
    const list = await viewer.get(`/api/v1/projects/${P.projId}/releases`);
    expect(list.enabled).toBe(true);
    expect(list.target.id).toBe(target.id);
    expect(list.target.is_default).toBe(true);
    expect((await ed.call("POST", `/api/v1/projects/${P.projId}/releases`, {})).status).toBe(403);
    expect((await viewer.call("POST", `/api/v1/projects/${P.projId}/releases`, {})).status).toBe(403);
  });

  test("a manual release is committed, tagged and audited", async () => {
    const r = await im.post(`/api/v1/projects/${P.projId}/releases`, { note: "first cut" });
    expect(r.version).toBe(1);
    expect(r.tag).toBe(`${stable}-v1`);
    expect(r.trigger).toBe("manual");
    expect(r.push.ok).toBe(true);
    expect(r.push_status).toBe("pushed");
    expect(r.commit_sha).toMatch(/^[0-9a-f]{40}$/);

    const files = (await gitIn(repoDefault.dir, "ls-tree", "-r", "--name-only", r.tag)).trim().split("\n");
    expect(files).toEqual([
      `projects/${stable}/design/design.json`,
      `projects/${stable}/design/design.yaml`,
      `projects/${stable}/docs/design.md`,
      `projects/${stable}/release.json`,
    ]);
    expect((await gitIn(repoDefault.dir, "rev-list", "-n", "1", r.tag)).trim()).toBe(r.commit_sha);
    const manifest = JSON.parse(await gitIn(repoDefault.dir, "show", `${r.tag}:projects/${stable}/release.json`));
    expect(manifest).toMatchObject({ project: stable, version: 1, tag: r.tag, trigger: "manual", note: "first cut" });
    const yaml = await gitIn(repoDefault.dir, "show", `${r.tag}:projects/${stable}/design/design.yaml`);
    expect(yaml).toContain("Customer sync");
    const md = await gitIn(repoDefault.dir, "show", `${r.tag}:projects/${stable}/docs/design.md`);
    expect(md).toContain("AGPL-3.0-or-later");
    const msg = await gitIn(repoDefault.dir, "log", "-1", "--format=%an <%ae>%n%B", r.tag);
    expect(msg).toContain("IMP <imp@localhost>");
    expect(msg).toContain(`${stable} v1: design release (manual)`);
    expect(msg).toContain("Note: first cut");

    const audit = await q("SELECT action, project_id FROM audit_entry WHERE entity_type = 'design_release' AND entity_id = ?", [r.id]);
    expect(audit).toEqual([{ action: "create", project_id: P.projId }]);
  });

  test("approval releases automatically (in the background); lock does not when the target says so", async () => {
    const p = await im.patch(`/api/v1/projects/${P.projId}`, { status: "approved" });
    expect(p.status).toBe("approved");
    const rel = await waitFor(async () => {
      const l = await viewer.get(`/api/v1/projects/${P.projId}/releases`);
      return l.items.find((x: any) => x.version === 2 && x.push_status === "pushed");
    });
    expect(rel.trigger).toBe("approve");
    expect((await gitIn(repoDefault.dir, "tag", "-l")).trim().split("\n")).toEqual([`${stable}-v1`, `${stable}-v2`]);
    // Two commits on main, newest is v2.
    expect((await gitIn(repoDefault.dir, "rev-list", "--count", "main")).trim()).toBe("2");

    // The decision is the target's: releaseOnLock is off.
    expect((await admin.get<any[]>("/api/v1/admin/git-targets")).find((t: any) => t.id === target.id)?.release_on_lock).toBe(false);
    await im.post(`/api/v1/projects/${P.projId}/lock`, { reason: "freeze" });
    // The lock route starts the auto release after it answers and exposes no
    // idle signal, so a "nothing happened" check needs a bounded window. Poll
    // it and fail as soon as a release shows up (no fixed sleep). A release
    // that came later still would shift the version the next test expects (3).
    const until = Date.now() + 1000;
    for (;;) {
      const after = await viewer.get(`/api/v1/projects/${P.projId}/releases`);
      expect(after.items.length).toBe(2);
      if (Date.now() > until) break;
      await Bun.sleep(100);
    }
    await im.post(`/api/v1/projects/${P.projId}/unlock`, {});
    await im.patch(`/api/v1/projects/${P.projId}`, { status: "draft" });
  });

  test("a failed push stays failed and is retried; an existing tag is never overwritten", async () => {
    // Someone else's tag with the next release's name.
    const work = join(root, "work");
    await sh(["git", "clone", "-q", repoDefault.url, work]);
    await sh(["git", "-c", "user.name=x", "-c", "user.email=x@x", "tag", "-a", `${stable}-v3`, "-m", "not IMP"], work);
    await sh(["git", "push", "-q", "origin", `${stable}-v3`], work);

    const r = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(r.version).toBe(3);
    expect(r.push.ok).toBe(false);
    expect(r.push_status).toBe("failed");
    expect(r.push_message).toContain("never overwritten");

    // Remove the foreign tag; the retry pushes the stored files.
    await sh(["git", "push", "-q", "origin", `:refs/tags/${stable}-v3`], work);
    expect((await ed.call("POST", `/api/v1/design-releases/${r.id}/retry`, {})).status).toBe(403);
    const retried = await im.post(`/api/v1/design-releases/${r.id}/retry`, {});
    expect(retried.push.ok).toBe(true);
    expect(retried.push_status).toBe("pushed");
    expect(retried.push_attempts).toBe(2);
    expect((await im.call("POST", `/api/v1/design-releases/${r.id}/retry`, {})).status).toBe(409);
  });

  test("a retry after a lost answer recognises its own tag", async () => {
    const r = (await q("SELECT id FROM design_release WHERE project_id = ? AND version = 3", [P.projId]))[0]!;
    await q("UPDATE design_release SET push_status = 'failed' WHERE id = ?", [r.id]);
    const again = await im.post(`/api/v1/design-releases/${r.id}/retry`, {});
    expect(again.push.ok).toBe(true);
    expect(again.push.message).toContain("already on the remote");
    expect((await gitIn(repoDefault.dir, "rev-list", "--count", "main")).trim()).toBe("3");
  });

  test("a client's own target wins over the default", async () => {
    const c = await createClient(admin, "GITA", "Git client A");
    await admin.patch(`/api/v1/projects/${P.projId}`, { clientId: c.id });
    const t = await admin.post("/api/v1/admin/git-targets", {
      name: "Client A designs", remoteUrl: repoA.url, branch: "designs", clientId: c.id, authorName: "IMP bot", authorEmail: "bot@example.com",
    });
    expect((await admin.call("POST", "/api/v1/admin/git-targets", { name: "Client A again", remoteUrl: repoA.url, clientId: c.id })).status).toBe(409);
    const r = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(r.version).toBe(4);
    expect(r.git_target_id).toBe(t.id);
    expect(r.push_status).toBe("pushed");
    expect((await gitIn(repoA.dir, "tag", "-l")).trim()).toBe(`${stable}-v4`);
    expect((await gitIn(repoA.dir, "log", "-1", "--format=%an <%ae>", "designs")).trim()).toBe("IMP bot <bot@example.com>");
  });

  test("with the execution adapter on, linked workflows are exported (redacted)", async () => {
    await admin.patch("/api/v1/settings", { executionAdapterEnabled: true });
    const et = await admin.post("/api/v1/admin/execution-targets", { name: "Git mock n8n", baseUrl: BASE, apiKeySecretName: "IMP_SECRET_N8N_TEST" });
    const env = await admin.post(`/api/v1/projects/${P.projId}/environments-crud`, { code: "GDEV", name: "Git dev" });
    await im.post(`/api/v1/flows/${P.flow.id}/implementations`, { environmentId: env.id, executionTargetId: et.id, externalWorkflowId: "wfx" });
    const r = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(r.push_status).toBe("pushed");
    const flowStable = (await q<{ stable_id: string }>("SELECT stable_id FROM flow WHERE id = ?", [P.flow.id]))[0]!.stable_id;
    const wfPath = `projects/${stable}/workflows/${flowStable}.GDEV.json`;
    const wf = JSON.parse(await gitIn(repoA.dir, "show", `${r.tag}:${wfPath}`));
    expect(wf.name).toBe("Customer sync");
    expect(wf.staticData).toBeUndefined();
    expect(wf.pinData).toBeUndefined();
    expect(JSON.stringify(wf)).not.toContain("s3cr3t");
    expect(wf.nodes[0].parameters.headerParameters.parameters[0].value).toBe(REDACTED);
    expect(wf.nodes[0].credentials.httpHeaderAuth).toEqual({ id: "1", name: "Billing" });
    const manifest = JSON.parse(await gitIn(repoA.dir, "show", `${r.tag}:projects/${stable}/release.json`));
    expect(manifest.workflows[0]).toMatchObject({ flow: flowStable, environment: "GDEV", ok: true, versionId: "v-42", file: wfPath });
    await admin.patch("/api/v1/settings", { executionAdapterEnabled: false });
  });

  test("an older release pushed after a newer one is tagged only; remote symlinks are never followed", async () => {
    // A foreign v6 tag makes v6 fail; a symlink planted in the project's
    // directory points outside the repository.
    const outside = join(root, "outside");
    await mkdir(outside);
    const work = join(root, "work-a");
    await sh(["git", "clone", "-q", "-b", "designs", repoA.url, work]);
    await sh(["git", "-c", "user.name=x", "-c", "user.email=x@x", "tag", "-a", `${stable}-v6`, "-m", "not IMP"], work);
    await rm(join(work, "projects", stable, "design"), { recursive: true, force: true });
    await symlink(outside, join(work, "projects", stable, "design"));
    await sh(["git", "add", "-A"], work);
    await sh(["git", "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "-m", "plant symlink"], work);
    await sh(["git", "push", "-q", "origin", "designs", `${stable}-v6`], work);

    const v6 = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(v6.version).toBe(6);
    expect(v6.push_status).toBe("failed");
    const v7 = await im.post(`/api/v1/projects/${P.projId}/releases`, {});
    expect(v7.version).toBe(7);
    expect(v7.push_status).toBe("pushed");
    expect(await readdir(outside)).toEqual([]);
    // The symlink is replaced by regular files.
    expect((await gitIn(repoA.dir, "ls-tree", "designs", `projects/${stable}/design/design.yaml`)).startsWith("100644 ")).toBe(true);

    await sh(["git", "push", "-q", "origin", `:refs/tags/${stable}-v6`], work);
    const retried = await im.post(`/api/v1/design-releases/${v6.id}/retry`, {});
    expect(retried.push_status).toBe("pushed");
    expect(retried.push.message).toContain("not on designs");
    // The branch keeps v7; v6 is tagged on a side commit.
    expect(JSON.parse(await gitIn(repoA.dir, "show", `designs:projects/${stable}/release.json`)).version).toBe(7);
    expect(JSON.parse(await gitIn(repoA.dir, "show", `${stable}-v6:projects/${stable}/release.json`)).version).toBe(6);
    const onBranch = await sh(["git", "--git-dir", repoA.dir, "merge-base", "--is-ancestor", `${stable}-v6`, "designs"]).then(() => true, () => false);
    expect(onBranch).toBe(false);
  });

  test("archiving the target stops releases; switching Git off keeps the history", async () => {
    const t = (await admin.get("/api/v1/admin/git-targets")).find((x: any) => x.name === "Client A designs");
    await admin.post(`/api/v1/admin/git-targets/${t.id}/archive`, {});
    // Falls back to the default target.
    expect((await viewer.get(`/api/v1/projects/${P.projId}/releases`)).target.id).toBe(target.id);
    await enable(false);
    const l = await viewer.get(`/api/v1/projects/${P.projId}/releases`);
    expect(l.enabled).toBe(false);
    expect(l.items.map((x: any) => x.version)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });
});
