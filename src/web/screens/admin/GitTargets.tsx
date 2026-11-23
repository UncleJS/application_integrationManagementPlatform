// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin: Git targets, the repositories that design releases are
// committed to (one per client, plus an optional default for every other
// client). Only the NAME of the environment variable holding the access token
// is stored; the token itself lives in the app's .env file.
import React, { useEffect, useState } from "react";
import { api, errorMessage, isAbortError } from "../../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader, Select, Textarea } from "../../components/ui.tsx";
import { formatUTCToLocal } from "../../components/DateTimeInput.tsx";
import { usePlatformSettings } from "../../platformSettings.ts";

const HOST_KINDS = ["forgejo", "github", "gitlab", "generic"] as const;

interface TargetRow {
  id: number; name: string; host_kind: string; remote_url: string; branch: string; api_base_url: string | null;
  username: string | null; token_secret_name: string | null;
  client_id: number | null; client_name: string | null; author_name: string; author_email: string;
  release_on_approve: boolean; release_on_lock: boolean; notes: string | null;
  last_test_at_UTC: string | null; last_test_ok: boolean | null; last_test_message: string | null;
  archived_at_UTC: string | null; release_count: number; secret_configured: boolean | null;
}
interface ClientOpt { id: number; name: string; code: string }
interface Draft {
  name: string; hostKind: string; remoteUrl: string; branch: string; apiBaseUrl: string; username: string; tokenSecretName: string;
  clientId: string; authorName: string; authorEmail: string; releaseOnApprove: boolean; releaseOnLock: boolean; notes: string;
}

const EMPTY: Draft = {
  name: "", hostKind: "forgejo", remoteUrl: "", branch: "main", apiBaseUrl: "", username: "", tokenSecretName: "IMP_SECRET_",
  clientId: "", authorName: "IMP", authorEmail: "imp@localhost", releaseOnApprove: true, releaseOnLock: true, notes: "",
};

function toDraft(t: TargetRow): Draft {
  return {
    name: t.name, hostKind: t.host_kind, remoteUrl: t.remote_url, branch: t.branch, apiBaseUrl: t.api_base_url ?? "", username: t.username ?? "",
    tokenSecretName: t.token_secret_name ?? "", clientId: t.client_id ? String(t.client_id) : "",
    authorName: t.author_name, authorEmail: t.author_email, releaseOnApprove: t.release_on_approve,
    releaseOnLock: t.release_on_lock, notes: t.notes ?? "",
  };
}

