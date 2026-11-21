// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";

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

// Counts are computed from one page of each list; the API max page is 1000.
const COUNT_LIMIT = 1000;

interface CountCell { active: number; capped: boolean; error?: string }

export function ProjectOverview(): JSX.Element {
  const { projectId } = useParams();
  const [project, setProject] = useState<ProjectRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, CountCell> | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    setProject(null); setErr(null); setCounts(null);
    (async () => {
      const p = await api.get<ProjectRow>(`/api/v1/projects/${projectId}`, { signal });
      if (signal.aborted) return;
      setProject(p);
      const results = await Promise.all(
        COUNT_ENTITIES.map((e) =>
          api.get<Array<{ archived_at_UTC?: string | null }>>(withPage(`/api/v1/projects/${projectId}/${e}`, COUNT_LIMIT, 0), { signal })
            .then((rs) => [e, {
              active: rs.filter((r) => r.archived_at_UTC == null).length,
              capped: rs.length >= COUNT_LIMIT,
            }] as const)
            .catch((x) => [e, { active: 0, capped: false, error: errorMessage(x) }] as const),
        ),
      );
      if (signal.aborted) return;
      setCounts(Object.fromEntries(results));
    })().catch((e) => {
      if (signal.aborted || isAbortError(e)) return;
      setErr(errorMessage(e));
    });
    return () => ac.abort();
  }, [projectId]);

  if (err) return <ErrorBox>{err}</ErrorBox>;
  if (!project) return <Loading />;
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
          {typeof project.created_at_UTC === "string" && (
            <div className="tabnum"><b>Created:</b> {formatUTCToLocal(project.created_at_UTC)}</div>
          )}
          {typeof project.updated_at_UTC === "string" && (
            <div className="tabnum"><b>Updated:</b> {formatUTCToLocal(project.updated_at_UTC)}</div>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader>Active counts</CardHeader>
        <CardBody>
          {counts == null ? <Loading /> : (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {Object.entries(counts).map(([k, v]) => (
                <div key={k} className="rounded-md border border-border bg-elevated p-3">
                  <div className="text-xs text-foreground">{k}</div>
                  {v.error ? (
                    <div className="text-sm text-danger" title={v.error}>unavailable</div>
                  ) : (
                    <div className="text-xl font-semibold text-foreground tabnum"
                      title={v.capped ? `Counted from the first ${COUNT_LIMIT} rows only` : undefined}>
                      {v.active}{v.capped && <span className="ml-1 text-xs font-normal">(first {COUNT_LIMIT} rows)</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
