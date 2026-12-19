// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useOutletContext, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { Button, ErrorBox, Input, Pill, navItemCls } from "../components/ui.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import {
  LOCK_LABEL, ProjectLockContext, ProjectRoleContext, canLockProject, canUnlockProject, roleLabel, useMe, projectRoleOf,
  type Me, type ProjectLockState, type ProjectRole,
} from "../access.ts";

// Order follows the user guide's practical fill-in order (docs/user-guide.md
// section 4): Overview, then Systems → Connections → SoR → Mappings → infra →
// requirements → glossary → Flows, then the operational tabs, with RACI, People, Map, Releases, Drift, Deployments and Audit last.
// Risks, assumptions and open questions are tabs on the Overview page (overviewTabs.ts).
// Endpoints stays nested in the Systems row panel and is not a top-level tab.
const ORDERED_TABS: { to: string; label: string; end?: boolean }[] = [
  { to: "", label: "Overview", end: true },
  { to: "systems", label: "Systems" },
  { to: "connections", label: "Connections" },
  { to: "sor-entries", label: "SoR" },
  { to: "mappings", label: "Mappings" },
  { to: "credential-locations", label: "Credentials" },
  { to: "firewall-rules", label: "Firewall" },
  { to: "path-intermediaries", label: "Path" },
  { to: "functional-reqs", label: "Functional reqs" },
  { to: "non-functional-reqs", label: "Non-functional" },
  { to: "business-rules", label: "Business rules" },
  { to: "error-handling", label: "Error handling" },
  { to: "environments", label: "Environments" },
  { to: "glossary", label: "Glossary" },
  { to: "flows", label: "Flows" },
  { to: "completeness", label: "Completeness" },
  { to: "raci", label: "RACI" },
  { to: "people", label: "People" },
  { to: "map", label: "Map" },
  { to: "releases", label: "Releases" },
  { to: "drift", label: "Drift" },
  { to: "deployments", label: "Deployments" },
  { to: "audit", label: "Audit" },
];

/** Outlet context: tabs hand an updated project row (e.g. after editing its
 *  name) to the shell so the header shows it without a remount. */
export interface ProjectShellContext { onProjectUpdated: (project: any) => void }

export function useProjectShell(): ProjectShellContext | undefined {
  return useOutletContext<ProjectShellContext | undefined>();
}

export function ProjectShell(): JSX.Element {
  const { projectId } = useParams();
  const me = useMe();
  const [project, setProject] = useState<any | null>(null);
  const [err, setErr] = useState<{ status?: number; message: string } | null>(null);
  const [version, setVersion] = useState(0);
  const shellCtx = useMemo<ProjectShellContext>(() => ({ onProjectUpdated: (p) => setProject(p) }), []);
  useEffect(() => {
    const ac = new AbortController();
    setProject(null); setErr(null);
    api.get<any>(`/api/v1/projects/${projectId}`, { signal: ac.signal })
      .then((p) => { if (!ac.signal.aborted) setProject(p); })
      .catch((e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        setErr({ status: statusOf(e), message: errorMessage(e) });
      });
    return () => ac.abort();
  }, [projectId]);

  if (err?.status === 404) {
    return (
      <div className="space-y-3">
        <NavLink to="/projects" className="text-sm text-foreground underline">← Projects</NavLink>
        <ErrorBox>Project not found, or you are not a member of it.</ErrorBox>
      </div>
    );
  }

  const role: ProjectRole | null = projectRoleOf(me, projectId, project?.my_role ?? null);
  const lock: ProjectLockState = project?.lock_state ?? null;

  return (
    <ProjectRoleContext.Provider value={project ? role : null}>
    <ProjectLockContext.Provider value={lock}>
    <div>
      <div className="mb-2 flex items-center gap-2 text-sm text-foreground">
        <NavLink to="/projects" className="underline">← Projects</NavLink>
        {project?.client_id != null && (
          <NavLink to={`/clients/${project.client_id}`} className="underline">{project.client_name ?? "Client"}</NavLink>
        )}
        {project && <span className="rounded bg-elevated px-2 py-0.5 tabnum">{project.stable_id}</span>}
        <span className="font-semibold">{project?.name ?? (err ? "" : "…")}</span>
        {project?.archived_at_UTC != null && project && <span className="rounded bg-elevated px-2 py-0.5 italic">archived</span>}
        {project && role && <Pill>{roleLabel(role)}</Pill>}
        {project && lock && (
          <span title={lockTooltip(project)}><Pill tone={lock === "approved" ? "success" : "warning"}>{LOCK_LABEL[lock]}</Pill></span>
        )}
        {project && (
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {project.archived_at_UTC == null && (
              <LockControls project={project} role={role} lock={lock} me={me}
                onChanged={(p) => { setProject(p); setVersion((v) => v + 1); }} />
            )}
            {project.can_export === true && <ExportButtons project={project} />}
          </span>
        )}
      </div>
      {err && <div className="mb-3"><ErrorBox>Could not load project: {err.message}</ErrorBox></div>}
      <nav aria-label="Project sections" className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2 text-sm">
        {ORDERED_TABS.map((t) => (
          <NavLink end={t.end} key={t.to} to={t.to}
            className={navItemCls}>{t.label}</NavLink>
        ))}
      </nav>
      {/* Remount the tab after a lock change so it re-reads the project. */}
      <Outlet key={version} context={shellCtx} />
    </div>
    </ProjectLockContext.Provider>
    </ProjectRoleContext.Provider>
  );
}

