// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { Button, ErrorBox, Input, Pill } from "../components/ui.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import {
  LOCK_LABEL, ProjectLockContext, ProjectRoleContext, canLockProject, canUnlockProject, roleLabel, useMe, projectRoleOf,
  type Me, type ProjectLockState, type ProjectRole,
} from "../access.ts";

// Order follows the user guide's practical fill-in order (docs/user-guide.md
// section 4): Overview, then Systems → Connections → SoR → Mappings → infra →
// requirements → Flows, then the operational tabs, with People, Map and Audit last.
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
  { to: "flows", label: "Flows" },
  { to: "validate", label: "Validate" },
  { to: "dead-letter", label: "Dead-letter" },
  { to: "access", label: "Access" },
  { to: "people", label: "People" },
  { to: "map", label: "Map" },
  { to: "audit", label: "Audit" },
];

export function ProjectShell(): JSX.Element {
  const { projectId } = useParams();
  const me = useMe();
  const [project, setProject] = useState<any | null>(null);
  const [err, setErr] = useState<{ status?: number; message: string } | null>(null);
  const [version, setVersion] = useState(0);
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
        {project && project.archived_at_UTC == null && (
          <LockControls project={project} role={role} lock={lock} me={me}
            onChanged={(p) => { setProject(p); setVersion((v) => v + 1); }} />
        )}
      </div>
      {err && <div className="mb-3"><ErrorBox>Could not load project: {err.message}</ErrorBox></div>}
      <nav aria-label="Project sections" className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2 text-sm">
        {ORDERED_TABS.map((t) => (
          <NavLink end={t.end} key={t.to} to={t.to}
            className={({ isActive }) =>
              `rounded-md px-2 py-1 text-foreground ${isActive ? "bg-elevated underline" : "hover:bg-elevated"}`
            }>{t.label}</NavLink>
        ))}
      </nav>
      {/* Remount the tab after a lock change so it re-reads the project. */}
      <Outlet key={version} />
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
// an approved project. Runs and access management keep working while locked.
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
    <span className="ml-auto flex flex-wrap items-center gap-2">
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
