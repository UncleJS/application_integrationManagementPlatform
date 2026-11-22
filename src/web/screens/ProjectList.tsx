// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader, Select } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { EntityForm, type FieldDef } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { LOCK_LABEL, canCreateProjects, canWriteProject, isAdmin, roleLabel, useMe, useReloadMe } from "../access.ts";

interface ClientOpt { id: number; code: string; name: string; archived_at_UTC?: string | null; my_role?: string | null }

const baseFields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true, help: "Must be unique among active projects" },
  { key: "status", label: "Status", kind: "select", options: [
    { value: "draft", label: "Draft" }, { value: "in_review", label: "In review" }, { value: "approved", label: "Approved" },
  ] },
  { key: "problemStatement", label: "Problem statement", kind: "textarea" },
  { key: "desiredOutcome", label: "Desired outcome", kind: "textarea" },
  { key: "scope", label: "Scope", kind: "textarea" },
  { key: "outOfScope", label: "Out of scope", kind: "textarea" },
];

// The select gives a string; the API wants a number or null (= Unassigned).
function withClientId(vals: Record<string, unknown>): Record<string, unknown> {
  if (!("clientId" in vals)) return vals;
  const v = vals.clientId;
  return { ...vals, clientId: v == null || v === "" ? null : Number(v) };
}

const UNASSIGNED = "none";

