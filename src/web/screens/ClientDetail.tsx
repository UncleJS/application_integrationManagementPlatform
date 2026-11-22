// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// One client: details (editable by admins and client admins), its projects,
// who holds a role on it, and its people directory (contacts shared by its projects).
import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf, withPage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { RoleAssignmentsPanel } from "../components/RoleAssignmentsPanel.tsx";
import { PersonRoleOptionsPanel } from "../components/PersonRoleOptionsPanel.tsx";
import { Tabs, useTab } from "../components/Tabs.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";
import { canCreateProjects, clientRoleOf, isAdmin, isClientAdmin, roleLabel, useMe, useReloadMe } from "../access.ts";
import { clientFields, type ClientRow } from "./ClientList.tsx";
import { useOpenRecord } from "../listNav.ts";
import { ClientPeopleTab } from "./ClientPeople.tsx";

const CLIENT_GRANTABLE = ["client_admin", "editor", "viewer"] as const;

export function ClientDetail(): JSX.Element {
  const { clientId } = useParams();
  const nav = useNavigate();
  const openRecord = useOpenRecord();
  const me = useMe();
  const reloadMe = useReloadMe();
  const [client, setClient] = useState<ClientRow | null>(null);
  const [projects, setProjects] = useState<any[] | null>(null);
  const [err, setErr] = useState<{ status?: number; message: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [tick, setTick] = useState(0);
  const [, setTab] = useTab();
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    Promise.all([
      api.get<ClientRow>(`/api/v1/clients/${clientId}`, { signal }),
      api.get<any[]>(withPage(`/api/v1/clients/${clientId}/projects`, 1000, 0), { signal }),
    ]).then(([c, ps]) => { if (!signal.aborted) { setClient(c); setProjects(ps); setErr(null); } })
      .catch((e) => { if (!signal.aborted && !isAbortError(e)) setErr({ status: statusOf(e), message: errorMessage(e) }); });
    return () => ac.abort();
  }, [clientId, tick]);

  if (err?.status === 404) {
    return (
      <div className="space-y-3">
        <Link to="/clients" className="text-sm text-foreground underline">← Clients</Link>
        <ErrorBox>Client not found, or you have no role in it.</ErrorBox>
      </div>
    );
  }
  if (err && !client) return <ErrorBox>{err.message}</ErrorBox>;
  if (!client) return <Loading />;

  const id = client.id;
  const canEdit = isClientAdmin(me, id) || client.my_role === "client_admin";
  const myRole = isAdmin(me) ? "admin" : (client.my_role ?? clientRoleOf(me, id));
  const mayCreate = canCreateProjects(me) && (isAdmin(me) || myRole === "client_admin" || myRole === "editor");
  const activeProjects = (projects ?? []).filter((p) => p.archived_at_UTC == null);

  return (
    <div className="space-y-4">
      <Link to="/clients" className="text-sm text-foreground underline">← Clients</Link>
      <ScreenHeader title={client.name} description="Projects and roles for this client." subtitle={`Client / System · ${client.code}`}
        actions={
          <div className="flex items-center gap-2">
            {myRole && <Pill>{roleLabel(myRole)}</Pill>}
            {client.archived_at_UTC != null && <Pill tone="archived">archived</Pill>}
            {canEdit && !editing && <Button variant="secondary" onClick={() => { setTab("details"); setEditing(true); }}>Edit</Button>}
          </div>
        } />
      {err && <ErrorBox>{err.message}</ErrorBox>}

      <Tabs ariaLabel="Client sections" tabs={[
        { key: "details", label: "Details", content: (
          <Card>
            <CardHeader>Details</CardHeader>
            <CardBody className="space-y-2 text-sm">
              {editing ? (
                <EntityForm key={client.id} fields={clientFields} initial={rowToFormValues(client, clientFields)} submitLabel="Save changes"
                  onSubmit={async (vals) => {
                    await api.patch(`/api/v1/clients/${id}`, vals as any);
                    setEditing(false);
                    reload();
                  }} />
              ) : (
                <>
                  <div>{client.description || <span>No description.</span>}</div>
                  {typeof client.created_at_UTC === "string" && <div className="tabnum"><b>Created:</b> {formatUTCToLocal(client.created_at_UTC)}</div>}
                  {typeof client.updated_at_UTC === "string" && <div className="tabnum"><b>Updated:</b> {formatUTCToLocal(client.updated_at_UTC)}</div>}
                </>
              )}
              {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
            </CardBody>
          </Card>
        ) },
        { key: "projects", label: "Projects", badge: activeProjects.length, content: (
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <span>Projects <span className="rounded bg-elevated px-1.5 py-0.5 text-xs tabnum">{activeProjects.length}</span></span>
                {mayCreate && client.archived_at_UTC == null && (
                  <Button onClick={() => openRecord(`/projects/new?clientId=${id}`)}>New project in this client</Button>
                )}
              </div>
            </CardHeader>
            <CardBody>
              <EntityTable rows={activeProjects} showArchived={false}
                onRow={(p) => nav(`/projects/${p.id}`)} rowLabel={() => "Open project"}
                columns={[
                  { key: "stable_id", label: "ID", className: "tabnum" },
                  { key: "name", label: "Name" },
                  { key: "status", label: "Status" },
                  { key: "im_display_name", label: "Integration manager" },
                  { key: "my_role", label: "My role", render: (p) => p.my_role ? <Pill>{roleLabel(p.my_role)}</Pill> : "" },
                ]}
                emptyText="No projects in this client yet." />
            </CardBody>
          </Card>
        ) },
        { key: "access", label: "Client roles", content: (
          <RoleAssignmentsPanel scope="client" scopeId={id} canManage={canEdit} grantableRoles={CLIENT_GRANTABLE}
            title="Client roles (apply to every project in this client)" onChanged={reloadMe} />
        ) },
        { key: "people", label: "People", content: (
          <ClientPeopleTab clientId={id} canEdit={canEdit} />
        ) },
        { key: "people-roles", label: "People roles", content: (
          <PersonRoleOptionsPanel scope="client" scopeId={id} canEdit={canEdit} />
        ) },
      ]} />
    </div>
  );
}
