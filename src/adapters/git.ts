// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Git target (Phase 2 of docs/integration-adapters-design.md): plain Git over
// HTTPS with the git CLI, so any host works (Forgejo, GitHub, GitLab, …). IMP
// only ever pushes to the configured remote and branch, and only adds
// commits and tags; it never force-pushes or deletes anything.
//
// Safety:
//   - The token is read from the app's .env (IMP_SECRET_…) and handed to git
//     through GIT_ASKPASS and an environment variable, never on a command
//     line, in a URL or on disk.
//   - git runs with no system or global config (GIT_CONFIG_NOSYSTEM, a
//     throw-away HOME), no credential helper, no terminal prompt, no
//     redirects, http(s) only (file:// only when IMP_GIT_ALLOW_FILE_REMOTES=1,
//     which scripts/test.sh sets), and a timeout per command
//     (IMP_GIT_TIMEOUT_MS, default 60000).
//   - http:// is accepted only for loopback hosts (the bundled Forgejo in the
//     pod), so a token never crosses a network in clear text.
//   - Each publish works in a fresh temporary repository that is removed
//     afterwards. The commit is built in git's index only (read-tree,
//     hash-object, update-index, write-tree, commit-tree): no work tree is
//     checked out, so files and symlinks from the remote are never written
//     to or followed on disk. Error messages are cut down and never contain
//     the token.
import { mkdtemp, mkdir, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { ValidationError } from "../shared/errors.ts";
import { assertOutboundAllowed, assertTransport, OutboundBlockedError } from "../shared/net.ts";
import { readSecret } from "./execution.ts";

export const HOST_KINDS = ["forgejo", "github", "gitlab", "generic"] as const;
export type HostKind = (typeof HOST_KINDS)[number];

const RAW_TIMEOUT = Number(process.env.IMP_GIT_TIMEOUT_MS ?? 60_000);
const TIMEOUT_MS = Number.isFinite(RAW_TIMEOUT) && RAW_TIMEOUT > 0 ? RAW_TIMEOUT : 60_000;
const allowFileRemotes = () => process.env.IMP_GIT_ALLOW_FILE_REMOTES === "1";

/** Git failed or could not be reached. The message is safe to show to project members. */
export class GitError extends Error {}

// ── Configuration checks ────────────────────────────────────────────────────

/**
 * Normalise a remote URL: https or http (file:// only in tests), no
 * user:password, query or fragment, no trailing slash. Throws a 422.
 */
export function normalizeRemoteUrl(raw: string, field = "remoteUrl"): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ValidationError(`${field} must be an absolute https URL`, { field }); }
  if (u.protocol === "file:" && allowFileRemotes()) return u.href.replace(/\/+$/, "");
  assertTransport(u, field);
  if (u.username || u.password) throw new ValidationError(`${field} must not contain a user name or password; use username and tokenSecretName`, { field });
  if (u.search || u.hash) throw new ValidationError(`${field} must not contain a query or fragment`, { field });
  if (u.pathname.replace(/\/+$/, "") === "") throw new ValidationError(`${field} must name a repository path`, { field });
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** A branch name git accepts (a conservative subset of git check-ref-format). */
export function assertBranch(v: string, field = "branch"): void {
  const ok = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(v)
    && !v.includes("..") && !v.includes("//") && !v.endsWith("/") && !v.endsWith(".") && !v.endsWith(".lock") && !v.includes("@{");
  if (!ok) throw new ValidationError(`${field} is not a valid branch name`, { field });
}

/** A Git user name for HTTPS auth (e.g. oauth2, x-access-token or the account name). */
export function assertUsername(v: string, field = "username"): void {
  if (!/^[A-Za-z0-9._@+-]{1,128}$/.test(v)) throw new ValidationError(`${field} may only contain letters, digits and . _ @ + -`, { field });
}

/** Web page of a commit on the host, or null when the host kind has no known URL scheme. */
export function commitUrl(kind: string, remoteUrl: string, sha: string): string | null {
  if (!/^https?:/.test(remoteUrl) || !/^[0-9a-f]{7,64}$/.test(sha)) return null;
  const web = remoteUrl.replace(/\.git$/, "");
  switch (kind) {
    case "forgejo": case "github": return `${web}/commit/${sha}`;
    case "gitlab": return `${web}/-/commit/${sha}`;
    default: return null;
  }
}

