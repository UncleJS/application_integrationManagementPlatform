// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { Tabs } from "../components/Tabs.tsx";
import type { ReadinessReport, Finding } from "../../validate/readiness.ts";

type FlowReadiness = ReadinessReport["flows"][number];

export function Validate(): JSX.Element {
  const { projectId } = useParams();
  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true); setErr(null);
    try { setReport(await api.post<ReadinessReport>(`/api/v1/projects/${projectId}/validate`)); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <ScreenHeader title="Validate readiness" description="Checks every required field and link, plus per-flow readiness gates."
        actions={<Button onClick={run} disabled={busy}>{busy ? "Running…" : "Run check"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {report && (
        <Tabs ariaLabel="Validation results" tabs={[
          { key: "status", label: "Status", badge: report.findings.length, content: (
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <span>Status:</span>
                    {report.status === "ready" && <Pill tone="success">ready</Pill>}
                    {report.status === "warnings" && <Pill tone="warning">warnings</Pill>}
                    {report.status === "blocked" && <Pill tone="danger">blocked</Pill>}
                    <span className="ml-2 text-sm text-foreground">
                      errors: <b className="tabnum">{report.counts.errors}</b> · warnings: <b className="tabnum">{report.counts.warnings}</b>
                    </span>
                  </div>
                </CardHeader>
                <CardBody>
                  {report.findings.length === 0 ? (
                    <div className="text-foreground">No findings — project looks good.</div>
                  ) : (
                    <ul className="zebra space-y-1">
                      {report.findings.map((f: Finding, i: number) => (
                        <li key={`${f.rule}:${f.entityId ?? "_"}:${i}`} className="flex items-start gap-2 rounded-md px-2 py-1 text-sm">
                          <Pill tone={f.severity === "error" ? "danger" : "warning"}>{f.severity}</Pill>
                          <span className="text-foreground">
                            <code className="text-foreground/90">{f.rule}</code> — {f.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardBody>
              </Card>
          ) },
          { key: "flows", label: "Per-flow readiness", badge: report.flows.length, content: (
              <Card>
                <CardHeader>Per-flow readiness</CardHeader>
                <CardBody>
                  <ul className="zebra space-y-1">
                    {report.flows.map((f: FlowReadiness) => (
                      <li key={f.flowId} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm">
                        <Pill tone={f.ready ? "success" : "danger"}>{f.ready ? "ready" : "blocked"}</Pill>
                        <span className="tabnum text-foreground">{f.flowStableId}</span>
                        {!f.ready && <span className="text-foreground">— {f.reasons.join("; ")}</span>}
                      </li>
                    ))}
                  </ul>
                </CardBody>
              </Card>
          ) },
        ]} />
      )}
    </div>
  );
}
