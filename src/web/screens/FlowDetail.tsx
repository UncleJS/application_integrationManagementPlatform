// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useId, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { usePagedList, PAGE_LIMIT } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import { FlowLinksPanel } from "../components/FlowLinksPanel.tsx";
import { RaciPanel } from "../components/RaciPanel.tsx";
import { Tabs, useTab } from "../components/Tabs.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { useCanWriteProject } from "../access.ts";
import { useBackToList } from "../listNav.ts";
import { flowFields } from "./Flows.tsx";
import type { PreflightReport, PreflightConnectionReport } from "../../engine/preflight.ts";

interface FlowRow {
  id: number;
  stable_id?: string;
  name?: string;
  trigger_type?: string;
  trigger_cron?: string | null;
  project_id?: number;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

interface FlowRunRow {
  id: number;
  job_id?: number;
  status: "succeeded" | "partial" | "failed" | "running" | "queued" | "cancelled" | string;
  trigger_source?: string;
  records_total?: number;
  records_succeeded?: number;
  records_failed?: number;
  records_skipped?: number;
  started_at_UTC?: string | null;
  finished_at_UTC?: string | null;
  [k: string]: unknown;
}

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 60000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isActive = (status: string) => status === "running" || status === "queued";

// "host (ip)", whichever parts are set; "?" when neither is.
function hostIp(host: string | null | undefined, ip: string | null | undefined): string {
  if (host && ip) return `${host} (${ip})`;
  return host || ip || "?";
}

export function FlowDetail(): JSX.Element {
  const { flowId, projectId: routeProjectId } = useParams();
  const envId = useId();
  const [flow, setFlow] = useState<FlowRow | null>(null);
  const [flowErr, setFlowErr] = useState<string | null>(null);
  const runsUrl = flowId ? `/api/v1/flows/${flowId}/runs` : null;
  const runs = usePagedList<FlowRunRow>(runsUrl);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [env, setEnv] = useState("DEV");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setTab] = useTab();
  // Bumped whenever the flow changes or the screen unmounts; a running poll
  // loop stops as soon as its token is stale.
  const pollToken = useRef(0);
  // The route is nested under the project; fall back to the loaded flow.
  const projectId = routeProjectId ?? (flow?.project_id != null ? String(flow.project_id) : undefined);
  const canWrite = useCanWriteProject(projectId);
  const backToList = useBackToList(projectId ? `/projects/${projectId}/flows` : "/");

