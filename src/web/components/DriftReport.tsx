// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Drift check results (Phase 3), shared by Flow › Drift and Project › Drift:
// does each linked workflow still match the project's latest design release?
// Loads GET <base> and runs POST <base>/check (editors).
import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Button, Card, CardBody, Empty, ErrorBox, Loading, Notice, Pill, type PillTone } from "./ui.tsx";
import { formatUTCToLocal } from "./DateTimeInput.tsx";
import { useProjectRole } from "../access.ts";
import { safeHref } from "../safeHref.ts";

export type DriftItemStatus = "in_sync" | "drift" | "error" | "no_release" | "unchecked";
interface Finding { severity: "error" | "warning" | "info"; rule: string; message: string; entityRef: string | null; nodeName: string | null }
interface DriftItem {
  implementation_id: number; flow_id: number; flow_stable_id: string; flow_name: string; environment: string;
  workflow_id: string; workflow_name: string | null; workflow_url: string | null; status: DriftItemStatus;
  error_count: number; warning_count: number; info_count: number; findings: Finding[]; message: string | null;
  release_version: number | null; stale: boolean; checked_at_UTC: string | null; checked_via: string | null; checked_by_name: string | null;
}
interface DriftResponse {
  enabled: boolean; checked?: number;
  release: { id: number; version: number; tag: string; released_UTC: string } | null;
  status: DriftItemStatus | null; counts: { error: number; warning: number; info: number } | null; items: DriftItem[];
}

export const STATUS_LABEL: Record<DriftItemStatus, string> = {
  in_sync: "in sync", drift: "drift", error: "check failed", no_release: "no release", unchecked: "not checked",
};
export const STATUS_TONE: Record<DriftItemStatus, PillTone> = {
  in_sync: "success", drift: "danger", error: "warning", no_release: "neutral", unchecked: "neutral",
};
const SEV_TONE: Record<Finding["severity"], PillTone> = { error: "danger", warning: "warning", info: "neutral" };
const VIA_LABEL: Record<string, string> = { sync: "after sync", manual: "Check now", ci: "CI", release: "after release" };

export function DriftReport({ base, projectId, showFlow }: {
  /** e.g. /api/v1/flows/12/drift or /api/v1/projects/3/drift */
  base: string; projectId: string; showFlow: boolean;
}): JSX.Element {
  const role = useProjectRole(projectId);
  const canCheck = role === "editor" || role === "integration_manager";
  const [data, setData] = useState<DriftResponse | null>(null);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());

  useEffect(() => {
    const ac = new AbortController();
    api.get<DriftResponse>(base, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) { setData(r); setErr(null); } })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [base, tick]);

  const check = async () => {
    setBusy(true); setErr(null); setNotice(null);
    try {
      const r = await api.post<DriftResponse>(`${base}/check`, {});
      setData(r);
      setNotice(`Checked ${r.checked ?? 0} link(s) against ${r.release ? `release ${r.release.tag}` : "the latest release"}.`);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); setTick((t) => t + 1); }
  };

  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  if (!data) return err ? <ErrorBox>{err}</ErrorBox> : <Loading />;
  if (!data.enabled) {
    return (
      <Notice>
        The drift check needs both optional adapters: the execution adapter (n8n) and Git publishing. A platform admin
        can switch them on under Admin › Settings.
      </Notice>
    );
  }

  return (
    <div className="space-y-3">
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card>
        <CardBody className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            {data.status && <Pill tone={STATUS_TONE[data.status]}>{STATUS_LABEL[data.status]}</Pill>}
            {data.release
              ? <span>Compared with design release <span className="font-semibold tabnum">{data.release.tag}</span> ({formatUTCToLocal(data.release.released_UTC)})</span>
              : <span>No design release yet: release the design (Project › Releases) to compare it with the workflows.</span>}
            {data.counts && (
              <span className="tabnum">· {data.counts.error} error(s), {data.counts.warning} warning(s), {data.counts.info} note(s)</span>
            )}
          </div>
          {canCheck && <Button disabled={busy} onClick={check}>{busy ? "Checking…" : "Check now"}</Button>}
        </CardBody>
      </Card>

      {data.items.length === 0 ? (
        <Empty>No linked workflows. Link a workflow on a flow's Implementation tab first.</Empty>
      ) : (
        <div className="space-y-2">
          {data.items.map((i) => {
            const expanded = open.has(i.implementation_id) || !showFlow;
            return (
              <Card key={i.implementation_id}>
                <CardBody className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                    {showFlow && (
                      <Link className="font-semibold underline" to={`/projects/${projectId}/flows/${i.flow_id}`}>
                        {i.flow_stable_id} {i.flow_name}
                      </Link>
                    )}
                    <Pill tone="neutral">{i.environment}</Pill>
                    <Pill tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Pill>
                    {i.stale && <Pill tone="warning">older release v{i.release_version}</Pill>}
                    <span className="tabnum">{i.error_count} error(s), {i.warning_count} warning(s), {i.info_count} note(s)</span>
                  </div>
                  <div className="text-sm text-foreground break-all">
                    Workflow {safeHref(i.workflow_url)
                      ? <a className="underline" href={safeHref(i.workflow_url)} target="_blank" rel="noreferrer">{i.workflow_name ?? i.workflow_id}</a>
                      : (i.workflow_name ?? i.workflow_id)}
                    {i.checked_at_UTC && (
                      <> · checked {formatUTCToLocal(i.checked_at_UTC)}{i.checked_via ? ` (${VIA_LABEL[i.checked_via] ?? i.checked_via}` : ""}
                        {i.checked_by_name ? ` by ${i.checked_by_name}` : ""}{i.checked_via ? ")" : ""}</>
                    )}
                  </div>
                  {i.message && <div className="text-sm text-foreground">{i.message}</div>}
                  {showFlow && i.findings.length > 0 && (
                    <Button variant="secondary" onClick={() => toggle(i.implementation_id)}>
                      {expanded ? "Hide findings" : `Show ${i.findings.length} finding(s)`}
                    </Button>
                  )}
                  {expanded && i.findings.length > 0 && (
                    <ul className="space-y-1">
                      {i.findings.map((f, n) => (
                        <li key={n} className="flex flex-wrap items-start gap-2 text-sm text-foreground">
                          <Pill tone={SEV_TONE[f.severity]}>{f.severity}</Pill>
                          <code className="text-xs">{f.rule}</code>
                          <span className="min-w-0 flex-1 break-words">{f.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