/** Web page of a tag on the host, or null. */
export function tagUrl(kind: string, remoteUrl: string, tag: string): string | null {
  if (!/^https?:/.test(remoteUrl)) return null;
  const web = remoteUrl.replace(/\.git$/, "");
  const t = encodeURIComponent(tag);
  switch (kind) {
    case "forgejo": return `${web}/src/tag/${t}`;
    case "github": return `${web}/tree/${t}`;
    case "gitlab": return `${web}/-/tree/${t}`;
    default: return null;
  }
}

// ── Running git ─────────────────────────────────────────────────────────────

export interface GitTargetConfig {
  remote_url: string;
  branch: string;
  username: string | null;
  token_secret_name: string | null;
  author_name: string;
  author_email: string;
}

interface Session { dir: string; env: Record<string, string>; secretValues: string[] }

function scrub(msg: string, secrets: string[]): string {
  let m = msg;
  for (const s of secrets) if (s) m = m.split(s).join("***");
  // Never echo credentials embedded in a URL.
  m = m.replace(/(https?:\/\/)[^/\s@]+@/g, "$1");
  m = m.replace(/\s+/g, " ").trim();
  return m.length > 400 ? `${m.slice(0, 399)}…` : m;
}

async function openSession(t: GitTargetConfig): Promise<Session> {
  // Same outbound address rule as the n8n and Git host API calls (file://
  // remotes, allowed only in tests, have no address).
  if (/^https?:/i.test(t.remote_url)) {
    try {
      await assertOutboundAllowed(t.remote_url);
    } catch (e) {
      if (e instanceof OutboundBlockedError) throw new GitError(`the Git remote address is not allowed: ${e.message}`);
      throw e;
    }
  }
  const dir = await mkdtemp(join(tmpdir(), "imp-git-"));
  const home = join(dir, "home");
  await mkdir(home);
  const askpass = join(dir, "askpass.sh");
  // Answers git's "Username for …" / "Password for …" prompts from the env.
  await writeFile(askpass, '#!/bin/sh\ncase "$1" in\n  Username*) printf \'%s\' "$IMP_GIT_USERNAME" ;;\n  *) printf \'%s\' "$IMP_GIT_TOKEN" ;;\nesac\n');
  await chmod(askpass, 0o700);
  let token = "";
  if (t.token_secret_name) {
    token = readSecret(t.token_secret_name) ?? "";
    if (!token) {
      await rm(dir, { recursive: true, force: true });
      throw new GitError("the Git token is not configured (ask a platform admin)");
    }
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: "C.UTF-8",
    TZ: "UTC",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: askpass,
    IMP_GIT_USERNAME: t.username || (token ? "oauth2" : ""),
    IMP_GIT_TOKEN: token,
    GIT_AUTHOR_NAME: t.author_name,
    GIT_AUTHOR_EMAIL: t.author_email,
    GIT_COMMITTER_NAME: t.author_name,
    GIT_COMMITTER_EMAIL: t.author_email,
    GIT_ALLOW_PROTOCOL: allowFileRemotes() ? "https:http:file" : "https:http",
  };
  // Keep the deployment's proxy and CA settings.
  for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH"]) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  return { dir, env, secretValues: [token] };
}

const BASE_CONFIG = [
  "-c", "credential.helper=",
  "-c", "http.followRedirects=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "init.defaultBranch=main",
  "-c", "commit.gpgSign=false",
  "-c", "tag.gpgSign=false",
  "-c", "core.autocrlf=false",
  "-c", "core.symlinks=false",
  // Give up on a stalled transfer (under 1 KB/s for 30 s) instead of hanging.
  "-c", "http.lowSpeedLimit=1000",
  "-c", "http.lowSpeedTime=30",
];

async function git(s: Session, args: string[], cwd = join(s.dir, "repo")): Promise<string> {
  const proc = Bun.spawn(["git", ...BASE_CONFIG, ...args], {
    cwd, env: s.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS, killSignal: "SIGKILL",
  });
  const outP = new Response(proc.stdout).text();
  const errP = new Response(proc.stderr).text();
  const code = await proc.exited;
  // A helper (git-remote-https) that outlives a killed git keeps the pipes
  // open; do not wait for it beyond a short grace period.
  let grace: ReturnType<typeof setTimeout> | undefined;
  const [out, err] = await Promise.race([
    Promise.all([outP, errP]),
    new Promise<[string, string]>((r) => { grace = setTimeout(() => r(["", ""]), 2000); }),
  ]);
  clearTimeout(grace);
  if (proc.signalCode) throw new GitError(`git ${args[0]} did not finish within ${TIMEOUT_MS / 1000}s`);
  if (code !== 0) {
    const last = err.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("hint:")).slice(-3).join(" ");
    throw new GitError(scrub(`git ${args[0]} failed: ${last || `exit ${code}`}`, s.secretValues));
  }
  return out;
}

