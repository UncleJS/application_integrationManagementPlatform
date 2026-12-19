// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import { PrincipalPicker } from "../components/PrincipalPicker.tsx";
import { RaciPanel } from "../components/RaciPanel.tsx";
import { Tabs } from "../components/Tabs.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { canWriteProject, isClientAdmin, useMe, useReloadMe } from "../access.ts";
import { useProjectFields, withClientId } from "./projectFields.ts";
import { PeopleRolesTab, ProjectRolesTab } from "./ProjectAccess.tsx";
import { EntityScreen } from "./EntityScreen.tsx";
import { entityScreens } from "../entitySchemas.ts";
import { OVERVIEW_ENTITY_TABS } from "../overviewTabs.ts";
import { useProjectShell } from "./ProjectShell.tsx";

interface ProjectRow {
  id: number;
  stable_id: string;
  name: string;
  status: string;
  problem_statement?: string | null;
  desired_outcome?: string | null;
  scope?: string | null;
  out_of_scope?: string | null;
  client_id?: number | null;
  client_name?: string | null;
  [k: string]: unknown;
}

const COUNT_ENTITIES = [
  "systems", "connections", "mappings", "flows",
  "firewall-rules", "people", "credential-locations", "sor-entries",
] as const;

// Counts are computed from one page of each list; the API max page is 1000.
const COUNT_LIMIT = 1000;

interface CountCell { active: number; capped: boolean; error?: string }

// Risks, assumptions and open questions: entity lists shown as Overview tabs.
const overviewEntitySchemas = OVERVIEW_ENTITY_TABS
  .map((p) => entityScreens.find((es) => es.path === p))
  .filter((es): es is NonNullable<typeof es> => es != null);

export function ProjectOverview(): JSX.Element {
  const { projectId } = useParams();
  const [project, setProject] = useState<ProjectRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, CountCell> | null>(null);
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const { editFields } = useProjectFields(setFormErr, me);
  const shell = useProjectShell();

  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    setProject(null); setErr(null); setCounts(null); setEditing(false);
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

  // Same rule as the Edit button in the project list: writers, while the
  // project is active and not locked (a locked one is unlocked first).
  const mayEdit = project != null && project.archived_at_UTC == null && project.lock_state == null
    && canWriteProject(me, project.id, project.my_role as string | null | undefined);

  // ?edit=1 (the list's Edit button): open the Description tab in edit mode,
  // then drop the flag so a reload or Close doesn't reopen the form.
  const activeTab = params.get("tab");
  const prevTab = React.useRef(activeTab);
  useEffect(() => {
    if (prevTab.current === activeTab) return;
    prevTab.current = activeTab;
    if (!params.has("archived") && !params.has("offset")) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("archived"); next.delete("offset");
      return next;
    }, { replace: true });
  }, [activeTab, params, setParams]);

  const wantsEdit = params.get("edit") === "1";
  useEffect(() => {
    if (!wantsEdit || !project) return;
    if (mayEdit) setEditing(true);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("edit");
      if (mayEdit) next.set("tab", "description");
      return next;
    }, { replace: true });
  }, [wantsEdit, project, mayEdit, setParams]);

  const reloadProject = useCallback(async () => {
    const p = await api.get<ProjectRow>(`/api/v1/projects/${projectId}`);
    setProject(p);
    shell?.onProjectUpdated(p);
  }, [projectId, shell]);

  if (err) return <ErrorBox>{err}</ErrorBox>;
  if (!project) return <Loading />;
  return (
    <div className="space-y-4">
      <ScreenHeader title={project.name} description="Summary, owners and status of this project." subtitle={project.stable_id} actions={<Pill tone={project.status === "approved" ? "success" : "warning"}>{project.status}</Pill>} />
      <Tabs ariaLabel="Overview sections" tabs={[
        { key: "description", label: "Description", content: (
          <div className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <span>{editing ? "Edit project" : "Description"}</span>
                {mayEdit && !editing && <Button variant="secondary" onClick={() => { setFormErr(null); setEditing(true); }}>Edit</Button>}
                {editing && <Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>}
              </div>
            </CardHeader>
            {editing ? (
              <CardBody className="space-y-3">
                {formErr && <ErrorBox>{formErr}</ErrorBox>}
                <EntityForm
                  key={`${project.id}-${editFields.length}`}
                  fields={editFields}
                  initial={rowToFormValues(project, editFields)}
                  submitLabel="Save changes"
                  onSubmit={async (vals) => {
                    // A failed save throws into the form, which shows it.
                    await api.patch(`/api/v1/projects/${project.id}`, withClientId(vals) as any);
                    // Reload before closing so the form never closes over stale data.
                    try {
                      await reloadProject();
                    } catch (e) {
                      setFormErr(`Saved, but the project could not be reloaded: ${errorMessage(e)}`);
                      return;
                    }
                    setFormErr(null);
                    setEditing(false);
                  }}
                />
              </CardBody>
            ) : (
            <CardBody className="space-y-2 text-sm">
              <div>
                <b>Client / System:</b>{" "}
                {project.client_id != null
                  ? <Link className="underline" to={`/clients/${project.client_id}`}>{project.client_name ?? `#${project.client_id}`}</Link>
                  : <span>Unassigned</span>}
              </div>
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
            )}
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
        ) },
        { key: "im", label: "Integration manager", content: (
          <IntegrationManagerCard projectId={String(project.id)} clientId={project.client_id ?? null} />
        ) },
        { key: "raci", label: "RACI", content: (
          <RaciPanel variant="card" projectId={String(project.id)} workItemType="project" workItemId={project.id} label={project.name} />
        ) },
        { key: "access", label: "Project roles", content: <ProjectRolesTab projectId={String(project.id)} /> },
        { key: "people-roles", label: "People roles", content: <PeopleRolesTab projectId={String(project.id)} /> },
        ...overviewEntitySchemas.map((es) => ({
          key: es.path, label: es.label, content: <EntityScreen key={es.path} schema={es} embedded />,
        })),
      ]} />
    </div>
  );
}