export function GitTargets(): JSX.Element {
  const settings = usePlatformSettings();
  const [rows, setRows] = useState<TargetRow[] | null>(null);
  const [clients, setClients] = useState<ClientOpt[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    api.get<TargetRow[]>(`/api/v1/admin/git-targets${showArchived ? "?includeArchived=true" : ""}`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    api.get<ClientOpt[]>("/api/v1/clients?limit=1000&offset=0", { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setClients(r); })
      .catch(() => {});
    return () => ac.abort();
  }, [tick, showArchived]);

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { setNotice(await fn()); setTick((t) => t + 1); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };

  const save = () => run(async () => {
    const body = {
      name: draft.name, hostKind: draft.hostKind, remoteUrl: draft.remoteUrl.trim(), branch: draft.branch.trim() || "main",
      apiBaseUrl: draft.apiBaseUrl.trim() || null, username: draft.username.trim() || null,
      tokenSecretName: draft.tokenSecretName.trim() && draft.tokenSecretName.trim() !== "IMP_SECRET_" ? draft.tokenSecretName.trim() : null,
      clientId: draft.clientId ? Number(draft.clientId) : null,
      authorName: draft.authorName.trim() || "IMP", authorEmail: draft.authorEmail.trim() || "imp@localhost",
      releaseOnApprove: draft.releaseOnApprove, releaseOnLock: draft.releaseOnLock, notes: draft.notes.trim() || null,
    };
    if (editing === "new") await api.post("/api/v1/admin/git-targets", body);
    else await api.patch(`/api/v1/admin/git-targets/${editing}`, body);
    setEditing(null);
    return "Saved. Use Test connection to check the remote, token and branch.";
  });

  const test = (t: TargetRow) => run(async () => {
    const r = await api.post<{ ok: boolean; message: string }>(`/api/v1/admin/git-targets/${t.id}/test`, {});
    return `${t.name}: ${r.ok ? "connected" : "failed"}: ${r.message}`;
  });

  const setArchived = (t: TargetRow, archive: boolean) => run(async () => {
    await api.post(`/api/v1/admin/git-targets/${t.id}/${archive ? "archive" : "restore"}`, {});
    return archive ? `${t.name} archived; its projects stop releasing to it.` : `${t.name} restored.`;
  });

  return (
    <div className="space-y-3">
      <ScreenHeader title="Git targets"
        description="Repositories that design releases are committed to and tagged in: one per client, plus an optional default."
        actions={<Button disabled={busy} onClick={() => { setDraft(EMPTY); setEditing("new"); }}>New target</Button>} />
      {settings && !settings.gitTargetEnabled && (
        <Notice>Git publishing is switched off (Admin › Settings). You can prepare targets now; no releases are made until it is on.</Notice>
      )}
      <Notice>
        IMP does not store access tokens. Put the token in the app's .env file as an environment variable whose name
        starts with IMP_SECRET_ (for example IMP_SECRET_GIT_ACME), restart the app, and enter that name here.
        The token needs write access to the repository (push commits and tags).
      </Notice>
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}

      {editing != null && (
        <Card>
          <CardHeader>{editing === "new" ? "New Git target" : "Edit Git target"}</CardHeader>
          <CardBody className="space-y-3">
            <Field label="Name" help="e.g. Acme designs">
              <Input value={draft.name} maxLength={255} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Host" help="Used to build links to commits and tags, and to open pull requests for generated workflows (forgejo, github, gitlab; generic gets the branch only).">
              <Select value={draft.hostKind} onChange={(e) => setDraft({ ...draft, hostKind: e.target.value })}>
                {HOST_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
            </Field>
            <Field label="Remote URL" help="HTTPS clone URL without credentials, e.g. https://git.example.com/acme/designs.git">
              <Input value={draft.remoteUrl} maxLength={500} onChange={(e) => setDraft({ ...draft, remoteUrl: e.target.value })} />
            </Field>
            <Field label="Branch" help="Releases are committed to this branch; it is created if the repository is empty.">
              <Input value={draft.branch} maxLength={200} onChange={(e) => setDraft({ ...draft, branch: e.target.value })} />
            </Field>
            <Field label="API base URL" help="Optional. The host API for pull requests (Phase 4), e.g. https://git.example.com/api/v1. Leave empty to derive it from the remote URL; set it for hosts under a sub-path.">
              <Input value={draft.apiBaseUrl} maxLength={500} placeholder="derived from the remote URL" onChange={(e) => setDraft({ ...draft, apiBaseUrl: e.target.value })} />
            </Field>
            <Field label="Username" help="Account the token belongs to. Optional for most hosts (GitHub: any value works).">
              <Input value={draft.username} maxLength={128} onChange={(e) => setDraft({ ...draft, username: e.target.value })} />
            </Field>
            <Field label="Token variable" help="Name of the .env variable that holds the access token (IMP_SECRET_…). Leave as IMP_SECRET_ for a public test remote without a token.">
              <Input value={draft.tokenSecretName} maxLength={128} onChange={(e) => setDraft({ ...draft, tokenSecretName: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Client" help="The client whose projects use this repository, or empty for the default target.">
              <Select value={draft.clientId} onChange={(e) => setDraft({ ...draft, clientId: e.target.value })}>
                <option value="">Default (clients without their own target)</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Commit author name">
              <Input value={draft.authorName} maxLength={255} onChange={(e) => setDraft({ ...draft, authorName: e.target.value })} />
            </Field>
            <Field label="Commit author e-mail">
              <Input value={draft.authorEmail} maxLength={255} onChange={(e) => setDraft({ ...draft, authorEmail: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={draft.releaseOnApprove} onChange={(e) => setDraft({ ...draft, releaseOnApprove: e.target.checked })} />
              Release automatically when a project is approved
            </label>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={draft.releaseOnLock} onChange={(e) => setDraft({ ...draft, releaseOnLock: e.target.checked })} />
              Release automatically when a project is locked
            </label>
            <Field label="Notes">
              <Textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            </Field>
            <div className="flex gap-2">
              <Button disabled={busy || !draft.name.trim() || !draft.remoteUrl.trim()} onClick={save}>Save</Button>
              <Button variant="secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
            </div>
          </CardBody>
        </Card>
      )}

      <label className="flex items-center gap-2 text-sm text-foreground">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
      </label>

      {!rows ? <Loading /> : rows.length === 0 ? <Empty>No Git targets yet.</Empty> : (
        <div className="space-y-2">
          {rows.map((t) => (
            <Card key={t.id}>
              <CardBody className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">{t.name}</span>
                  <Pill>{t.host_kind}</Pill>
                  {t.archived_at_UTC && <Pill tone="archived">archived</Pill>}
                  <Pill tone="neutral">{t.client_name ?? "default"}</Pill>
                  {t.token_secret_name && (
                    <Pill tone={t.secret_configured ? "success" : "warning"}>
                      {t.secret_configured ? "token set" : `${t.token_secret_name} not set`}
                    </Pill>
                  )}
                  {t.last_test_ok != null && (
                    <Pill tone={t.last_test_ok ? "success" : "danger"}>{t.last_test_ok ? "test ok" : "test failed"}</Pill>
                  )}
                  <span className="text-sm text-foreground tabnum">{t.release_count} release(s)</span>
                </div>
                <div className="text-sm text-foreground break-all">
                  {t.remote_url} · branch <code>{t.branch}</code>
                  {t.token_secret_name && <> · token in <code>{t.token_secret_name}</code></>}
                </div>
                <div className="text-sm text-foreground">
                  Automatic releases: {[t.release_on_approve && "on approval", t.release_on_lock && "on lock"].filter(Boolean).join(", ") || "off (manual only)"}
                </div>
                {t.last_test_at_UTC && (
                  <div className="text-sm text-foreground">
                    Last test {formatUTCToLocal(t.last_test_at_UTC)}: {t.last_test_message}
                  </div>
                )}
                {t.notes && <div className="text-sm text-foreground whitespace-pre-wrap">{t.notes}</div>}
                <div className="flex flex-wrap gap-2">
                  {!t.archived_at_UTC && (
                    <>
                      <Button disabled={busy} onClick={() => test(t)}>Test connection</Button>
                      <Button disabled={busy} onClick={() => { setDraft(toDraft(t)); setEditing(t.id); }}>Edit</Button>
                      <Button variant="danger" disabled={busy} onClick={() => setArchived(t, true)}>Archive</Button>
                    </>
                  )}
                  {t.archived_at_UTC && <Button disabled={busy} onClick={() => setArchived(t, false)}>Restore</Button>}
                </div>
              </CardBody>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-foreground">{label}</span>
      {children}
      {help && <span className="block text-xs text-foreground">{help}</span>}
    </label>
  );
}
