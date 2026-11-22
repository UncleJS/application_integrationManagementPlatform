// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { Tabs } from "../components/Tabs.tsx";
import type { CompletenessReport, Finding, FlowCompleteness } from "../../validate/completeness.ts";

export function Completeness(): JSX.Element {
  const { projectId } = useParams();
  const [report, setReport] = useState<CompletenessReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true); setErr(null);
    try { setReport(await api.post<CompletenessReport>(`/api/v1/projects/${projectId}/completeness`)); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <ScreenHeader title="Completeness" description="Checks the design for missing fields and links, plus per-flow checks: links, credentials, firewall rules and RACI."
        actions={<Button onClick={run} disabled={busy}>{busy ? "Checking…" : "Check completeness"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {report && (
        <Tabs ariaLabel="Completeness results" tabs={[
          { key: "status", label: "Status", badge: report.findings.length, content: (
              <Card>
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <span>Status:</span>
                    {report.status === "complete" && <Pill tone="success">complete</Pill>}
                    {report.status === "warnings" && <Pill tone="warning">warnings</Pill>}
                    {report.status === "incomplete" && <Pill tone="danger">incomplete</Pill>}
                    <span className="ml-2 text-sm text-foreground">
                      errors: <b className="tabnum">{report.counts.errors}</b> · warnings: <b className="tabnum">{report.counts.warnings}</b>
                    </span>
                  </div>
                </CardHeader>
                <CardBody>
                  {report.findings.length === 0 ? (
                    <div className="text-foreground">No findings — the design is complete.</div>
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
          { key: "flows", label: "Per flow", badge: report.flows.length, content: (
              <Card>
                <CardHeader>Per-flow completeness</CardHeader>
                <CardBody>
                  <ul className="zebra space-y-1">
                    {report.flows.map((f: FlowCompleteness) => (
                      <li key={f.flowId} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm">
                        <Pill tone={f.complete ? "success" : "danger"}>{f.complete ? "Complete" : "Incomplete"}</Pill>
                        <span className="tabnum text-foreground">{f.flowStableId}</span>
                        {!f.complete && <span className="text-foreground">— {f.reasons.join("; ")}</span>}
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