function lockTooltip(p: any): string {
  if (p.lock_state === "approved") return "Approved projects are locked. An integration manager or admin can move it back to draft to edit.";
  const parts = [`Locked ${p.locked_UTC ? formatUTCToLocal(p.locked_UTC) : ""}`.trim()];
  if (p.locked_by_name) parts.push(`by ${p.locked_by_name}`);
  if (p.lock_reason) parts.push(`— ${p.lock_reason}`);
  return parts.join(" ");
}

// Lock / Unlock for integration managers and admins, and "Back to draft" for
// an approved project. Access management keeps working while locked.
function LockControls({ project, role, lock, me, onChanged }: {
  project: any; role: ProjectRole | null; lock: ProjectLockState; me: Me; onChanged: (p: any) => void;
}): JSX.Element | null {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const canLock = canLockProject(role, lock, me);
  const canUnlock = canUnlockProject(role, lock, me);
  const canReopen = lock === "approved" && role === "integration_manager";
  if (!canLock && !canUnlock && !canReopen) return null;

  async function act(fn: () => Promise<any>) {
    setBusy(true); setErr(null);
    try { onChanged(await fn()); setAsking(false); setReason(""); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const base = `/api/v1/projects/${project.id}`;

  return (
    <span className="flex flex-wrap items-center gap-2">
      {err && <span className="text-xs text-danger">{err}</span>}
      {asking ? (
        <>
          <Input aria-label="Lock reason" placeholder="Reason (optional)" value={reason} maxLength={500}
            onChange={(e) => setReason(e.target.value)} disabled={busy} />
          <Button onClick={() => act(() => api.post(`${base}/lock`, { reason: reason.trim() || undefined }))} disabled={busy}>
            {busy ? "Locking…" : lock === "integration_manager" ? "Raise to admin lock" : "Lock"}
          </Button>
          <Button variant="ghost" onClick={() => { setAsking(false); setReason(""); }} disabled={busy}>Cancel</Button>
        </>
      ) : (
        <>
          {canReopen && (
            <Button variant="secondary" disabled={busy}
              onClick={() => act(() => api.patch(base, { status: "draft" }))}>Back to draft</Button>
          )}
          {canUnlock && (
            <Button variant="secondary" disabled={busy} onClick={() => act(() => api.post(`${base}/unlock`))}>Unlock</Button>
          )}
          {canLock && (
            <Button variant="secondary" disabled={busy} onClick={() => setAsking(true)}>
              {lock === "integration_manager" ? "Admin lock" : "Lock"}
            </Button>
          )}
        </>
      )}
    </span>
  );
}

// Download the project's full design built by the API
// (GET /projects/:id/export.pdf | .json | .yaml). Shown only when the project
// row says can_export: admins, or a Product owner / Project manager /
// Integration developer person linked to the user (issue 9). The API checks again.
const EXPORT_FORMATS = [
  { ext: "pdf", label: "PDF", title: "Download the full project design as a printable PDF" },
  { ext: "json", label: "JSON", title: "Download the full project design as JSON data" },
  { ext: "yaml", label: "YAML", title: "Download the full project design as YAML data" },
] as const;

function ExportButtons({ project }: { project: any }): JSX.Element {
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="flex flex-wrap items-center gap-1" role="group" aria-label="Export design">
      {err && <span className="text-xs text-danger" role="alert">{err}</span>}
      <span className="text-xs text-foreground/70">Export</span>
      {EXPORT_FORMATS.map((f) => (
        <ExportButton key={f.ext} url={`/api/v1/projects/${project.id}/export.${f.ext}`} label={f.label} title={f.title}
          fallbackName={`${project.stable_id ?? "project"}-design.${f.ext}`} onError={setErr} />
      ))}
    </span>
  );
}

// One download button: fetches `url` with the session cookie and saves the
// response under the filename from Content-Disposition (else `fallbackName`).
function ExportButton({ url, label, title, fallbackName, onError }: {
  url: string; label: string; title: string; fallbackName: string; onError: (msg: string | null) => void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true); onError(null);
    try {
      const r = await fetch(url, { credentials: "include" });
      if (!r.ok) {
        let msg = `Export failed (${r.status})`;
        try { const body = await r.json(); if (body?.error) msg = `${msg}: ${body.error}`; } catch { /* not JSON */ }
        throw Object.assign(new Error(msg), { status: r.status });
      }
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href; a.download = name; a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="secondary" onClick={download} disabled={busy} title={title} aria-label={`Export ${label}`}>
      {busy ? "Exporting…" : label}
    </Button>
  );
}
