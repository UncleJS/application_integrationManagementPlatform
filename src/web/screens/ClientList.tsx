// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Clients ("Client / System"): the groups that projects belong to. Everyone
// sees the clients they have a role in (admins see all); admins create,
// archive and restore them.
import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { EntityForm, type FieldDef } from "../components/EntityForm.tsx";
import { isAdmin, roleLabel, useMe } from "../access.ts";

export interface ClientRow {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  project_count?: number;
  my_role?: string | null;
  archived_at_UTC?: string | null;
  created_at_UTC?: string;
  updated_at_UTC?: string;
  [k: string]: unknown;
}

export const clientFields: FieldDef[] = [
  { key: "code", label: "Code", kind: "text", required: true, help: "Short unique code, e.g. ACME" },
  { key: "name", label: "Name", kind: "text", required: true, help: "Must be unique among active clients" },
  { key: "description", label: "Description", kind: "textarea" },
];

export function ClientList(): JSX.Element {
  const nav = useNavigate();
  const me = useMe();
  const admin = isAdmin(me);
  const [showArchived, setShowArchived] = useState(false);
  const list = usePagedList<ClientRow>(`/api/v1/clients${showArchived ? "?includeArchived=true" : ""}`);
  const { rows, err, setErr } = list;
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const visible = useMemo(() => (rows ?? []).filter((r) => showArchived || r.archived_at_UTC == null), [rows, showArchived]);

  async function act(r: ClientRow, what: "archive" | "restore") {
    setBusy(r.id); setErr(null);
    try { await api.post(`/api/v1/clients/${r.id}/${what}`); list.reload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const columns: ColumnDef<ClientRow>[] = [
    { key: "code", label: "Code", className: "tabnum" },
    { key: "name", label: "Name" },
    { key: "project_count", label: "Projects", className: "tabnum" },
    { key: "my_role", label: "My role", render: (r) => r.my_role ? <Pill>{roleLabel(r.my_role)}</Pill> : (admin ? <Pill>{roleLabel("admin")}</Pill> : "") },
    ...(admin ? [{
      key: "_actions", label: "",
      render: (r: ClientRow) => (
        <div className="flex justify-end">
          {r.archived_at_UTC != null ? (
            <Button variant="secondary" disabled={busy === r.id} onClick={(e) => { e.stopPropagation(); act(r, "restore"); }}>{busy === r.id ? "…" : "Restore"}</Button>
          ) : (
            <Button variant="ghost" disabled={busy === r.id} title="Only possible when the client has no active projects"
              onClick={(e) => { e.stopPropagation(); act(r, "archive"); }}>{busy === r.id ? "…" : "Archive"}</Button>
          )}
        </div>
      ),
    }] : []),
  ];

  return (
    <div className="space-y-3">
      <ScreenHeader title="Clients" subtitle="A client (Client / System) groups projects. Roles given on a client apply to every project in it."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
            </label>
            {admin && <Button onClick={() => setCreating((c) => !c)}>{creating ? "Cancel" : "New client"}</Button>}
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}
      {admin && creating && (
        <Card>
          <CardHeader>New client</CardHeader>
          <CardBody>
            <EntityForm fields={clientFields} submitLabel="Create" onSubmit={async (vals) => {
              const c = await api.post<ClientRow>("/api/v1/clients", vals as any);
              setCreating(false);
              nav(`/clients/${c.id}`);
            }} />
          </CardBody>
        </Card>
      )}
      {rows == null && !err ? <Loading /> : (
        <EntityTable rows={visible} columns={columns} showArchived={showArchived}
          onRow={(r) => nav(`/clients/${r.id}`)} canOpen={(r) => r.archived_at_UTC == null} rowLabel={() => "Open client"}
          emptyText={admin ? "No clients yet. Click ‘New client’." : "You have no role on any client yet."} />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
    </div>
  );
}