interface ImRow { user_id: number; email: string; display_name?: string | null; login_enabled?: boolean; global_role?: string }

// The project's one integration manager: any user (appointing also puts them
// on the project's People list). Platform admins and client admins appoint or
// replace. A user whose login is off holds the role but can't sign in until an
// admin allows login in Admin › Users.
function IntegrationManagerCard({ projectId, clientId }: { projectId: string; clientId: number | null }): JSX.Element {
  const me = useMe();
  const reloadMe = useReloadMe();
  const canAppoint = isClientAdmin(me, clientId);
  const [im, setIm] = useState<ImRow | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `/api/v1/projects/${projectId}/integration-manager`;

  useEffect(() => {
    const ac = new AbortController();
    api.get<ImRow | null>(url, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setIm(r ?? null); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setIm(null); setErr(errorMessage(e)); } });
    return () => ac.abort();
  }, [url]);

  async function appoint() {
    if (!pick) return;
    setBusy(true); setErr(null); setNotice(null);
    try {
      const r = await api.put<ImRow>(url, { userId: Number(pick) });
      setIm(r); setEditing(false); setPick("");
      setNotice(`${r.display_name || r.email} is now the integration manager and on the People list.`
        + (r.login_enabled ? "" : " Their login is off: allow login in Admin › Users so they can sign in."));
      reloadMe();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <span>Integration manager</span>
          {canAppoint && im !== undefined && !editing && (
            <Button variant="secondary" onClick={() => setEditing(true)}>{im ? "Replace" : "Appoint"}</Button>
          )}
        </div>
      </CardHeader>
      <CardBody className="space-y-2 text-sm">
        {err && <ErrorBox>{err}</ErrorBox>}
        {notice && <Notice>{notice}</Notice>}
        {im === undefined ? <Loading /> : im ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{im.display_name || im.email}</span>
            {im.display_name && <span>&lt;{im.email}&gt;</span>}
            {im.login_enabled === false && <Pill tone="warning">login off</Pill>}
            <Link className="underline" to={`/projects/${projectId}/people/${im.user_id}`}>In People</Link>
          </div>
        ) : (
          <div>No integration manager yet.{canAppoint ? "" : " A platform admin or client admin appoints one."}</div>
        )}
        {editing && (
          <div className="flex flex-wrap items-start gap-2 border-t border-border pt-3">
            <PrincipalPicker type="user" value={pick} onChange={(id) => setPick(id)} disabled={busy} />
            <Button className="mt-5" onClick={appoint} disabled={busy || !pick}>{busy ? "Saving…" : "Appoint"}</Button>
            <Button className="mt-5" variant="ghost" onClick={() => { setEditing(false); setPick(""); }} disabled={busy}>Cancel</Button>
            <p className="w-full text-xs text-secondary">
              Any user can be appointed. Users marked “(login off)” can't sign in until login is allowed in Admin › Users.
            </p>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
