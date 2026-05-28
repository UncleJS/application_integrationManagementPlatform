import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import type { PreflightReport, PreflightConnectionReport } from "../../engine/preflight.ts";

interface FlowRow {
  id: number;
  stable_id?: string;
  name?: string;
  trigger_type?: string;
  trigger_cron?: string | null;
  [k: string]: unknown;
}

interface FlowRunRow {
  id: number;
  status: "succeeded" | "partial" | "failed" | "running" | "queued" | string;
  trigger_source?: string;
  records_total?: number;
  records_succeeded?: number;
  records_failed?: number;
  records_skipped?: number;
  started_at_UTC?: string | null;
  finished_at_UTC?: string | null;
  [k: string]: unknown;
}

export function FlowDetail(): JSX.Element {
  const { projectId, flowId } = useParams();
  const [flow, setFlow] = useState<FlowRow | null>(null);
  const [runs, setRuns] = useState<FlowRunRow[]>([]);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [env, setEnv] = useState("DEV");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    setErr(null);
    try {
      setFlow(await api.get<FlowRow>(`/api/v1/flows/${flowId}`));
      setRuns(await api.get<FlowRunRow[]>(`/api/v1/flows/${flowId}/runs`));
    } catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, [flowId]);

  async function runNow() {
    setBusy("run"); setErr(null);
    try {
      const out = await api.post<{ jobId: number; run: FlowRunRow }>(`/api/v1/flows/${flowId}/run?env=${encodeURIComponent(env)}&inline=true`);
      setRuns([out.run, ...runs]);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }
  async function runPreflight() {
    setBusy("preflight"); setErr(null);
    try { setPreflight(await api.post<PreflightReport>(`/api/v1/flows/${flowId}/preflight?env=${encodeURIComponent(env)}`)); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }

  if (!flow) return <div className="text-foreground">Loading…</div>;
  return (
    <div className="space-y-3">
      <ScreenHeader title={`${flow.stable_id} ${flow.name}`} subtitle={`trigger=${flow.trigger_type}${flow.trigger_cron ? ` cron=${flow.trigger_cron}` : ""}`}
        actions={(
          <div className="flex items-center gap-2">
            <select className="rounded-md border border-border bg-elevated px-2 py-1 text-sm text-foreground"
              value={env} onChange={(e) => setEnv(e.target.value)}>
              {["DEV","TEST","STG","PROD"].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <Button variant="secondary" onClick={runPreflight} disabled={busy != null}>Preflight</Button>
            <Button onClick={runNow} disabled={busy != null}>Run now</Button>
          </div>
        )} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {preflight && (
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
                    <code>{c.connectionStableId}</code> ({c.direction}) — {c.sourceHost ?? "?"} → {c.destHost ?? "?"} : {c.ports ?? "?"}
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
      )}
      <Card>
        <CardHeader>Recent runs</CardHeader>
        <CardBody>
          <EntityTable
            rows={runs}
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
              { key: "started_at_UTC", label: "Started" },
              { key: "finished_at_UTC", label: "Finished" },
            ]}
            showArchived={false}
            emptyText="No runs yet for this flow."
          />
        </CardBody>
      </Card>
    </div>
  );
}
