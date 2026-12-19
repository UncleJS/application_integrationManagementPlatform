// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Flow > Deploy (Phase 4): generate an inactive n8n workflow skeleton as a pull
// request on the Git target, then deploy the merged workflow per environment.
// Only reviewed, merged content on the target branch can be deployed; IMP
// keeps the n8n keys. Shown while both optional adapters are on.
import React, { useEffect, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, Select, type PillTone } from "./ui.tsx";
import { formatUTCToLocal } from "./DateTimeInput.tsx";
import { useProjectLock, useProjectRole } from "../access.ts";
import { safeHref } from "../safeHref.ts";

export interface GenerationRow {
  id: number; release_tag: string; branch: string; base_branch: string; path: string; commit_sha: string | null;
  pr_number: number | null; pr_url: string | null; status: string; message: string | null;
  warnings_json: { code: string; message: string }[] | null; generated_at_UTC: string; generated_by_name: string | null;
}
export interface DeploymentRow {
  id: number; flow_id: number; flow_stable_id: string; flow_name: string; environment_code: string;
  target_name: string | null; commit_sha: string | null; workflow_id: string | null; activated: boolean;
  status: string; message: string | null; deployed_via: string; deployed_by_name: string | null; deployed_at_UTC: string;
}
interface EnvRow { id: number; code: string; name: string; archived_at_UTC: string | null }

const GEN_TONE: Record<string, PillTone> = { pr_open: "success", pushed: "blue", pending: "warning", failed: "danger" };
const DEP_TONE: Record<string, PillTone> = { ok: "success", failed: "danger", refused: "warning" };
const local = (v: string | null) => (v ? formatUTCToLocal(v) : "—");
const short = (sha: string | null) => (sha ? sha.slice(0, 10) : "—");

