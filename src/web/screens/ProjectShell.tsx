import React, { useEffect, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router-dom";
import { api } from "../api.ts";
import { entityScreens } from "../entitySchemas.ts";

const FIXED_TABS = [
  { to: "", label: "Overview" },
  { to: "validate", label: "Validate" },
  { to: "flows", label: "Flows" },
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
        {FIXED_TABS.map((t) => (
          <NavLink end={t.to === ""} key={t.to} to={t.to}
            className={({ isActive }) =>
              `rounded-md px-2 py-1 text-foreground ${isActive ? "bg-elevated underline" : "hover:bg-elevated"}`
            }>{t.label}</NavLink>
        ))}
        {entityScreens.map((es) => (
          <NavLink end key={es.path} to={es.path}
            className={({ isActive }) =>
              `rounded-md px-2 py-1 text-foreground ${isActive ? "bg-elevated underline" : "hover:bg-elevated"}`
            }>{es.label}</NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
