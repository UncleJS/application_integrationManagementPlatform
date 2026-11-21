// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { EntityForm, type FieldDef } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";

const fields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true, help: "Must be unique among active projects" },
  { key: "status", label: "Status", kind: "select", options: [
    { value: "draft", label: "Draft" }, { value: "in_review", label: "In review" }, { value: "approved", label: "Approved" },
  ] },
  { key: "problemStatement", label: "Problem statement", kind: "textarea" },
  { key: "desiredOutcome", label: "Desired outcome", kind: "textarea" },
  { key: "scope", label: "Scope", kind: "textarea" },
  { key: "outOfScope", label: "Out of scope", kind: "textarea" },
];

export function ProjectList(): JSX.Element {
  const nav = useNavigate();
  const list = usePagedList<any>("/api/v1/projects");
  const { rows, err, setErr } = list;
  const load = list.reload;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);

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
      const archived = r.archived_at_UTC != null;
      const working = busy === r.id;
      return (
        <div className="flex items-center justify-end gap-1">
          {!archived && (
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

  return (
    <div>
      <ScreenHeader
        title="Projects"
        subtitle="Each project is one integration scope. Adding a new system/flow happens through the data — never through code."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
              {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
            </label>
            <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>{creating ? "Cancel" : "New project"}</Button>
          </div>
        }
      />
      {err && <div className="mb-3"><ErrorBox>{err}</ErrorBox></div>}

      {creating && (
        <Card className="mb-4">
          <CardHeader>New project</CardHeader>
          <CardBody>
            <EntityForm
              fields={fields}
              submitLabel="Create"
              onSubmit={async (vals) => {
                const p = await api.post<any>("/api/v1/projects", vals as any);
                setCreating(false);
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
              fields={fields}
              initial={rowToFormValues(editing, fields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/projects/${editing.id}`, vals as any);
                setEditing(null);
                load();
              }}
            />
          </CardBody>
        </Card>
      )}

      {rows == null && !err ? <Loading /> : (
      <EntityTable
        rows={visibleRows}
        onRow={(r) => nav(`/projects/${r.id}`)}
        canOpen={(r) => r.archived_at_UTC == null}
        rowLabel={() => "Open project"}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "status", label: "Status" },
          { key: "created_at_UTC", label: "Created" },
          actionColumn,
        ]}
        emptyText={showArchived ? "No projects." : "No active projects. Click ‘New project’."}
      />
      )}
      <div className="mt-3">
        <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading}
          onChange={(o) => { setEditing(null); list.setOffset(o); }} />
      </div>
    </div>
  );
}
