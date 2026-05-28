import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Card, CardBody, CardHeader, Pill, ScreenHeader } from "../components/ui.tsx";

interface ProjectRow {
  id: number;
  stable_id: string;
  name: string;
  status: string;
  problem_statement?: string | null;
  desired_outcome?: string | null;
  scope?: string | null;
  out_of_scope?: string | null;
  [k: string]: unknown;
}

const COUNT_ENTITIES = [
  "systems", "connections", "mappings", "flows",
  "firewall-rules", "people", "credential-locations", "sor-entries",
] as const;

export function ProjectOverview(): JSX.Element {
  const { projectId } = useParams();
  const [project, setProject] = useState<ProjectRow | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    let alive = true;
    (async () => {
      const p = await api.get<ProjectRow>(`/api/v1/projects/${projectId}`);
      if (!alive) return;
      setProject(p);
      const results = await Promise.all(
        COUNT_ENTITIES.map((e) =>
          api.get<unknown[]>(`/api/v1/projects/${projectId}/${e}`)
            .then((rs) => [e, rs.length] as const)
            .catch(() => [e, 0] as const),
        ),
      );
      if (!alive) return;
      setCounts(Object.fromEntries(results));
    })();
    return () => { alive = false; };
  }, [projectId]);

  if (!project) return <div className="text-foreground">Loading…</div>;
  return (
    <div className="space-y-4">
      <ScreenHeader title={project.name} subtitle={project.stable_id} actions={<Pill tone={project.status === "approved" ? "success" : "warning"}>{project.status}</Pill>} />
      <Card>
        <CardHeader>Description</CardHeader>
        <CardBody className="space-y-2 text-sm">
          {project.problem_statement && (<div><b>Problem:</b> {project.problem_statement}</div>)}
          {project.desired_outcome && (<div><b>Desired outcome:</b> {project.desired_outcome}</div>)}
          {project.scope && (<div><b>Scope:</b> {project.scope}</div>)}
          {project.out_of_scope && (<div><b>Out of scope:</b> {project.out_of_scope}</div>)}
        </CardBody>
      </Card>
      <Card>
        <CardHeader>Counts</CardHeader>
        <CardBody>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {Object.entries(counts).map(([k, v]) => (
              <div key={k} className="rounded-md border border-border bg-elevated p-3">
                <div className="text-xs text-foreground">{k}</div>
                <div className="text-xl font-semibold text-foreground tabnum">{v}</div>
              </div>
            ))}
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
