// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Optional Git target (Phase 2: version and snapshot). IMP commits numbered
// design releases of a project to its client's Git repository and tags them
// <PROJECT>-v<N>. See src/adapters/release.ts and src/adapters/git.ts.
//
// Git targets (repositories), platform admin only:
//   GET   /admin/git-targets             ?includeArchived=true
//   POST  /admin/git-targets
//   PATCH /admin/git-targets/:id
//   POST  /admin/git-targets/:id/archive | /restore
//   POST  /admin/git-targets/:id/test    check the remote, token and branch
// Admins may configure targets while Git publishing is off. One active target
// per client, plus one default (no client) for every other project.
//
// Per project:
//   GET   /projects/:projectId/releases    project viewer ({ enabled:false, … } when off)
//   POST  /projects/:projectId/releases    integration manager: release now (409 git_target_disabled when off)
//   POST  /design-releases/:id/retry       integration manager: push a pending or failed release again
// Releases are also created automatically when a project is approved or
// locked, if its Git target says so (release_on_approve / release_on_lock).
import { normalizeApiBaseUrl } from "../../adapters/gitHost.ts";
import { Elysia, t } from "elysia";
import { db, type Queryable, type Row } from "../../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import type { Actor } from "../../repo/context.ts";
import { assertSecretName, readSecret } from "../../adapters/execution.ts";
import {
  HOST_KINDS, assertBranch, assertUsername, commitUrl, normalizeRemoteUrl, tagUrl, testGitTarget,
} from "../../adapters/git.ts";
import { createRelease, gitTargetEnabled, pushRelease, resolveGitTarget } from "../../adapters/release.ts";
import { authPlugin, requireAdmin, requireProjectManage, requireProjectRead } from "../auth.ts";
import { idParams, literalUnion, pageClause, paginationQuery, parsePagination, projectIdParams } from "../pagination.ts";

const tags = ["git"];

const nullableString = (max: number) => t.Optional(t.Union([t.String({ maxLength: max }), t.Null()]));

const targetBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  hostKind: t.Optional(literalUnion(HOST_KINDS)),
  remoteUrl: t.String({ minLength: 1, maxLength: 500 }),
  // Phase 4: host API for pull requests; derived from an https remote when empty.
  apiBaseUrl: nullableString(500),
  branch: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
  username: nullableString(128),
  tokenSecretName: nullableString(128),
  clientId: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
  authorName: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
  authorEmail: t.Optional(t.String({ minLength: 3, maxLength: 255 })),
  releaseOnApprove: t.Optional(t.Boolean()),
  releaseOnLock: t.Optional(t.Boolean()),
  notes: t.Optional(t.Union([t.String(), t.Null()])),
});
const targetPatch = t.Partial(targetBody);

const TARGET_SELECT = `
  SELECT t.id, t.name, t.host_kind, t.remote_url, t.api_base_url, t.branch, t.username, t.token_secret_name,
         t.client_id, c.name AS client_name, t.author_name, t.author_email, t.release_on_approve, t.release_on_lock,
         t.notes, t.last_test_at_UTC, t.last_test_ok, t.last_test_message, t.created_at_UTC, t.updated_at_UTC, t.archived_at_UTC,
         (SELECT COUNT(*)::int FROM design_release r WHERE r.git_target_id = t.id) AS release_count
    FROM git_target t LEFT JOIN client c ON c.id = t.client_id`;

function withSecretState(r: Row): Row {
  return { ...r, secret_configured: r.token_secret_name == null ? null : readSecret(String(r.token_secret_name)) != null };
}

async function loadTarget(q: Pick<Queryable, "query">, id: number): Promise<Row> {
  const r = (await q.query(`${TARGET_SELECT} WHERE t.id = ?`, [id]))[0];
  if (!r) throw new NotFoundError(`git_target #${id} not found`);
  return withSecretState(r);
}

async function assertClient(q: Pick<Queryable, "query">, clientId: number | null | undefined): Promise<void> {
  if (clientId == null) return;
  const r = (await q.query("SELECT archived_at_UTC FROM client WHERE id = ?", [clientId]))[0];
  if (!r) throw new ValidationError("clientId must reference a client", { field: "clientId" });
  if (r.archived_at_UTC != null) throw new ValidationError("clientId references an archived client", { field: "clientId" });
}