export function ProjectList(): JSX.Element {
  const nav = useNavigate();
  const me = useMe();
  const reloadMe = useReloadMe();
  const [params, setParams] = useSearchParams();
  const filter = params.get("clientId") ?? "";          // "" = all, "none" = unassigned, else id
  const filterId = useId();
  const list = usePagedList<any>(filter ? `/api/v1/projects?clientId=${encodeURIComponent(filter)}` : "/api/v1/projects");
  const { rows, err, setErr } = list;
  const load = list.reload;
  const [creating, setCreating] = useState(params.get("new") === "1");
  const [editing, setEditing] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [clients, setClients] = useState<ClientOpt[]>([]);
  const mayCreate = canCreateProjects(me);

  useEffect(() => {
    const ac = new AbortController();
    api.get<ClientOpt[]>("/api/v1/clients?limit=1000&offset=0", { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setClients(r.filter((c) => c.archived_at_UTC == null).sort((a, b) => a.name.localeCompare(b.name))); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [setErr]);

  // Admins may put a project in any client; others only where they may create.
  const creatableClients = useMemo(() => isAdmin(me) ? clients
    : clients.filter((c) => c.my_role === "client_admin" || c.my_role === "editor"), [clients, me]);

  const fields = useMemo<FieldDef[]>(() => [
    baseFields[0]!,
    { key: "clientId", label: "Client / System", kind: "select",
      help: isAdmin(me) ? "Leave empty for Unassigned" : "A client where you are client admin or editor",
      options: creatableClients.map((c) => ({ value: String(c.id), label: `${c.code} — ${c.name}` })) },
    ...baseFields.slice(1),
  ], [creatableClients, me]);

  const createInitial = useMemo(() => {
    const cid = params.get("clientId");
    return cid && cid !== UNASSIGNED ? { clientId: cid } : undefined;
  }, [params]);

  // Coming from a client page: the client is fixed and shown, not picked.
  const createFields = useMemo<FieldDef[]>(() => {
    if (!createInitial) return fields;
    const c = clients.find((x) => String(x.id) === createInitial.clientId);
    return [
      baseFields[0]!,
      { key: "_client", label: "Client / System", kind: "custom",
        render: () => <div className="text-sm text-foreground">{c ? `${c.code} — ${c.name}` : `Client #${createInitial.clientId}`}</div> },
      ...baseFields.slice(1),
    ];
  }, [createInitial, fields, clients]);

  function setFilter(v: string) {
    setParams((p) => { const n = new URLSearchParams(p); if (v) n.set("clientId", v); else n.delete("clientId"); n.delete("new"); return n; });
    setEditing(null);
  }

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);

  // Group the page by client (Unassigned last).
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; clientId: number | null; name: string; rows: any[] }>();
    for (const r of visibleRows) {
      const key = r.client_id == null ? UNASSIGNED : String(r.client_id);
      if (!m.has(key)) m.set(key, { key, clientId: r.client_id ?? null, name: r.client_id == null ? "Unassigned" : (r.client_name ?? `Client #${r.client_id}`), rows: [] });
      m.get(key)!.rows.push(r);
    }
    return [...m.values()].sort((a, b) =>
      (a.clientId == null ? 1 : 0) - (b.clientId == null ? 1 : 0) || a.name.localeCompare(b.name));
  }, [visibleRows]);

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/projects/${id}/archive`); if (editing?.id === id) setEditing(null); load(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/projects/${id}/restore`); load(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const archivedCount = rows?.filter((r) => r.archived_at_UTC != null).length ?? 0;

  const actionColumn: ColumnDef = {
    key: "_actions", label: "",
    render: (r) => {
      if (!canWriteProject(me, r.id, r.my_role)) return null;
      const archived = r.archived_at_UTC != null;
      const working = busy === r.id;
      return (
        <div className="flex items-center justify-end gap-1">
          {/* A locked (or approved) project is edited from its own page after unlocking. */}
          {!archived && r.lock_state == null && (
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); setEditing(r); setCreating(false); }}>
              Edit
            </Button>
          )}
          {archived ? (
            <Button variant="secondary" disabled={working} onClick={(e) => { e.stopPropagation(); onRestore(r.id); }}>
              {working ? "…" : "Restore"}
            </Button>
          ) : (
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); onArchive(r.id); }}>
              {working ? "…" : "Archive"}
            </Button>
          )}
        </div>
      );
    },
  };

  const columns: ColumnDef[] = [
    { key: "stable_id", label: "ID", className: "tabnum" },
    { key: "name", label: "Name" },
    { key: "status", label: "Status", render: (r) => (
      <span className="flex flex-wrap items-center gap-1">
        <span>{r.status}</span>
        {r.lock_state && r.lock_state !== "approved" && <Pill tone="warning">{LOCK_LABEL[r.lock_state as "admin"]}</Pill>}
        {r.lock_state === "approved" && <Pill tone="success">locked</Pill>}
      </span>
    ) },
    { key: "my_role", label: "My role", render: (r) => r.my_role || isAdmin(me) ? <Pill>{roleLabel(r.my_role ?? "integration_manager")}</Pill> : "" },
    { key: "im_display_name", label: "Integration manager" },
    { key: "created_at_UTC", label: "Created" },
    actionColumn,
  ];

  return (
    <div>
      <ScreenHeader
        title="Projects"
        subtitle="Each project is one integration scope, grouped by client. Adding a new system/flow happens through the data — never through code."
        actions={
          <div className="flex items-center gap-2">
            <label htmlFor={filterId} className="text-xs text-foreground">Client</label>
            <Select id={filterId} value={filter} onChange={(e) => setFilter(e.target.value)} className="w-48">
              <option value="">All clients</option>
              <option value={UNASSIGNED}>Unassigned</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
            </Select>
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
              {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
            </label>
            {mayCreate && (
              <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>{creating ? "Cancel" : "New project"}</Button>
            )}
          </div>
        }
      />
      {err && <div className="mb-3"><ErrorBox>{err}</ErrorBox></div>}

      {mayCreate && creating && (
        <Card className="mb-4">
          <CardHeader>New project</CardHeader>
          <CardBody>
            <EntityForm
              key={createInitial?.clientId ?? "new"}
              fields={createFields}
              submitLabel="Create"
              onSubmit={async (vals) => {
                // Pre-filled client (from a client page) counts as chosen.
                const body = withClientId({ ...(createInitial ?? {}), ...vals });
                const p = await api.post<any>("/api/v1/projects", body as any);
                setCreating(false);
                reloadMe();             // the creator becomes integration manager
                nav(`/projects/${p.id}`);
              }}
            />
          </CardBody>
        </Card>
      )}

      {editing && (
        <Card className="mb-4">
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit project</span>
              {editing.stable_id && <Pill>{editing.stable_id}</Pill>}
              <span className="text-secondary tabnum">#{editing.id}</span>
              <Button variant="ghost" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              key={editing.id}
              fields={isAdmin(me) || creatableClients.length > 0 ? fields : baseFields}
              initial={rowToFormValues(editing, isAdmin(me) || creatableClients.length > 0 ? fields : baseFields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/projects/${editing.id}`, withClientId(vals) as any);
                setEditing(null);
                load();
              }}
            />
          </CardBody>
        </Card>
      )}

      {rows == null && !err ? <Loading /> : groups.length === 0 ? (
        <EntityTable rows={[]} columns={columns}
          emptyText={showArchived ? "No projects." : mayCreate ? "No active projects. Click ‘New project’." : "No projects you can see yet."} />
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.name} className="space-y-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                {g.clientId != null ? <Link className="underline" to={`/clients/${g.clientId}`}>{g.name}</Link> : g.name}
                <span className="rounded bg-elevated px-1.5 py-0.5 text-xs tabnum">{g.rows.length}</span>
              </h2>
              <EntityTable
                rows={g.rows}
                onRow={(r) => nav(`/projects/${r.id}`)}
                canOpen={(r) => r.archived_at_UTC == null}
                rowLabel={() => "Open project"}
                columns={columns}
              />
            </section>
          ))}
        </div>
      )}
      <div className="mt-3">
        <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading}
          onChange={(o) => { setEditing(null); list.setOffset(o); }} />
      </div>
    </div>
  );
}
