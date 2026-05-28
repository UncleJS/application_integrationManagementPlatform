import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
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
  const [rows, setRows] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>("/api/v1/projects")); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, []);

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/projects/${id}/archive`); await load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/projects/${id}/restore`); await load(); }
    catch (e) { setErr((e as Error).message); }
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
      {err && <ErrorBox>{err}</ErrorBox>}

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
              <span className="text-foreground/70 tabnum">#{editing.id}</span>
              <Button variant="ghost" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              fields={fields}
              initial={rowToFormValues(editing, fields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/projects/${editing.id}`, vals as any);
                setEditing(null);
                await load();
              }}
            />
          </CardBody>
        </Card>
      )}

      <EntityTable
        rows={visibleRows}
        onRow={(r) => nav(`/projects/${r.id}`)}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "status", label: "Status" },
          { key: "created_at_UTC", label: "Created" },
          actionColumn,
        ]}
        emptyText={showArchived ? "No projects." : "No active projects. Click ‘New project’."}
      />
    </div>
  );
}
