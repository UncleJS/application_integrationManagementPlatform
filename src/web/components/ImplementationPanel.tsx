// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Flow > Implementation: the workflow that implements this flow in each
// environment (optional execution adapter, n8n). Runs shown here are observed
// in the engine and cached by IMP; IMP never starts them.
import React, { useEffect, useRef, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, LinkButton, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, Select, type PillTone } from "./ui.tsx";
import { formatUTCToLocal } from "./DateTimeInput.tsx";
import { useProjectRole } from "../access.ts";
import { safeHref } from "../safeHref.ts";

interface ImplRow {
  id: number; environment_id: number; environment_code: string; environment_name: string;
  execution_target_id: number; target_name: string; engine_kind: string; target_archived_at_UTC: string | null;
  external_workflow_id: string; external_url: string | null; workflow_name: string | null;
  workflow_active: boolean | null; workflow_updated_at_UTC: string | null;
  linked_UTC: string; linked_by_name: string | null;
  last_sync_at_UTC: string | null; last_sync_ok: boolean | null; last_sync_message: string | null;
  last_execution_id: string | null; last_execution_status: string | null;
  last_execution_started_at_UTC: string | null; last_execution_finished_at_UTC: string | null;
  last_execution_error: string | null; last_execution_url: string | null;
  success_count_7d: number; error_count_7d: number;
}
interface ExecRow {
  id: number; external_execution_id: string; status: string; mode: string | null;
  started_at_UTC: string | null; finished_at_UTC: string | null; error_summary: string | null; url: string | null;
}
interface EnvRow { id: number; code: string; name: string; archived_at_UTC: string | null }
interface TargetOpt { id: number; name: string }
interface WorkflowOpt { id: string; name: string; active: boolean | null }

const STATUS_TONE: Record<string, PillTone> = {
  success: "success", error: "danger", running: "blue", waiting: "warning", canceled: "neutral", unknown: "neutral",
};

function StatusPill({ status }: { status: string | null }): JSX.Element | null {
  if (!status) return null;
  return <Pill tone={STATUS_TONE[status] ?? "neutral"}>{status}</Pill>;
}

const local = (v: string | null) => (v ? formatUTCToLocal(v) : "—");

