// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Phase 4: open a pull request (merge request on GitLab) for a review branch
// that publishBranch pushed. Forgejo, GitHub and GitLab only; a "generic"
// target gets the branch and no PR. Calls go only to the host API derived
// from the remote URL (or the target's api_base_url), with a timeout, a
// response size cap and no redirects. Error messages never hold the token or
// a raw response body.
import { ValidationError } from "../shared/errors.ts";
import { assertOutboundAllowed, assertTransport, OutboundBlockedError } from "../shared/net.ts";
import { readSecret } from "./execution.ts";
import { GitError } from "./git.ts";

const RAW_TIMEOUT = Number(process.env.IMP_GIT_HOST_TIMEOUT_MS ?? 15_000);
const TIMEOUT_MS = Number.isFinite(RAW_TIMEOUT) && RAW_TIMEOUT > 0 ? RAW_TIMEOUT : 15_000;
const MAX_BYTES = 5 * 1024 * 1024;
// Open pull requests read when looking for an existing one (Forgejo/Gitea).
// Forgejo caps limit at its MAX_RESPONSE_ITEMS (50 by default).
const FORGEJO_PAGE_SIZE = 50;
const FORGEJO_MAX_PAGES = 20;

export interface GitHostTarget {
  host_kind: string;
  remote_url: string;
  api_base_url?: string | null;
  token_secret_name: string | null;
}

export interface PullRequestInput { head: string; base: string; title: string; body: string }
export interface PullRequest { number: number; url: string | null; existing: boolean }

export const PR_HOSTS = ["forgejo", "github", "gitlab"] as const;
export const supportsPullRequests = (kind: string) => (PR_HOSTS as readonly string[]).includes(kind);

/** https, or http only for loopback (like remote URLs). No credentials, query or fragment. Throws a 422. */
export function normalizeApiBaseUrl(raw: string, field = "apiBaseUrl"): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ValidationError(`${field} must be an absolute https URL`, { field }); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ValidationError(`${field} must use https`, { field });
  assertTransport(u, field);
  if (u.username || u.password) throw new ValidationError(`${field} must not contain a user name or password`, { field });
  if (u.search || u.hash) throw new ValidationError(`${field} must not contain a query or fragment`, { field });
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** owner/repo (GitLab: the full namespace path) from the remote URL. */
export function repoPath(remoteUrl: string): string {
  let path: string;
  try { path = new URL(remoteUrl).pathname; } catch { throw new GitError("the remote URL cannot be parsed"); }
  const segs = path.replace(/\.git$/, "").split("/").filter(Boolean);
  if (segs.length < 2) throw new GitError("the remote URL does not name owner/repository");
  return segs.map((s) => decodeURIComponent(s)).join("/");
}

