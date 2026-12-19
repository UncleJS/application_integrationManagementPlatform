// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { useListView, useOpenRecord } from "../listNav.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, ErrorBox, Loading, Pill, ScreenHeader, Select } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { LOCK_LABEL, canCreateProjects, canWriteProject, isAdmin, roleLabel, useMe } from "../access.ts";
import { UNASSIGNED, useClientOptions } from "./projectFields.ts";

// Project form fields and helpers live in projectFields.ts (shared with
// ProjectCreate and ProjectOverview).

export function ProjectList(): JSX.Element {
  const nav = useNavigate();
  const openRecord = useOpenRecord();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const view = useListView();
  const { showArchived, setShowArchived } = view;
  const filter = params.get("clientId") ?? "";          // "" = all, "none" = unassigned, else id
  const filterId = useId();
  const list = usePagedList<any>(filter ? `/api/v1/projects?clientId=${encodeURIComponent(filter)}` : "/api/v1/projects", undefined, view);
  const { rows, err, setErr } = list;
  const load = list.reload;
  const [busy, setBusy] = useState<number | null>(null);
  const clients = useClientOptions(setErr);
  const mayCreate = canCreateProjects(me);

  // Old links (/projects?new=1&clientId=…) now open the New project page.
  const legacyNew = params.get("new") === "1";
  useEffect(() => {
    if (!legacyNew) return;
    const cid = params.get("clientId");
    nav(`/projects/new${cid ? `?clientId=${encodeURIComponent(cid)}` : ""}`, { replace: true });
  }, [legacyNew, params, nav]);

  function setFilter(v: string) {
    setParams((p) => { const n = new URLSearchParams(p); if (v) n.set("clientId", v); else n.delete("clientId"); n.delete("new"); n.delete("offset"); return n; }, { replace: true });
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
      (a.clientId == null ? 1 : 0) - (b.clientId == null ? 1 : 0) || a.name.localeCompare(b.name, "en"));
  }, [visibleRows]);

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/projects/${id}/archive`); load(); }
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
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); openRecord(`/projects/${r.id}?tab=description&edit=1`); }}>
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
        description="Integration projects, one scope each, grouped by client."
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
              <Button onClick={() => openRecord(filter && filter !== UNASSIGNED ? `/projects/new?clientId=${encodeURIComponent(filter)}` : "/projects/new")}>New project</Button>
            )}
          </div>
        }
      />
      {err && <div className="mb-3"><ErrorBox>{err}</ErrorBox></div>}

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
                onRow={(r) => openRecord(`/projects/${r.id}`)}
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
          onChange={list.setOffset} />
      </div>
    </div>
  );
}
