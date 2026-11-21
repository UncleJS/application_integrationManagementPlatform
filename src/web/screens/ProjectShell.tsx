// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { ErrorBox, Pill } from "../components/ui.tsx";
import { ProjectRoleContext, roleLabel, useMe, projectRoleOf, type ProjectRole } from "../access.ts";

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

  return (
    <ProjectRoleContext.Provider value={project ? role : null}>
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
      <Outlet />
    </div>
    </ProjectRoleContext.Provider>
  );
}
