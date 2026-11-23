// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin: execution targets, the engine instances (n8n) that flows can
// be linked to. Only the NAME of the environment variable holding the API key
// is stored; the key itself lives in the app's .env file.
import React, { useEffect, useState } from "react";
import { api, errorMessage, isAbortError } from "../../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader, Select, Textarea } from "../../components/ui.tsx";
import { formatUTCToLocal } from "../../components/DateTimeInput.tsx";
import { usePlatformSettings } from "../../platformSettings.ts";

interface TargetRow {
  id: number; name: string; engine_kind: string; base_url: string; api_key_secret_name: string;
  client_id: number | null; client_name: string | null; notes: string | null; deploy_env_code: string | null;
  last_test_at_UTC: string | null; last_test_ok: boolean | null; last_test_message: string | null;
  archived_at_UTC: string | null; link_count: number; secret_configured: boolean;
}
interface ClientOpt { id: number; name: string; code: string }
interface Draft { name: string; baseUrl: string; apiKeySecretName: string; clientId: string; deployEnvCode: string; notes: string }

const EMPTY: Draft = { name: "", baseUrl: "", apiKeySecretName: "IMP_SECRET_", clientId: "", deployEnvCode: "", notes: "" };

function toDraft(t: TargetRow): Draft {
  return { name: t.name, baseUrl: t.base_url, apiKeySecretName: t.api_key_secret_name, clientId: t.client_id ? String(t.client_id) : "", deployEnvCode: t.deploy_env_code ?? "", notes: t.notes ?? "" };
}

export function ExecutionTargets(): JSX.Element {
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
    api.get<TargetRow[]>(`/api/v1/admin/execution-targets${showArchived ? "?includeArchived=true" : ""}`, { signal: ac.signal })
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
      name: draft.name, baseUrl: draft.baseUrl, apiKeySecretName: draft.apiKeySecretName.trim(),
      clientId: draft.clientId ? Number(draft.clientId) : null, deployEnvCode: draft.deployEnvCode.trim() || null, notes: draft.notes.trim() || null,
    };
    if (editing === "new") await api.post("/api/v1/admin/execution-targets", body);
    else await api.patch(`/api/v1/admin/execution-targets/${editing}`, body);
    setEditing(null);
    return "Saved. Use Test connection to check the URL and API key.";
  });

  const test = (t: TargetRow) => run(async () => {
    const r = await api.post<{ ok: boolean; message: string }>(`/api/v1/admin/execution-targets/${t.id}/test`, {});
    return `${t.name}: ${r.ok ? "connected" : "failed"}: ${r.message}`;
  });

  const setArchived = (t: TargetRow, archive: boolean) => run(async () => {
    await api.post(`/api/v1/admin/execution-targets/${t.id}/${archive ? "archive" : "restore"}`, {});
    return archive ? `${t.name} archived; its linked workflows stop syncing.` : `${t.name} restored.`;
  });

  return (
    <div className="space-y-3">
      <ScreenHeader title="Execution targets"
        description="Engine instances (n8n) that flows can be linked to, usually one per environment."
        actions={<Button disabled={busy} onClick={() => { setDraft(EMPTY); setEditing("new"); }}>New target</Button>} />
      {settings && !settings.executionAdapterEnabled && (
        <Notice>The execution adapter is switched off (Admin › Settings). You can prepare targets now; nobody sees them until it is on.</Notice>
      )}
      <Notice>
        IMP does not store API keys. Put the key in the app's .env file as an environment variable whose name
        starts with IMP_SECRET_ (for example IMP_SECRET_N8N_DEV), restart the app, and enter that name here.
      </Notice>
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}

      {editing != null && (
        <Card>
          <CardHeader>{editing === "new" ? "New execution target" : "Edit execution target"}</CardHeader>
          <CardBody className="space-y-3">
            <Field label="Name" help="e.g. n8n DEV">
              <Input value={draft.name} maxLength={255} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Base URL" help="The n8n address as browsers reach it, e.g. https://n8n-dev.example.com (no trailing /api).">
              <Input value={draft.baseUrl} maxLength={500} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
            </Field>
            <Field label="API key variable" help="Name of the .env variable that holds the n8n API key (IMP_SECRET_…).">
              <Input value={draft.apiKeySecretName} maxLength={128} onChange={(e) => setDraft({ ...draft, apiKeySecretName: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Client" help="Restrict to one client's projects, or leave empty for every project.">
              <Select value={draft.clientId} onChange={(e) => setDraft({ ...draft, clientId: e.target.value })}>
                <option value="">All clients</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Deploy environment" help="Optional environment code (DEV, TEST, STG, PROD). The first deploy of a flow to this environment goes to this target; later deploys follow the linked workflow. One active target per client and code.">
              <Input value={draft.deployEnvCode} maxLength={16} placeholder="e.g. DEV" onChange={(e) => setDraft({ ...draft, deployEnvCode: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Notes">
              <Textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            </Field>
            <div className="flex gap-2">
              <Button disabled={busy || !draft.name.trim() || !draft.baseUrl.trim()} onClick={save}>Save</Button>
              <Button variant="secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
            </div>
          </CardBody>
        </Card>
      )}

      <label className="flex items-center gap-2 text-sm text-foreground">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
      </label>

      {!rows ? <Loading /> : rows.length === 0 ? <Empty>No execution targets yet.</Empty> : (
        <div className="space-y-2">
          {rows.map((t) => (
            <Card key={t.id}>
              <CardBody className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">{t.name}</span>
                  <Pill>{t.engine_kind}</Pill>
                  {t.archived_at_UTC && <Pill tone="archived">archived</Pill>}
                  {t.client_name && <Pill tone="neutral">{t.client_name}</Pill>}
                  {t.deploy_env_code && <Pill tone="neutral">deploys {t.deploy_env_code}</Pill>}
                  <Pill tone={t.secret_configured ? "success" : "warning"}>
                    {t.secret_configured ? "key set" : `${t.api_key_secret_name} not set`}
                  </Pill>
                  {t.last_test_ok != null && (
                    <Pill tone={t.last_test_ok ? "success" : "danger"}>{t.last_test_ok ? "test ok" : "test failed"}</Pill>
                  )}
                  <span className="text-sm text-foreground tabnum">{t.link_count} linked workflow(s)</span>
                </div>
                <div className="text-sm text-foreground break-all">{t.base_url} · key in <code>{t.api_key_secret_name}</code></div>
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
