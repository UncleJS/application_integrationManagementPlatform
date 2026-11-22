// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Home dashboard: welcome, the practical fill-in order for a project, and the
// most recently updated projects. Opened by the app name in the header.
import React, { useContext, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { LOCK_LABEL, MeContext } from "../access.ts";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import { Card, CardBody, CardHeader, Empty, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";

const RECENT = 10;

interface ProjectRow {
  id: number;
  stable_id: string;
  name: string;
  status: string;
  client_id?: number | null;
  client_name?: string | null;
  system_names?: string | null;
  lock_state?: "admin" | "integration_manager" | "approved" | null;
  updated_at_UTC: string;
  archived_at_UTC?: string | null;
}

// Mirrors the project tab order and docs/user-guide.md section 4.
const STEPS: { tab: string; label: string; what: string }[] = [
  { tab: "systems", label: "Systems", what: "the applications taking part, their endpoints and people" },
  { tab: "connections", label: "Connections", what: "network paths between endpoints" },
  { tab: "sor-entries", label: "SoR", what: "which system owns each piece of data" },
  { tab: "mappings", label: "Mappings", what: "how fields move from source to target" },
  { tab: "credential-locations", label: "Credentials", what: "where secrets live (names, never values)" },
  { tab: "firewall-rules", label: "Firewall", what: "the rules the connections need" },
  { tab: "path-intermediaries", label: "Path", what: "proxies, gateways and load balancers on the way" },
  { tab: "functional-reqs", label: "Requirements", what: "functional, non-functional and business rules" },
  { tab: "flows", label: "Flows", what: "link mappings and connections, then preflight and run" },
  { tab: "validate", label: "Validate", what: "see what is still missing" },
];

const linkBtn = "inline-flex items-center rounded-md border border-border bg-elevated px-3 py-1.5 text-sm text-foreground hover:bg-surface";

export function Home(): JSX.Element {
  const me = useContext(MeContext);
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.get<ProjectRow[]>(withPage("/api/v1/projects", 1000, 0), { signal: ac.signal })
      .then((rows) => {
        if (ac.signal.aborted) return;
        setProjects(rows
          .filter((p) => p.archived_at_UTC == null)
          .sort((a, b) => String(b.updated_at_UTC).localeCompare(String(a.updated_at_UTC)))
          .slice(0, RECENT));
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, []);

  const first = projects?.[0];

  return (
    <div className="w-full space-y-4">
      <ScreenHeader
        title="Home"
        description="Your starting point: jump into projects or open the API docs."
        subtitle={me ? `Signed in as ${me.email} (${me.role})` : undefined}
        actions={
          <div className="flex gap-2">
            <Link to="/projects" className={linkBtn}>All projects</Link>
            <a href="/docs" target="_blank" rel="noreferrer" className={linkBtn}>API docs</a>
          </div>
        }
      />

      <Card>
        <CardHeader>Welcome to IMP</CardHeader>
        <CardBody>
          <p className="text-sm text-foreground">
            IMP — Integration Management Platform — keeps everything about an integration in one place: the systems
            and the people behind them, connections, firewall rules, data mappings and requirements. It then runs the
            flows and shows what is still missing before go-live.
          </p>
        </CardBody>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>Recent projects</CardHeader>
          <CardBody>
            {err && <ErrorBox>{err}</ErrorBox>}
            {projects == null ? (err ? null : <Loading />) : projects.length === 0 ? (
              <Empty>No projects yet. <Link to="/projects" className="underline">Create a project</Link>.</Empty>
            ) : (
              <ul className="zebra space-y-1">
                {projects.map((p) => (
                  <li key={p.id} className="rounded-md">
                    <Link to={`/projects/${p.id}`}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1.5 text-sm text-foreground">
                      <Pill>{p.stable_id}</Pill>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="font-medium">{p.name}</span>
                        <span className="truncate text-xs text-foreground/70">
                          Client: {p.client_id == null ? "Unassigned" : (p.client_name ?? `#${p.client_id}`)}
                          {" · "}Systems: {p.system_names || "none yet"}
                        </span>
                      </span>
                      <span className="text-xs text-foreground/70">{p.status}</span>
                      {p.lock_state && (
                        <Pill tone={p.lock_state === "approved" ? "success" : "warning"}>
                          {p.lock_state === "approved" ? "locked" : LOCK_LABEL[p.lock_state]}
                        </Pill>
                      )}
                      <span className="tabnum text-xs text-foreground/70">updated {formatUTCToLocal(p.updated_at_UTC)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>Getting started</CardHeader>
          <CardBody>
            <p className="mb-2 text-sm text-foreground">
              Create a project and add the people involved on its People tab, then work through the tabs in this order:
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground">
              {STEPS.map((s) => (
                <li key={s.tab}>
                  {first
                    ? <Link to={`/projects/${first.id}/${s.tab}`} className="font-medium underline">{s.label}</Link>
                    : <span className="font-medium">{s.label}</span>}
                  {" — "}{s.what}
                </li>
              ))}
            </ol>
            {first && <p className="mt-2 text-xs text-foreground/70">Links open your most recent project, {first.stable_id}.</p>}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