async function closeSession(s: Session): Promise<void> {
  await rm(s.dir, { recursive: true, force: true }).catch(() => {});
}

/** Checks that the remote answers with the token and whether the branch exists. */
export async function testGitTarget(t: GitTargetConfig): Promise<{ ok: boolean; message: string }> {
  let s: Session | null = null;
  try {
    s = await openSession(t);
    const out = await git(s, ["ls-remote", "--heads", t.remote_url, `refs/heads/${t.branch}`], s.dir);
    return out.trim()
      ? { ok: true, message: `Connected; branch ${t.branch} exists` }
      : { ok: true, message: `Connected; branch ${t.branch} does not exist yet and will be created by the first release` };
  } catch (e) {
    return { ok: false, message: e instanceof GitError ? e.message : "connection test failed" };
  } finally {
    if (s) await closeSession(s);
  }
}

export interface PublishRequest {
  /** The project's directory (e.g. projects/PROJ-01); every path below must be inside it. */
  prefix: string;
  /**
   * Files and directories inside prefix that this publish owns: they are
   * removed before the new files are added, so a file a release no longer has
   * disappears. Everything else under prefix (e.g. generated workflows in
   * projects/PROJ-01/src/) is kept.
   */
  replace: string[];
  /** Files relative to the repository root; every path must be inside prefix. */
  files: { path: string; content: string }[];
  message: string;
  tag: string;
  tagMessage: string;
  /** Unique line in tagMessage that identifies this release (see publishToGit). */
  marker?: string;
  /**
   * false: tag a commit on top of the branch without moving the branch (an
   * older release pushed after a newer one, so the branch keeps the newest
   * design). Default true.
   */
  updateBranch?: boolean;
}

function safeRelPath(p: string, prefix: string): string {
  const n = normalize(p);
  if (n !== p || p.startsWith("/") || p.split("/").some((seg) => seg === ".." || seg === "" || seg === ".git")) {
    throw new GitError(`refusing unsafe path ${JSON.stringify(p)}`);
  }
  if (!p.startsWith(`${prefix}/`)) throw new GitError(`path ${p} is outside ${prefix}`);
  return p;
}

export function assertTagName(tag: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(tag) || tag.includes("..") || tag.endsWith(".lock")) {
    throw new GitError(`invalid tag name ${JSON.stringify(tag)}`);
  }
}

/**
 * Commit the files on top of the remote branch (creating it when missing),
 * replacing the req.replace paths (other files are kept), tag the commit and push branch and tag
 * atomically. When the tag already exists on the remote and its message
 * contains req.marker, the release was pushed before (a retry after a lost
 * answer): its commit is returned and nothing is pushed. Returns the commit SHA.
 */