/** The host API base: api_base_url when set, else derived from an https remote. */
export function apiBase(t: GitHostTarget): string {
  if (t.api_base_url) return t.api_base_url.replace(/\/+$/, "");
  let u: URL;
  try { u = new URL(t.remote_url); } catch { throw new GitError("the remote URL cannot be parsed"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new GitError("set an API base URL on the Git target to open pull requests");
  // Self-hosted instances under a sub-path (https://host/git/owner/repo) need api_base_url.
  switch (t.host_kind) {
    case "forgejo": return `${u.origin}/api/v1`;
    case "github": return u.hostname === "github.com" ? "https://api.github.com" : `${u.origin}/api/v3`;
    case "gitlab": return `${u.origin}/api/v4`;
    default: throw new GitError(`host kind ${t.host_kind} has no pull request API`);
  }
}

function authHeaders(kind: string, token: string): Record<string, string> {
  if (!token) return {};
  switch (kind) {
    case "gitlab": return { "PRIVATE-TOKEN": token };
    case "github": return { authorization: `Bearer ${token}` };
    default: return { authorization: `token ${token}` };
  }
}

async function call(t: GitHostTarget, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const token = t.token_secret_name ? readSecret(t.token_secret_name) ?? "" : "";
  if (!token) throw new GitError("the Git target has no token set (token secret missing); a pull request needs one");
  const url = `${apiBase(t)}${path}`;
  const headers: Record<string, string> = { accept: "application/json", ...authHeaders(t.host_kind, token) };
  if (t.host_kind === "github") headers["x-github-api-version"] = "2022-11-28";
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    await assertOutboundAllowed(url);
  } catch (e) {
    if (e instanceof OutboundBlockedError) throw new GitError(`the Git host API address is not allowed: ${e.message}`);
    throw e;
  }
  let r: Response;
  try {
    r = await fetch(url, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new GitError(`the Git host did not answer within ${TIMEOUT_MS / 1000}s`);
    throw new GitError("the Git host API is unreachable (connection failed)");
  }
  if (r.status >= 300 && r.status < 400) {
    await r.body?.cancel();
    throw new GitError(`the Git host answered with a redirect (${r.status}); check the API base URL`);
  }
  if (r.status === 401 || r.status === 403) {
    await r.body?.cancel();
    throw new GitError(`the Git host refused the token (${r.status}); it needs pull request write access`);
  }
  const text = await readCapped(r);
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: r.status, json };
}

/** The body as text, cancelled as soon as it passes MAX_BYTES (chunked answers too). */
async function readCapped(r: Response): Promise<string> {
  const len = Number(r.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > MAX_BYTES) { await r.body?.cancel(); throw new GitError("the Git host answer is too large"); }
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel(); throw new GitError("the Git host answer is too large"); }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const prOf = (kind: string, j: any, existing: boolean): PullRequest | null => {
  const n = Number(kind === "gitlab" ? j?.iid : j?.number);
  if (!Number.isInteger(n) || n <= 0) return null;
  const u = kind === "gitlab" ? j?.web_url : j?.html_url;
  return { number: n, url: typeof u === "string" && /^https?:\/\//.test(u) ? u.slice(0, 1000) : null, existing };
};

async function findOpen(t: GitHostTarget, repo: string, head: string, base: string): Promise<PullRequest | null> {
  const kind = t.host_kind;
  const enc = repo.split("/").map(encodeURIComponent).join("/");
  let res: { status: number; json: any };
  if (kind === "gitlab") {
    res = await call(t, "GET", `/projects/${encodeURIComponent(repo)}/merge_requests?state=opened&source_branch=${encodeURIComponent(head)}`);
  } else if (kind === "github") {
    const owner = repo.split("/")[0]!;
    res = await call(t, "GET", `/repos/${enc}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`);
  } else {
    // Forgejo/Gitea: the PR for base ← head directly, else page through the
    // open PRs (no head filter on older versions), at most FORGEJO_MAX_PAGES.
    const direct = await call(t, "GET", `/repos/${enc}/pulls/${encodeURIComponent(base)}/${encodeURIComponent(head)}`);
    if (direct.status === 200 && direct.json && direct.json.state === "open" && direct.json.head?.ref === head) return prOf(kind, direct.json, true);
    for (let page = 1; page <= FORGEJO_MAX_PAGES; page++) {
      const r = await call(t, "GET", `/repos/${enc}/pulls?state=open&limit=${FORGEJO_PAGE_SIZE}&page=${page}`);
      if (r.status !== 200 || !Array.isArray(r.json)) return null;
      const hit = r.json.find((p: any) => p?.head?.ref === head);
      if (hit) return prOf(kind, hit, true);
      if (r.json.length < FORGEJO_PAGE_SIZE) return null;
    }
    return null;
  }
  if (res.status !== 200 || !Array.isArray(res.json)) return null;
  const hit = res.json.find((p: any) => (kind === "gitlab" ? p?.source_branch : p?.head?.ref) === head);
  return hit ? prOf(kind, hit, true) : null;
}

/** Open a PR from head into base, or return the PR that is already open for head. */
export async function openPullRequest(t: GitHostTarget, pr: PullRequestInput): Promise<PullRequest> {
  const kind = t.host_kind;
  if (!supportsPullRequests(kind)) throw new GitError(`host kind ${kind} has no pull request API`);
  const repo = repoPath(t.remote_url);
  const enc = repo.split("/").map(encodeURIComponent).join("/");
  const title = pr.title.slice(0, 250);
  const body = pr.body.slice(0, 60_000);
  const res = kind === "gitlab"
    ? await call(t, "POST", `/projects/${encodeURIComponent(repo)}/merge_requests`,
      { source_branch: pr.head, target_branch: pr.base, title, description: body, remove_source_branch: true })
    : await call(t, "POST", `/repos/${enc}/pulls`, { head: pr.head, base: pr.base, title, body });
  if (res.status === 201 || res.status === 200) {
    const got = prOf(kind, res.json, false);
    if (got) return got;
    throw new GitError("the Git host answered without a pull request number");
  }
  if (res.status === 409 || res.status === 422) {
    const open = await findOpen(t, repo, pr.head, pr.base);
    if (open) return open;
  }
  if (res.status === 404) throw new GitError("the Git host does not know the repository (404); check the remote and API base URL");
  throw new GitError(`the Git host refused the pull request (${res.status})`);
}