  useEffect(() => {
    const ac = new AbortController();
    const token = ++pollToken.current;
    setFlow(null); setFlowErr(null); setErr(null); setNotice(null); setPreflight(null); setBusy(null);
    api.get<FlowRow>(`/api/v1/flows/${flowId}`, { signal: ac.signal })
      .then((f) => { if (!ac.signal.aborted) { setFlow(f); setFlowErr(null); } })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setFlowErr(errorMessage(e)); });
    return () => { ac.abort(); if (pollToken.current === token) pollToken.current++; };
  }, [flowId]);

  async function runNow() {
    if (!runsUrl) return;
    const token = ++pollToken.current;
    const live = () => pollToken.current === token;
    setBusy("run"); setErr(null); setNotice(null);
    try {
      const out = await api.post<{ jobId: number; queued?: boolean; run?: FlowRunRow }>(
        `/api/v1/flows/${flowId}/run?env=${encodeURIComponent(env)}`,
      );
      if (!live()) return;
      runs.setOffset(0);
      if (out.run) { runs.reload(); setNotice(`Run #${out.run.id} finished: ${out.run.status}.`); return; }
      setNotice(`Queued job #${out.jobId}; waiting for the worker to pick it up…`);
      const deadline = Date.now() + POLL_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        if (!live()) return;
        let latest: FlowRunRow[];
        try { latest = await api.get<FlowRunRow[]>(withPage(runsUrl, PAGE_LIMIT, 0)); }
        catch (e) { if (live()) setErr(errorMessage(e)); return; }
        if (!live()) return;
        runs.setRows(latest);
        const mine = latest.find((r) => r.job_id === out.jobId);
        if (mine && !isActive(mine.status)) {
          setNotice(`Run #${mine.id} (job #${out.jobId}) finished: ${mine.status}.`);
          return;
        }
        if (mine) setNotice(`Run #${mine.id} (job #${out.jobId}) is ${mine.status}…`);
      }
      if (live()) setNotice(`Job #${out.jobId} is still queued or running after ${POLL_TIMEOUT_MS / 1000}s. Refresh later to see the result.`);
    } catch (e) { if (live()) setErr(errorMessage(e)); }
    finally { if (live()) setBusy(null); }
  }
  async function runPreflight() {
    const token = pollToken.current;
    setBusy("preflight"); setErr(null);
    try {
      const r = await api.post<PreflightReport>(`/api/v1/flows/${flowId}/preflight?env=${encodeURIComponent(env)}`);
      if (pollToken.current === token) { setPreflight(r); setTab("preflight"); }
    }
    catch (e) { if (pollToken.current === token) setErr(errorMessage(e)); }
    finally { if (pollToken.current === token) setBusy(null); }
  }

  if (flowErr) return <ErrorBox>{flowErr}</ErrorBox>;
  if (!flow) return <Loading />;
  return (
    <div className="space-y-3">
      <ScreenHeader title={`${flow.stable_id} ${flow.name}`} description="Steps, trigger and ownership of this flow." subtitle={`trigger=${flow.trigger_type}${flow.trigger_cron ? ` cron=${flow.trigger_cron}` : ""}`}
        actions={(
          <div className="flex items-center gap-2">
            <label htmlFor={envId} className="text-sm text-foreground">Environment</label>
            <select id={envId} className="rounded-md border border-border bg-elevated px-2 py-1 text-sm text-foreground"
              value={env} onChange={(e) => setEnv(e.target.value)}>
              {["DEV","TEST","STG","PROD"].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <Button variant="secondary" onClick={runPreflight} disabled={busy != null}>{busy === "preflight" ? "Checking…" : "Preflight"}</Button>
            <Button onClick={runNow} disabled={busy != null}>{busy === "run" ? "Running…" : "Run now"}</Button>
            <Button variant="primary" onClick={backToList}>Close</Button>
          </div>
        )} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      <Tabs ariaLabel="Flow sections" tabs={[
        { key: "details", label: "Details", content: (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <span>Details</span>
                {flow.stable_id && <Pill>{flow.stable_id}</Pill>}
                <span className="text-secondary tabnum">#{flow.id}</span>
              </div>
            </CardHeader>
            <CardBody>
              {flow.archived_at_UTC != null ? (
                <Notice>This flow is archived. Restore it from the flows list to edit it.</Notice>
              ) : canWrite ? (
                <EntityForm
                  key={flow.id}
                  fields={flowFields}
                  context={{ projectId }}
                  initial={rowToFormValues(flow, flowFields)}
                  submitLabel="Save changes"
                  onSubmit={async (vals) => {
                    await api.patch(`/api/v1/flows/${flow.id}`, vals as any);
                    backToList();
                  }}
                />
              ) : (
                <FlowDetailsReadOnly flow={flow} />
              )}
            </CardBody>
          </Card>
        ) },
        { key: "links", label: "Mappings & connections", hidden: !(flowId && flow.project_id != null), content: flowId && flow.project_id != null && (
          <FlowLinksPanel flowId={flowId} projectId={Number(flow.project_id)} onChanged={() => setPreflight(null)} />
        ) },
        { key: "raci", label: "RACI", hidden: !(flowId && flow.project_id != null), content: flowId && flow.project_id != null && (
          <RaciPanel variant="card" projectId={String(flow.project_id)} workItemType="flow" workItemId={Number(flowId)}
            label={flow.name} onChanged={() => setPreflight(null)} />
        ) },
        { key: "preflight", label: "Preflight", hidden: !preflight, content: preflight && (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <span>Preflight</span>
                <Pill tone={preflight.status === "ok" ? "success" : preflight.status === "warning" ? "warning" : "danger"}>{preflight.status}</Pill>
              </div>
            </CardHeader>
            <CardBody className="space-y-2 text-sm">
              <div className="text-foreground">Source: <code>{preflight.sourceEndpointStableId}</code> · Dest: <code>{preflight.destEndpointStableId}</code></div>
              <div className="text-foreground">Source connector: {preflight.sourceConnectorCheck?.mechanism} {preflight.sourceConnectorCheck?.ok ? "ok" : "FAIL"}</div>
              <div className="text-foreground">Dest connector: {preflight.destConnectorCheck?.mechanism} {preflight.destConnectorCheck?.ok ? "ok" : "FAIL"}</div>
              <div>
                <div className="font-semibold text-foreground">Connections / hops / responsible people:</div>
                <ul className="ml-4 list-disc">
                  {preflight.connections.map((c: PreflightConnectionReport) => (
                    <li key={c.connectionStableId} className="text-foreground">
                      <code>{c.connectionStableId}</code> ({c.direction}) — {hostIp(c.sourceHost, c.sourceIp)} → {hostIp(c.destHost, c.destIp)} : {c.ports ?? "?"}
                      <ul className="ml-4 list-square">
                        {c.firewallRules.map((r) => (
                          <li key={`${c.connectionStableId}:fw:${r.stableId}`} className="text-foreground">FW <code>{r.stableId}</code> — {r.status}</li>
                        ))}
                        {c.pathIntermediaries.map((pi) => (
                          <li key={`${c.connectionStableId}:pi:${pi.component}:${pi.host ?? ""}`} className="text-foreground">via {pi.component} {pi.host ?? ""}</li>
                        ))}
                        <li key={`${c.connectionStableId}:cred`} className="text-foreground">credential: {c.credentialPresence.envVarName ?? "(none)"} — {c.credentialPresence.present ? "present" : "MISSING"}</li>
                        {c.people.map((p) => (
                          <li key={`${c.connectionStableId}:person:${p.fullName}:${p.side}:${p.responsibility}`} className="text-foreground">person: {p.fullName} ({p.responsibility}/{p.side}) — {p.notes ?? ""}</li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </div>
              {preflight.warnings.length > 0 && (
                <div className="text-foreground"><b>Warnings:</b> {preflight.warnings.join("; ")}</div>
              )}
              {preflight.errors.length > 0 && (
                <div className="text-foreground"><b>Errors:</b> {preflight.errors.join("; ")}</div>
              )}
            </CardBody>
          </Card>
        ) },
        { key: "runs", label: "Recent runs", content: (
          <Card>
            <CardHeader>Recent runs</CardHeader>
            <CardBody className="space-y-3">
              {runs.err && <ErrorBox>{runs.err}</ErrorBox>}
              {runs.rows == null ? (runs.err ? null : <Loading />) : (
              <EntityTable
                rows={runs.rows}
                columns={[
                  { key: "id", label: "Run", className: "tabnum" },
                  { key: "status", label: "Status", render: (r) => (
                    <Pill tone={r.status === "succeeded" ? "success" : r.status === "partial" ? "warning" : r.status === "failed" ? "danger" : "neutral"}>{r.status}</Pill>
                  ) },
                  { key: "trigger_source", label: "Trigger" },
                  { key: "records_total", label: "Total", className: "tabnum" },
                  { key: "records_succeeded", label: "OK", className: "tabnum" },
                  { key: "records_failed", label: "Fail", className: "tabnum" },
                  { key: "records_skipped", label: "Skip", className: "tabnum" },
                  { key: "started_at_UTC", label: "Started", className: "tabnum" },
                  { key: "finished_at_UTC", label: "Finished", className: "tabnum" },
                ]}
                showArchived={false}
                emptyText="No runs yet for this flow."
              />
              )}
              <Pager offset={runs.offset} limit={runs.limit} count={runs.rows?.length ?? 0} loading={runs.loading} onChange={runs.setOffset} />
            </CardBody>
          </Card>
        ) },
      ]} />
    </div>
  );
}

// Read-only view of the form fields for users who cannot edit the flow.
function FlowDetailsReadOnly({ flow }: { flow: FlowRow }): JSX.Element {
  const values = rowToFormValues(flow, flowFields);
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-2">
      {flowFields.map((f) => {
        const v = values[f.key];
        const text = v == null || v === "" ? "—" : String(v);
        return (
          <div key={f.key} className="min-w-0">
            <dt className="text-secondary">{f.label}</dt>
            <dd className="whitespace-pre-wrap break-words text-foreground">{text}</dd>
          </div>
        );
      })}
    </dl>
  );
}