export async function publishToGit(t: GitTargetConfig, req: PublishRequest): Promise<{ commitSha: string; alreadyPushed: boolean }> {
  assertTagName(req.tag);
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(req.prefix) || req.prefix.split("/").includes("..")) {
    throw new GitError(`invalid path prefix ${JSON.stringify(req.prefix)}`);
  }
  for (const f of req.files) safeRelPath(f.path, req.prefix);
  for (const p of req.replace) safeRelPath(p, req.prefix);
  const s = await openSession(t);
  try {
    const repo = join(s.dir, "repo");
    await mkdir(repo);
    await git(s, ["init", "-q"]);
    await git(s, ["remote", "add", "origin", t.remote_url]);

    // An existing tag: accepted only when it is this very release (its
    // message carries the same marker, e.g. after a push whose answer was
    // lost). A tag is never moved or overwritten.
    const tagRef = `refs/tags/${req.tag}`;
    if ((await git(s, ["ls-remote", "origin", tagRef])).trim()) {
      await git(s, ["fetch", "-q", "--depth", "1", "--no-tags", "origin", `+${tagRef}:${tagRef}`]);
      let body = "";
      try { body = await git(s, ["cat-file", "tag", req.tag]); } catch { /* lightweight tag: no message */ }
      if (req.marker && body.includes(req.marker)) {
        return { commitSha: (await git(s, ["rev-parse", `${tagRef}^{commit}`])).trim(), alreadyPushed: true };
      }
      throw new GitError(`tag ${req.tag} already exists on the remote and belongs to another release; it is never overwritten`);
    }

    const heads = (await git(s, ["ls-remote", "--heads", "origin", `refs/heads/${t.branch}`])).trim();
    let parent: string | null = null;
    if (heads) {
      await git(s, ["fetch", "-q", "--depth", "1", "--no-tags", "origin", `refs/heads/${t.branch}`]);
      parent = (await git(s, ["rev-parse", "FETCH_HEAD^{commit}"])).trim();
      // Index only, no checkout: nothing from the remote touches the disk.
      await git(s, ["read-tree", parent]);
      if (req.replace.length) await git(s, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...req.replace]);
    }

    // Blobs come from files in our own fresh directory, never from a path
    // inside a checked-out tree.
    const blobDir = join(s.dir, "blobs");
    await mkdir(blobDir);
    for (const [i, f] of req.files.entries()) {
      const blobFile = join(blobDir, String(i));
      await writeFile(blobFile, f.content);
      const blob = (await git(s, ["hash-object", "-w", "--", blobFile])).trim();
      await git(s, ["update-index", "--add", "--cacheinfo", `100644,${blob},${f.path}`]);
    }
    const tree = (await git(s, ["write-tree"])).trim();
    const sha = (await git(s, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", req.message])).trim();
    await git(s, ["tag", "-a", req.tag, "-m", req.tagMessage, sha]);
    const refs = req.updateBranch === false ? [tagRef] : [`${sha}:refs/heads/${t.branch}`, tagRef];
    await git(s, ["push", "-q", "--atomic", "--no-verify", "origin", ...refs]);
    return { commitSha: sha, alreadyPushed: false };
  } finally {
    await closeSession(s);
  }
}

// ── Phase 4: review branches and reading merged files ──────────────────────

export interface BranchPublishRequest {
  /** Branch to create; must start with "imp/". It is never the target's own branch. */
  branch: string;
  /** Files relative to the repository root, added or replaced on top of the target branch. */
  files: { path: string; content: string }[];
  /** Directory every file must be inside (e.g. projects/PROJ-01/src). */
  prefix: string;
  message: string;
  /** Unique line in the commit message; a branch whose head carries it was pushed before (a retry). */
  marker: string;
}

export function assertReviewBranch(b: string): void {
  assertBranch(b);
  if (!b.startsWith("imp/")) throw new GitError(`review branch ${JSON.stringify(b)} must start with imp/`);
}

/**
 * Push a new review branch: one commit on top of the target branch that adds
 * or replaces the given files (other files are kept). An existing branch is
 * accepted only when its head commit carries the same marker (a retry); it is
 * never overwritten.
 */