export function DeployPanel({ flowId, projectId }: { flowId: number; projectId: number }): JSX.Element {
  const role = useProjectRole(String(projectId));
  const lock = useProjectLock();
  const canManage = role === "integration_manager";
  const approved = lock != null; // approved or locked
  const [gens, setGens] = useState<GenerationRow[] | null>(null);
  const [deps, setDeps] = useState<DeploymentRow[] | null>(null);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [envCode, setEnvCode] = useState("");
  const [sha, setSha] = useState("");
  const [activate, setActivate] = useState(true);

  useEffect(() => {
    const ac = new AbortController();
    const fail = (e: unknown) => { if (!isAbortError(e)) setErr(errorMessage(e)); };
    api.get<{ enabled: boolean; items: GenerationRow[] }>(`/api/v1/flows/${flowId}/generations`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setGens(r.items); }).catch(fail);
    api.get<{ enabled: boolean; items: DeploymentRow[] }>(`/api/v1/flows/${flowId}/deployments`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setDeps(r.items); }).catch(fail);
    api.get<EnvRow[]>(withPage(`/api/v1/projects/${projectId}/environments`, 1000, 0), { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        const live = r.filter((e) => e.archived_at_UTC == null);
        setEnvs(live);
        setEnvCode((c) => c || (live.find((e) => e.code.toUpperCase() === "DEV") ?? live[0])?.code || "");
      })
      .catch(fail);
    return () => ac.abort();
  }, [flowId, projectId, tick]);

  const act = async (fn: () => Promise<string | null>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { setNotice(await fn()); setTick((t) => t + 1); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };

  if (!gens || !deps) return err ? <ErrorBox>{err}</ErrorBox> : <Loading />;
  const isDev = envCode.toUpperCase() === "DEV";
  const envBlocked = !isDev && !approved;
  const shaOk = sha.trim() === "" || /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha.trim());

  return (
    <div className="space-y-3">
      <Notice>
        IMP generates an <strong>inactive</strong> n8n workflow skeleton and opens a pull request on the Git target.
        After the pull request is reviewed and merged, deploy it here or from CI. Deploying beyond DEV needs an approved or locked project.
      </Notice>
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}

      <Card>
        <CardHeader>Skeletons</CardHeader>
        <CardBody className="space-y-2 text-sm text-foreground">
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy || !approved} onClick={() => act(async () => {
                const r = await api.post<{ status: string; branch: string; prUrl: string | null; message: string | null; warnings: unknown[] }>(
                  `/api/v1/flows/${flowId}/generate`, {});
                const w = r.warnings.length ? ` ${r.warnings.length} item(s) to finish are listed in the workflow notes.` : "";
                return r.status === "pr_open" ? `Pull request opened for branch ${r.branch}.${w}`
                  : r.status === "pushed" ? `Branch ${r.branch} pushed (this Git host gets no pull request).${w}`
                    : `Generation ${r.status}: ${r.message ?? ""}`;
              })}>Generate skeleton</Button>
              {!approved && <span className="text-secondary">Approve or lock the project to generate a skeleton.</span>}
            </div>
          )}
          {gens.length === 0 ? <Empty>No skeleton generated yet.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-foreground">
                <caption className="text-left text-xs">Generated skeletons, newest first</caption>
                <thead><tr><th className="py-1 pr-3">Generated</th><th className="pr-3">Release</th><th className="pr-3">Branch</th><th className="pr-3">Status</th><th className="pr-3">Pull request</th><th>Notes</th></tr></thead>
                <tbody>
                  {gens.map((g) => (
                    <tr key={g.id} className="border-t border-border align-top">
                      <td className="py-1 pr-3 tabnum whitespace-nowrap">{local(g.generated_at_UTC)}{g.generated_by_name ? ` · ${g.generated_by_name}` : ""}</td>
                      <td className="pr-3">{g.release_tag}</td>
                      <td className="pr-3"><code className="break-all">{g.branch}</code></td>
                      <td className="pr-3"><Pill tone={GEN_TONE[g.status] ?? "neutral"}>{g.status}</Pill></td>
                      <td className="pr-3">
                        {safeHref(g.pr_url) ? <a className="underline" href={safeHref(g.pr_url)} target="_blank" rel="noopener noreferrer">#{g.pr_number}</a> : g.pr_number ? `#${g.pr_number}` : "—"}
                      </td>
                      <td className="break-words">
                        {g.message ?? ""}
                        {g.warnings_json && g.warnings_json.length > 0 && <div className="text-secondary">{g.warnings_json.length} item(s) to finish</div>}
                        {canManage && (g.status === "failed" || g.status === "pending" || g.status === "pushed") && (
                          <Button className="mt-1" disabled={busy} onClick={() => act(async () => {
                            const r = await api.post<{ status: string; message: string | null }>(`/api/v1/workflow-generations/${g.id}/retry`, {});
                            return `Retry: ${r.status}${r.message ? ` (${r.message})` : ""}.`;
                          })}>Retry</Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      {canManage && (
        <Card>
          <CardHeader>Deploy the merged workflow</CardHeader>
          <CardBody className="space-y-2 text-sm text-foreground">
            {envs.length === 0 ? <Notice>Add environments to the project to deploy.</Notice> : (
              <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => {
                e.preventDefault();
                if (envBlocked || !shaOk) return;
                void act(async () => {
                  const r = await api.post<{ environment: string; workflowId: string; activated: boolean; activationError: string | null; created: boolean; commitSha: string }>(
                    `/api/v1/flows/${flowId}/deploy`, { environment: envCode, commitSha: sha.trim() || null, activate });
                  return `${r.created ? "Created" : "Updated"} workflow ${r.workflowId} in ${r.environment} from ${short(r.commitSha)}${r.activated ? " and activated it" : ""}.`
                    + (r.activationError ? ` n8n did not activate it (${r.activationError}); finish the workflow in n8n, then activate it.` : "");
                });
              }}>
                <label className="flex flex-col gap-1">
                  <span>Environment</span>
                  <Select value={envCode} onChange={(e) => setEnvCode(e.target.value)} aria-label="Environment">
                    {envs.map((e) => (
                      <option key={e.id} value={e.code} disabled={e.code.toUpperCase() !== "DEV" && !approved}>
                        {e.code} {e.name}{e.code.toUpperCase() !== "DEV" && !approved ? " (needs approval)" : ""}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-1">
                  <span>Commit (optional, default: target branch head)</span>
                  <Input value={sha} onChange={(e) => setSha(e.target.value)} placeholder="40-character commit SHA" aria-invalid={!shaOk} />
                </label>
                <label className="flex items-center gap-2 pb-2">
                  <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
                  <span>Activate</span>
                </label>
                <Button type="submit" disabled={busy || envBlocked || !shaOk || !envCode}>Deploy</Button>
              </form>
            )}
            {envBlocked && <div className="text-secondary">Deploying to {envCode} needs an approved or locked project.</div>}
            {!shaOk && <div className="text-danger">The commit must be a full 40-character lowercase SHA.</div>}
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader>Deployments</CardHeader>
        <CardBody>
          <DeploymentTable rows={deps} showFlow={false} />
        </CardBody>
      </Card>
    </div>
  );
}

export function DeploymentTable({ rows, showFlow }: { rows: DeploymentRow[]; showFlow: boolean }): JSX.Element {
  if (rows.length === 0) return <Empty>No deployment yet.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm text-foreground">
        <caption className="text-left text-xs">Deployments, newest first</caption>
        <thead><tr>
          <th className="py-1 pr-3">Deployed</th>{showFlow && <th className="pr-3">Flow</th>}<th className="pr-3">Env</th><th className="pr-3">Status</th>
          <th className="pr-3">Commit</th><th className="pr-3">Workflow</th><th className="pr-3">By</th><th>Message</th>
        </tr></thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} className="border-t border-border align-top">
              <td className="py-1 pr-3 tabnum whitespace-nowrap">{local(d.deployed_at_UTC)}</td>
              {showFlow && <td className="pr-3">{d.flow_stable_id} {d.flow_name}</td>}
              <td className="pr-3"><Pill>{d.environment_code}</Pill></td>
              <td className="pr-3"><Pill tone={DEP_TONE[d.status] ?? "neutral"}>{d.status}</Pill></td>
              <td className="pr-3"><code>{short(d.commit_sha)}</code></td>
              <td className="pr-3">{d.workflow_id ? <><code>{d.workflow_id}</code>{d.activated ? " · active" : ""}</> : "—"}{d.target_name ? <div className="text-secondary">{d.target_name}</div> : null}</td>
              <td className="pr-3">{d.deployed_by_name ?? "—"} <span className="text-secondary">({d.deployed_via})</span></td>
              <td className="break-words">{d.message ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