export function ImplementationPanel({ flowId, projectId }: { flowId: number; projectId: number }): JSX.Element {
  const role = useProjectRole(String(projectId));
  const canManage = role === "integration_manager";
  const canRefresh = role === "integration_manager" || role === "editor";
  const [items, setItems] = useState<ImplRow[] | null>(null);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openRuns, setOpenRuns] = useState<number | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.get<{ enabled: boolean; items: ImplRow[] }>(`/api/v1/flows/${flowId}/implementations`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setItems(r.items); })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    api.get<EnvRow[]>(withPage(`/api/v1/projects/${projectId}/environments`, 1000, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setEnvs(r.filter((e) => e.archived_at_UTC == null)); })
      .catch(() => {});
    return () => ac.abort();
  }, [flowId, projectId, tick]);

  const act = async (fn: () => Promise<string | null>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { setNotice(await fn()); setTick((t) => t + 1); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };

  if (!items) return err ? <ErrorBox>{err}</ErrorBox> : <Loading />;
  const linkedEnvIds = new Set(items.map((i) => i.environment_id));
  const freeEnvs = envs.filter((e) => !linkedEnvIds.has(e.id));

  return (
    <div className="space-y-3">
      <Notice>
        Runs below are <strong>observed in n8n</strong> and refreshed periodically; IMP does not run workflows.
        A successful observed run also sets this flow's "verified working" date.
      </Notice>
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}
      {items.length === 0 && <Empty>No workflow is linked to this flow yet.</Empty>}
      {items.map((i) => (
        <Card key={i.id}>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <Pill>{i.environment_code}</Pill>
              <span>{i.workflow_name ?? i.external_workflow_id}</span>
              {i.workflow_active != null && (
                <Pill tone={i.workflow_active ? "success" : "neutral"}>{i.workflow_active ? "active" : "inactive"}</Pill>
              )}
              {i.target_archived_at_UTC && <Pill tone="archived">target archived</Pill>}
            </div>
          </CardHeader>
          <CardBody className="space-y-2 text-sm text-foreground">
            <div>
              {i.target_name} · workflow <code>{i.external_workflow_id}</code>
              {i.workflow_updated_at_UTC && <> · changed in n8n {local(i.workflow_updated_at_UTC)}</>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span>Last observed run:</span>
              {i.last_execution_id ? (
                <>
                  <StatusPill status={i.last_execution_status} />
                  <span className="tabnum">{local(i.last_execution_started_at_UTC)}</span>
                  {safeHref(i.last_execution_url)
                    ? <a className="underline" href={safeHref(i.last_execution_url)} target="_blank" rel="noopener noreferrer">#{i.last_execution_id}</a>
                    : <span className="tabnum">#{i.last_execution_id}</span>}
                </>
              ) : <span>none yet</span>}
              <span className="tabnum">· last 7 days: {i.success_count_7d} ok, {i.error_count_7d} failed</span>
            </div>
            {i.last_execution_status === "error" && i.last_execution_error && (
              <div className="break-words">Error: {i.last_execution_error}</div>
            )}
            <div>
              Last checked {local(i.last_sync_at_UTC)}
              {i.last_sync_ok === false && <> · <span className="text-danger">{i.last_sync_message}</span></>}
              {" "}· linked {local(i.linked_UTC)}{i.linked_by_name ? ` by ${i.linked_by_name}` : ""}
            </div>
            <div className="flex flex-wrap gap-2">
              {safeHref(i.external_url) && (
                <LinkButton href={safeHref(i.external_url)} target="_blank" rel="noopener noreferrer">Open in n8n</LinkButton>
              )}
              <Button disabled={busy} onClick={() => setOpenRuns(openRuns === i.id ? null : i.id)}>
                {openRuns === i.id ? "Hide runs" : "Show runs"}
              </Button>
              {canRefresh && (
                <Button disabled={busy} onClick={() => act(async () => {
                  const r = await api.post<{ sync: { ok: boolean; message: string } }>(`/api/v1/flow-implementations/${i.id}/refresh`, {});
                  return r.sync.ok ? `Refreshed: ${r.sync.message}.` : `Refresh failed: ${r.sync.message}`;
                })}>Refresh</Button>
              )}
              {canManage && (
                <Button variant="danger" disabled={busy} onClick={() => act(async () => {
                  await api.post(`/api/v1/flow-implementations/${i.id}/archive`, {});
                  return `Unlinked the ${i.environment_code} workflow. Nothing changes in n8n.`;
                })}>Unlink</Button>
              )}
            </div>
            {openRuns === i.id && <RunsList implId={i.id} tick={tick} />}
          </CardBody>
        </Card>
      ))}
      {canManage && (
        freeEnvs.length > 0
          ? <LinkForm flowId={flowId} projectId={projectId} envs={freeEnvs} busy={busy} act={act} />
          : envs.length === 0 && <Notice>Add environments to the project to link workflows per environment.</Notice>
      )}
    </div>
  );
}

function RunsList({ implId, tick }: { implId: number; tick: number }): JSX.Element {
  const [rows, setRows] = useState<ExecRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api.get<ExecRow[]>(withPage(`/api/v1/flow-implementations/${implId}/executions`, 50, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [implId, tick]);
  if (err) return <ErrorBox>{err}</ErrorBox>;
  if (!rows) return <Loading />;
  if (rows.length === 0) return <Empty>No runs observed yet.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm text-foreground">
        <caption className="text-left text-xs">Latest runs observed in n8n</caption>
        <thead><tr><th className="py-1 pr-3">Run</th><th className="pr-3">Status</th><th className="pr-3">Mode</th><th className="pr-3">Started</th><th className="pr-3">Finished</th><th>Error</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-border align-top">
              <td className="py-1 pr-3 tabnum">
                {safeHref(r.url) ? <a className="underline" href={safeHref(r.url)} target="_blank" rel="noopener noreferrer">#{r.external_execution_id}</a> : `#${r.external_execution_id}`}
              </td>
              <td className="pr-3"><StatusPill status={r.status} /></td>
              <td className="pr-3">{r.mode ?? "—"}</td>
              <td className="pr-3 tabnum whitespace-nowrap">{local(r.started_at_UTC)}</td>
              <td className="pr-3 tabnum whitespace-nowrap">{local(r.finished_at_UTC)}</td>
              <td className="break-words">{r.error_summary ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LinkForm({ flowId, projectId, envs, busy, act }: {
  flowId: number; projectId: number; envs: EnvRow[]; busy: boolean;
  act: (fn: () => Promise<string | null>) => Promise<void>;
}): JSX.Element {
  const [targets, setTargets] = useState<TargetOpt[] | null>(null);
  const [envId, setEnvId] = useState(String(envs[0]?.id ?? ""));
  const [targetId, setTargetId] = useState("");
  const [search, setSearch] = useState("");
  const [workflows, setWorkflows] = useState<WorkflowOpt[] | null>(null);
  const [wfErr, setWfErr] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.get<TargetOpt[]>(`/api/v1/projects/${projectId}/execution-targets`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) { setTargets(r); if (r[0]) setTargetId(String(r[0].id)); } })
      .catch((e) => { if (!isAbortError(e)) setTargets([]); });
    return () => ac.abort();
  }, [projectId]);

  useEffect(() => { if (!envs.some((e) => String(e.id) === envId)) setEnvId(String(envs[0]?.id ?? "")); }, [envs, envId]);

  // Only the latest search may write results: a new search, a target change
  // or unmount aborts the one in flight, and a stale answer is ignored.
  const searchSeq = useRef(0);
  const searchAc = useRef<AbortController | null>(null);
  const cancelSearch = () => { searchSeq.current += 1; searchAc.current?.abort(); searchAc.current = null; };
  useEffect(() => cancelSearch, []);

  // Search reads a few pages of the engine's workflows at a time; "More"
  // continues from where the last search stopped.
  const find = async (more = false) => {
    cancelSearch();
    const seq = searchSeq.current;
    const ac = new AbortController();
    searchAc.current = ac;
    setWfErr(null);
    if (!more) { setWorkflows(null); setWorkflowId(""); setNextCursor(null); }
    try {
      const cursor = more && nextCursor ? `&cursor=${encodeURIComponent(nextCursor)}` : "";
      const r = await api.get<{ items: WorkflowOpt[]; nextCursor: string | null }>(
        `/api/v1/projects/${projectId}/execution-targets/${targetId}/workflows?search=${encodeURIComponent(search)}${cursor}`,
        { signal: ac.signal });
      if (seq !== searchSeq.current) return;
      const all = more ? [...(workflows ?? []), ...r.items.filter((w) => !(workflows ?? []).some((x) => x.id === w.id))] : r.items;
      setWorkflows(all);
      setNextCursor(r.nextCursor);
      if (!more && r.items[0]) setWorkflowId(r.items[0].id);
      if (more && !workflowId && all[0]) setWorkflowId(all[0].id);
    } catch (e) {
      if (seq === searchSeq.current && !isAbortError(e)) setWfErr(errorMessage(e));
    } finally {
      if (searchAc.current === ac) searchAc.current = null;
    }
  };

  if (!targets) return <Loading />;
  if (targets.length === 0) {
    return <Notice>No execution target is available to this project. A platform admin adds them under Admin › Execution targets.</Notice>;
  }
  return (
    <Card>
      <CardHeader>Link a workflow</CardHeader>
      <CardBody className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs text-foreground">Environment</span>
            <Select value={envId} onChange={(e) => setEnvId(e.target.value)}>
              {envs.map((e) => <option key={e.id} value={e.id}>{e.code} · {e.name}</option>)}
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-foreground">Execution target</span>
            <Select value={targetId} onChange={(e) => { cancelSearch(); setTargetId(e.target.value); setWorkflows(null); setWorkflowId(""); setNextCursor(null); setWfErr(null); }}>
              {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block flex-1 space-y-1">
            <span className="text-xs text-foreground">Find workflow (name or id)</span>
            <Input value={search} maxLength={255} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }} />
          </label>
          <Button disabled={busy || !targetId} onClick={() => find()}>Search</Button>
          {workflows && nextCursor && <Button disabled={busy} onClick={() => find(true)}>Search more</Button>}
        </div>
        {wfErr && <ErrorBox>{wfErr}</ErrorBox>}
        {workflows && (workflows.length === 0 ? <Empty>No matching workflow found{nextCursor ? " yet; use Search more to look further" : ""}.</Empty> : (
          <label className="block space-y-1">
            <span className="text-xs text-foreground">Workflow</span>
            <Select value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>{w.name} ({w.id}){w.active === false ? " · inactive" : ""}</option>
              ))}
            </Select>
          </label>
        ))}
        <Button disabled={busy || !workflowId || !envId} onClick={() => act(async () => {
          const r = await api.post<{ environment_code: string; sync: { ok: boolean; message: string } }>(
            `/api/v1/flows/${flowId}/implementations`,
            { environmentId: Number(envId), executionTargetId: Number(targetId), externalWorkflowId: workflowId });
          return `Linked for ${r.environment_code}. ${r.sync.ok ? `Sync: ${r.sync.message}.` : `First sync failed: ${r.sync.message}`}`;
        })}>Link workflow</Button>
      </CardBody>
    </Card>
  );
}