export async function publishBranch(t: GitTargetConfig, req: BranchPublishRequest): Promise<{ commitSha: string; baseSha: string | null; alreadyPushed: boolean }> {
  assertReviewBranch(req.branch);
  if (req.branch === t.branch) throw new GitError("the review branch cannot be the target branch");
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(req.prefix) || req.prefix.split("/").includes("..")) {
    throw new GitError(`invalid path prefix ${JSON.stringify(req.prefix)}`);
  }
  for (const f of req.files) safeRelPath(f.path, req.prefix);
  const s = await openSession(t);
  try {
    const repo = join(s.dir, "repo");
    await mkdir(repo);
    await git(s, ["init", "-q"]);
    await git(s, ["remote", "add", "origin", t.remote_url]);

    const ref = `refs/heads/${req.branch}`;
    if ((await git(s, ["ls-remote", "--heads", "origin", ref])).trim()) {
      await git(s, ["fetch", "-q", "--depth", "1", "--no-tags", "origin", ref]);
      const head = (await git(s, ["rev-parse", "FETCH_HEAD^{commit}"])).trim();
      const msg = await git(s, ["log", "-1", "--format=%B", head]);
      if (msg.includes(req.marker)) {
        let base: string | null = null;
        try { base = (await git(s, ["rev-parse", `${head}^`])).trim(); } catch { /* shallow: parent not fetched */ }
        return { commitSha: head, baseSha: base, alreadyPushed: true };
      }
      throw new GitError(`branch ${req.branch} already exists on the remote; it is never overwritten`);
    }

    let parent: string | null = null;
    if ((await git(s, ["ls-remote", "--heads", "origin", `refs/heads/${t.branch}`])).trim()) {
      await git(s, ["fetch", "-q", "--depth", "1", "--no-tags", "origin", `refs/heads/${t.branch}`]);
      parent = (await git(s, ["rev-parse", "FETCH_HEAD^{commit}"])).trim();
      await git(s, ["read-tree", parent]);
    }
    const blobDir = join(s.dir, "blobs");
    await mkdir(blobDir);
    for (const [i, f] of req.files.entries()) {
      const blobFile = join(blobDir, String(i));
      await writeFile(blobFile, f.content);
      const blob = (await git(s, ["hash-object", "-w", "--", blobFile])).trim();
      await git(s, ["update-index", "--add", "--cacheinfo", `100644,${blob},${f.path}`]);
    }
    const tree = (await git(s, ["write-tree"])).trim();
    const sha = (await git(s, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", req.message])).trim();
    // A plain (non-force) push of a new ref: fails if someone created it meanwhile.
    await git(s, ["push", "-q", "--no-verify", "origin", `${sha}:${ref}`]);
    return { commitSha: sha, baseSha: parent, alreadyPushed: false };
  } finally {
    await closeSession(s);
  }
}

const MAX_READ_BYTES = 5 * 1024 * 1024;
// Commits fetched first when a deploy names a commit (most deploys name a
// recent one); older commits trigger a full fetch of the branch history.
const READ_DEPTH = 50;

/**
 * Read files as they are at a commit that is on the target branch (merged,
 * so reviewed). commitSha null means the branch head. Missing files come
 * back as null. Throws GitError when the commit is not on the branch.
 */
export async function readFromBranch(t: GitTargetConfig, commitSha: string | null, paths: string[]): Promise<{ commitSha: string; files: Record<string, string | null> }> {
  if (commitSha !== null && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commitSha)) throw new GitError("commitSha must be a full commit hash");
  for (const p of paths) {
    const n = normalize(p);
    if (n !== p || p.startsWith("/") || p.split("/").some((seg) => seg === ".." || seg === "" || seg === ".git")) {
      throw new GitError(`refusing unsafe path ${JSON.stringify(p)}`);
    }
  }
  const s = await openSession(t);
  try {
    const repo = join(s.dir, "repo");
    await mkdir(repo);
    await git(s, ["init", "-q", "--bare"], repo);
    await git(s, ["remote", "add", "origin", t.remote_url], repo);
    if (!(await git(s, ["ls-remote", "--heads", "origin", `refs/heads/${t.branch}`], repo)).trim()) {
      throw new GitError(`branch ${t.branch} does not exist on the remote`);
    }
    // Shallow first: the head alone, or the last READ_DEPTH commits when a
    // given commit must be found on the branch. Only when it is not among
    // them is the rest of the branch history fetched.
    const refspec = `+refs/heads/${t.branch}:refs/remotes/origin/${t.branch}`;
    await git(s, ["fetch", "-q", "--no-tags", "--depth", commitSha === null ? "1" : String(READ_DEPTH), "origin", refspec], repo);
    const head = (await git(s, ["rev-parse", `refs/remotes/origin/${t.branch}^{commit}`], repo)).trim();
    const sha = commitSha ?? head;
    if (sha !== head) {
      const have = async () => {
        try { await git(s, ["cat-file", "-e", `${sha}^{commit}`], repo); return true; } catch { return false; }
      };
      if (!(await have()) && (await git(s, ["rev-parse", "--is-shallow-repository"], repo)).trim() === "true") {
        await git(s, ["fetch", "-q", "--no-tags", "--unshallow", "origin", refspec], repo);
      }
      try {
        await git(s, ["merge-base", "--is-ancestor", sha, head], repo);
      } catch {
        throw new GitError(`commit ${sha.slice(0, 12)} is not on branch ${t.branch} (only merged commits can be deployed)`);
      }
    }
    const files: Record<string, string | null> = {};
    for (const p of paths) {
      let size: number;
      try {
        if ((await git(s, ["cat-file", "-t", `${sha}:${p}`], repo)).trim() !== "blob") { files[p] = null; continue; }
        size = Number((await git(s, ["cat-file", "-s", `${sha}:${p}`], repo)).trim());
      } catch { files[p] = null; continue; }
      if (!Number.isFinite(size) || size > MAX_READ_BYTES) throw new GitError(`${p} is larger than 5 MB`);
      files[p] = await git(s, ["cat-file", "blob", `${sha}:${p}`], repo);
    }
    return { commitSha: sha, files };
  } finally {
    await closeSession(s);
  }
}