/** One active target per client and one default: a clear 409 instead of a bare uniqueness violation. */
async function assertClientFree(q: Pick<Queryable, "query">, clientId: number | null, exceptId: number | null): Promise<void> {
  const r = (await q.query(
    `SELECT id, name FROM git_target WHERE archived_at_UTC IS NULL AND COALESCE(client_id, 0) = ? AND id <> ?`,
    [clientId ?? 0, exceptId ?? 0],
  ))[0];
  if (r) {
    throw new ConflictError(clientId == null
      ? `the default Git target is already '${r.name}'; archive it first`
      : `this client already has the Git target '${r.name}'; archive it first`, { id: r.id });
  }
}

function assertEmail(v: string): void {
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(v)) throw new ValidationError("authorEmail must be an e-mail address", { field: "authorEmail" });
}

function assertAuthorName(v: string): void {
  if (/[<>\n\r]/.test(v)) throw new ValidationError("authorName must not contain < > or line breaks", { field: "authorName" });
}

// ── Releases ────────────────────────────────────────────────────────────────

const RELEASE_SELECT = `
  SELECT r.id, r.project_id, r.version, r.trigger, r.note, r.tag, r.path_prefix, r.workflows_json,
         r.content_sha256, r.push_status, r.push_attempts, r.last_push_at_UTC, r.push_message, r.commit_sha,
         r.pushed_at_UTC, r.released_UTC, r.released_by, u.display_name AS released_by_name,
         r.git_target_id, t.name AS target_name, t.host_kind, t.remote_url, t.branch,
         (SELECT COUNT(*)::int FROM design_release_file f WHERE f.design_release_id = r.id) AS file_count
    FROM design_release r
    JOIN git_target t ON t.id = r.git_target_id
    LEFT JOIN app_user u ON u.id = r.released_by`;

function presentRelease(r: Row): Row {
  const kind = String(r.host_kind);
  const remote = String(r.remote_url);
  return {
    ...r,
    commit_url: r.commit_sha ? commitUrl(kind, remote, String(r.commit_sha)) : null,
    tag_url: r.push_status === "pushed" ? tagUrl(kind, remote, String(r.tag)) : null,
  };
}

async function loadRelease(id: number): Promise<Row> {
  const r = (await db.query(`${RELEASE_SELECT} WHERE r.id = ?`, [id]))[0];
  if (!r) throw new NotFoundError(`design_release #${id} not found`);
  return presentRelease(r);
}

function targetSummary(t: Row | null): Row | null {
  if (!t) return null;
  return {
    id: t.id, name: t.name, host_kind: t.host_kind, remote_url: t.remote_url, branch: t.branch,
    is_default: t.client_id == null, release_on_approve: t.release_on_approve, release_on_lock: t.release_on_lock,
  };
}

const archivedQuery = t.Object({ includeArchived: t.Optional(t.String()) });

