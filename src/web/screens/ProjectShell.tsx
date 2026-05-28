import React, { useEffect, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router-dom";
import { api } from "../api.ts";

// Order mirrors the "Visual Map — how the IDs connect" diagram: Systems →
// Mappings → Flows is the core flow, followed by supporting infra, supporting
// context, and operational tabs. Endpoints stays nested in the Systems row
// panel and is not a top-level tab.
const ORDERED_TABS: { to: string; label: string; end?: boolean }[] = [
  { to: "", label: "Overview", end: true },
  { to: "systems", label: "Systems" },
  { to: "mappings", label: "Mappings" },
  { to: "flows", label: "Flows" },
  { to: "connections", label: "Connections" },
  { to: "firewall-rules", label: "Firewall" },
  { to: "credential-locations", label: "Credentials" },
  { to: "sor-entries", label: "SoR" },
  { to: "path-intermediaries", label: "Path" },
  { to: "people", label: "People" },
  { to: "functional-reqs", label: "Functional reqs" },
  { to: "non-functional-reqs", label: "Non-functional" },
  { to: "business-rules", label: "Business rules" },
  { to: "validate", label: "Validate" },
  { to: "dead-letter", label: "Dead-letter" },
  { to: "audit", label: "Audit" },
];

export function ProjectShell(): JSX.Element {
  const { projectId } = useParams();
  const [project, setProject] = useState<any | null>(null);
  useEffect(() => { api.get<any>(`/api/v1/projects/${projectId}`).then(setProject).catch(() => {}); }, [projectId]);

  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-sm text-foreground">
        <NavLink to="/projects" className="underline">← Projects</NavLink>
        {project && <span className="rounded bg-elevated px-2 py-0.5 tabnum">{project.stable_id}</span>}
        <span className="font-semibold">{project?.name ?? "…"}</span>
      </div>
      <nav className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2 text-sm">
        {ORDERED_TABS.map((t) => (
          <NavLink end={t.end} key={t.to} to={t.to}
            className={({ isActive }) =>
              `rounded-md px-2 py-1 text-foreground ${isActive ? "bg-elevated underline" : "hover:bg-elevated"}`
            }>{t.label}</NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
