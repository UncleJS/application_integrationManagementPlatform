// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Project › Releases: numbered design releases committed to the client's Git
// repository (optional Git target). Everyone on the project sees them; the
// integration manager can release now and retry a failed push.
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import { useProjectRole } from "../access.ts";
import { safeHref } from "../safeHref.ts";

interface WorkflowEntry { flow: string; environment: string; target: string; workflowId: string; ok: boolean; error: string | null; file: string | null }
interface ReleaseRow {
  id: number; version: number; trigger: "approve" | "lock" | "manual"; note: string | null; tag: string;
  path_prefix: string; workflows_json: WorkflowEntry[] | string; push_status: "pending" | "pushed" | "failed";
  push_attempts: number; last_push_at_UTC: string | null; push_message: string | null; commit_sha: string | null;
  pushed_at_UTC: string | null; released_UTC: string; released_by_name: string | null; target_name: string;
  branch: string; file_count: number; commit_url: string | null; tag_url: string | null;
}
interface TargetSummary { id: number; name: string; remote_url: string; branch: string; is_default: boolean; release_on_approve: boolean; release_on_lock: boolean }
interface ReleaseList { enabled: boolean; target: TargetSummary | null; items: ReleaseRow[] }

const TRIGGER_LABEL: Record<ReleaseRow["trigger"], string> = { approve: "on approval", lock: "on lock", manual: "manual" };
const STATUS_TONE = { pushed: "success", pending: "warning", failed: "danger" } as const;

function workflows(r: ReleaseRow): WorkflowEntry[] {
  if (Array.isArray(r.workflows_json)) return r.workflows_json;
  try { return JSON.parse(r.workflows_json) as WorkflowEntry[]; } catch { return []; }
}

export function Releases(): JSX.Element {
  const { projectId } = useParams();
  const role = useProjectRole(projectId);
  const canManage = role === "integration_manager";
  const [data, setData] = useState<ReleaseList | null>(null);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    api.get<ReleaseList>(`/api/v1/projects/${projectId}/releases?limit=100&offset=0`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setData(r); })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, tick]);

  // Automatic releases push in the background: refresh while one is pending.
  const pending = data?.items.some((r) => r.push_status === "pending") ?? false;
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setTick((n) => n + 1), 5000);
    return () => clearTimeout(t);
  }, [pending, tick]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { setNotice(await fn()); setTick((t) => t + 1); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };

  const release = () => run(async () => {
    const r = await api.post<ReleaseRow & { push: { ok: boolean; message: string } }>(
      `/api/v1/projects/${projectId}/releases`, { note: note.trim() || null },
    );
    setNote("");
    return r.push.ok ? `Released ${r.tag}: ${r.push.message}.` : `Release ${r.tag} was created but not pushed yet: ${r.push.message}`;
  });

  const retry = (r: ReleaseRow) => run(async () => {
    const res = await api.post<{ push: { ok: boolean; message: string } }>(`/api/v1/design-releases/${r.id}/retry`, {});
    return `${r.tag}: ${res.push.ok ? res.push.message : `push failed: ${res.push.message}`}`;
  });

  if (!data) return err ? <ErrorBox>{err}</ErrorBox> : <Loading />;

  return (
    <div className="space-y-3">
      <ScreenHeader title="Releases"
        description="Numbered design releases committed and tagged in the client's Git repository." />
      {!data.enabled && (
        <Notice>
          Git publishing is switched off for this installation, so no new releases are made. Design export
          (PDF, JSON, YAML) still works as a file download from the project header.
        </Notice>
      )}
      {data.enabled && !data.target && (
        <Notice>No Git target is configured for this project's client. A platform admin can add one under Admin › Git targets.</Notice>
      )}
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}

      {data.enabled && data.target && (
        <Card>
          <CardHeader>Git target</CardHeader>
          <CardBody className="space-y-2">
            <div className="text-sm text-foreground break-all">
              {data.target.name}{data.target.is_default ? " (default)" : ""} · {data.target.remote_url} · branch <code>{data.target.branch}</code>
            </div>
            <div className="text-sm text-foreground">
              Automatic releases: {[data.target.release_on_approve && "on approval", data.target.release_on_lock && "on lock"].filter(Boolean).join(", ") || "off (manual only)"}
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Release note" placeholder="Note (optional)" value={note} maxLength={500}
                  onChange={(e) => setNote(e.target.value)} className="max-w-md" />
                <Button disabled={busy} onClick={release}>{busy ? "Releasing…" : "Release now"}</Button>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {data.items.length === 0 ? <Empty>No releases yet.</Empty> : (
        <div className="space-y-2">
          {data.items.map((r) => {
            const wf = workflows(r);
            return (
              <Card key={r.id}>
                <CardBody className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground tabnum">{r.tag}</span>
                    <Pill tone={STATUS_TONE[r.push_status]}>{r.push_status}</Pill>
                    <Pill tone="neutral">{TRIGGER_LABEL[r.trigger]}</Pill>
                    <span className="text-sm text-foreground">
                      {formatUTCToLocal(r.released_UTC)}{r.released_by_name ? ` by ${r.released_by_name}` : ""}
                    </span>
                  </div>
                  {r.note && <div className="text-sm text-foreground whitespace-pre-wrap">{r.note}</div>}
                  <div className="text-sm text-foreground break-all">
                    {r.file_count} file(s) under <code>{r.path_prefix}/</code> in {r.target_name}, branch <code>{r.branch}</code>
                    {r.commit_sha && (
                      <> · commit {safeHref(r.commit_url)
                        ? <a className="underline" href={safeHref(r.commit_url)} target="_blank" rel="noreferrer"><code>{r.commit_sha.slice(0, 10)}</code></a>
                        : <code>{r.commit_sha.slice(0, 10)}</code>}</>
                    )}
                    {safeHref(r.tag_url) && <> · <a className="underline" href={safeHref(r.tag_url)} target="_blank" rel="noreferrer">tag</a></>}
                  </div>
                  {r.push_message && r.push_status !== "pushed" && (
                    <div className="text-sm text-foreground">
                      {r.last_push_at_UTC ? `Last attempt ${formatUTCToLocal(r.last_push_at_UTC)}: ` : ""}{r.push_message}
                    </div>
                  )}
                  {wf.length > 0 && (
                    <div className="text-sm text-foreground">
                      Workflows: {wf.map((w) => `${w.flow} ${w.environment}${w.ok ? "" : ` (not exported: ${w.error ?? "failed"})`}`).join(", ")}
                    </div>
                  )}
                  {canManage && data.enabled && r.push_status !== "pushed" && (
                    <Button disabled={busy} onClick={() => retry(r)}>Retry push</Button>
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