export const gitRoutes = new Elysia({ name: "git" })
  .use(authPlugin())
  // ── Targets (platform admin) ──────────────────────────────────────────────
  .get("/admin/git-targets", async ({ actor, query }) => {
    requireAdmin(actor);
    const all = query.includeArchived === "true";
    const rows = await db.query(
      `${TARGET_SELECT}${all ? "" : " WHERE t.archived_at_UTC IS NULL"} ORDER BY t.archived_at_UTC NULLS FIRST, lower(t.name), t.id`,
    );
    return rows.map(withSecretState);
  }, { query: archivedQuery, detail: { tags, summary: "List Git targets (platform admin)" } })
  .post("/admin/git-targets", async ({ actor, body, requestId }) => {
    requireAdmin(actor);
    const remoteUrl = normalizeRemoteUrl(body.remoteUrl);
    const branch = body.branch?.trim() || "main";
    assertBranch(branch);
    const apiBaseUrl = body.apiBaseUrl?.trim() ? normalizeApiBaseUrl(body.apiBaseUrl) : null;
    const username = body.username?.trim() || null;
    if (username) assertUsername(username);
    const tokenSecretName = body.tokenSecretName?.trim() || null;
    if (tokenSecretName) assertSecretName(tokenSecretName, "tokenSecretName");
    const authorName = body.authorName?.trim() || "IMP";
    const authorEmail = body.authorEmail?.trim() || "imp@localhost";
    assertAuthorName(authorName);
    assertEmail(authorEmail);
    const created = await withAudit({
      actor, entityType: "git_target", action: "create", table: "git_target", projectId: null, requestId,
      run: async (conn) => {
        await assertClient(conn, body.clientId);
        await assertClientFree(conn, body.clientId ?? null, null);
        const id = await conn.insertReturningId(
          `INSERT INTO git_target (name, host_kind, remote_url, api_base_url, branch, username, token_secret_name, client_id,
              author_name, author_email, release_on_approve, release_on_lock, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
          [body.name.trim(), body.hostKind ?? "forgejo", remoteUrl, apiBaseUrl, branch, username, tokenSecretName, body.clientId ?? null,
            authorName, authorEmail, body.releaseOnApprove ?? true, body.releaseOnLock ?? true, body.notes ?? null],
        );
        return { id };
      },
    });
    return loadTarget(db, created.id);
  }, { body: targetBody, detail: { tags, summary: "Create a Git target (platform admin); the token stays in .env" } })
  .patch("/admin/git-targets/:id", async ({ actor, params, body, requestId }) => {
    requireAdmin(actor);
    const set: string[] = [];
    const args: unknown[] = [];
    const put = (col: string, v: unknown) => { set.push(`${col} = ?`); args.push(v); };
    if (body.name !== undefined) put("name", body.name.trim());
    if (body.hostKind !== undefined) put("host_kind", body.hostKind);
    if (body.remoteUrl !== undefined) put("remote_url", normalizeRemoteUrl(body.remoteUrl));
    if (body.apiBaseUrl !== undefined) put("api_base_url", body.apiBaseUrl?.trim() ? normalizeApiBaseUrl(body.apiBaseUrl) : null);
    if (body.branch !== undefined) { const b = body.branch.trim(); assertBranch(b); put("branch", b); }
    if (body.username !== undefined) { const u = body.username?.trim() || null; if (u) assertUsername(u); put("username", u); }
    if (body.tokenSecretName !== undefined) {
      const s = body.tokenSecretName?.trim() || null;
      if (s) assertSecretName(s, "tokenSecretName");
      put("token_secret_name", s);
    }
    if (body.clientId !== undefined) put("client_id", body.clientId);
    if (body.authorName !== undefined) { const n = body.authorName.trim(); assertAuthorName(n); put("author_name", n); }
    if (body.authorEmail !== undefined) { const e = body.authorEmail.trim(); assertEmail(e); put("author_email", e); }
    if (body.releaseOnApprove !== undefined) put("release_on_approve", body.releaseOnApprove);
    if (body.releaseOnLock !== undefined) put("release_on_lock", body.releaseOnLock);
    if (body.notes !== undefined) put("notes", body.notes);
    await withAudit({
      actor, entityType: "git_target", entityId: params.id, action: "update", table: "git_target", projectId: null, requestId,
      run: async (conn) => {
        const cur = (await conn.query("SELECT archived_at_UTC, client_id FROM git_target WHERE id = ?", [params.id]))[0];
        if (!cur) throw new NotFoundError(`git_target #${params.id} not found`);
        if (cur.archived_at_UTC != null) throw new ConflictError("Git target is archived");
        if (body.clientId !== undefined && (body.clientId ?? null) !== (cur.client_id ?? null)) {
          await assertClient(conn, body.clientId);
          await assertClientFree(conn, body.clientId ?? null, params.id);
        }
        if (set.length) {
          await conn.exec(`UPDATE git_target SET ${set.join(", ")}, updated_at_UTC = now() WHERE id = ?`, [...args, params.id]);
        }
        return { id: params.id };
      },
    });
    return loadTarget(db, params.id);
  }, { params: idParams, body: targetPatch, detail: { tags, summary: "Update a Git target (platform admin)" } })
  .post("/admin/git-targets/:id/archive", async ({ actor, params, requestId }) => {
    requireAdmin(actor);
    await setTargetArchived(actor, params.id, true, requestId);
    return loadTarget(db, params.id);
  }, { params: idParams, detail: { tags, summary: "Archive a Git target; its projects stop releasing to it" } })
  .post("/admin/git-targets/:id/restore", async ({ actor, params, requestId }) => {
    requireAdmin(actor);
    await setTargetArchived(actor, params.id, false, requestId);
    return loadTarget(db, params.id);
  }, { params: idParams, detail: { tags, summary: "Restore an archived Git target" } })
  .post("/admin/git-targets/:id/test", async ({ actor, params }) => {
    requireAdmin(actor);
    const target = await loadTarget(db, params.id);
    const res = await testGitTarget(target as any);
    // Last result is a cache shown in the list; not audited.
    await db.exec(
      "UPDATE git_target SET last_test_at_UTC = now(), last_test_ok = ?, last_test_message = ? WHERE id = ?",
      [res.ok, res.message.slice(0, 500), params.id],
    );
    return { ...res, target: await loadTarget(db, params.id) };
  }, { params: idParams, detail: { tags, summary: "Test connection: check the remote URL, token and branch of a Git target" } })
  // ── Releases ──────────────────────────────────────────────────────────────
  .get("/projects/:projectId/releases", async ({ actor, params, query }) => {
    await requireProjectRead(actor, params.projectId);
    const enabled = await gitTargetEnabled();
    const rows = await db.query(
      `${RELEASE_SELECT} WHERE r.project_id = ? ORDER BY r.version DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    const target = enabled ? targetSummary(await resolveGitTarget(db, params.projectId)) : null;
    return { enabled, target, items: rows.map(presentRelease) };
  }, { params: projectIdParams, query: paginationQuery, detail: { tags, summary: "Design releases of a project, newest first, with the Git target in use" } })
  .post("/projects/:projectId/releases", async ({ actor, params, body, requestId }) => {
    await requireProjectManage(actor, params.projectId);
    const id = await createRelease({ actor, projectId: params.projectId, trigger: "manual", note: body?.note ?? null, requestId });
    const push = await pushRelease(id);
    return { ...(await loadRelease(id)), push };
  }, {
    params: projectIdParams,
    body: t.Optional(t.Object({ note: t.Optional(t.Union([t.String({ maxLength: 500 }), t.Null()])) })),
    detail: { tags, summary: "Create a design release now and push it to Git (integration manager)" },
  })
  .post("/design-releases/:id/retry", async ({ actor, params }) => {
    const r = (await db.query("SELECT project_id, push_status FROM design_release WHERE id = ?", [params.id]))[0];
    if (!r) throw new NotFoundError(`design_release #${params.id} not found`);
    await requireProjectManage(actor, Number(r.project_id));
    if (!(await gitTargetEnabled())) throw new ConflictError("git_target_disabled");
    if (r.push_status === "pushed") throw new ConflictError("this release is already pushed");
    const push = await pushRelease(params.id);
    return { ...(await loadRelease(params.id)), push };
  }, { params: idParams, detail: { tags, summary: "Push a pending or failed design release again (integration manager)" } });

async function setTargetArchived(actor: Actor, id: number, archive: boolean, requestId: string | null): Promise<void> {
  await withAudit({
    actor, entityType: "git_target", entityId: id, action: archive ? "archive" : "restore", table: "git_target",
    projectId: null, requestId,
    run: async (conn) => {
      const cur = (await conn.query("SELECT archived_at_UTC, client_id FROM git_target WHERE id = ?", [id]))[0];
      if (!cur) throw new NotFoundError(`git_target #${id} not found`);
      if (archive === (cur.archived_at_UTC != null)) {
        throw new ConflictError(archive ? "Git target is already archived" : "Git target is not archived");
      }
      if (!archive) await assertClientFree(conn, cur.client_id ?? null, id);
      await conn.exec(
        `UPDATE git_target SET archived_at_UTC = ${archive ? "now()" : "NULL"}, updated_at_UTC = now() WHERE id = ?`,
        [id],
      );
      return { id };
    },
  });
}
