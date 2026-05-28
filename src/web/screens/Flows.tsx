import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { EntityForm, type FieldDef } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";

const fields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "direction", label: "Direction", kind: "select", options: [
    { value: "a_to_b", label: "A → B" }, { value: "b_to_a", label: "B → A" }, { value: "bidirectional", label: "↔" },
  ] },
  { key: "triggerType", label: "Trigger", kind: "select", required: true, options: [
    { value: "schedule", label: "Schedule" }, { value: "webhook", label: "Webhook" },
    { value: "poll", label: "Poll" }, { value: "on_demand", label: "On demand" },
  ] },
  { key: "triggerCron", label: "Cron (when schedule/poll)", kind: "text", placeholder: "@daily | @hourly | */5 * * * *" },
  { key: "triggerEndpointId", label: "Trigger endpoint (when webhook)", kind: "fk", fkKind: "endpoint" },
  { key: "operationTypes", label: "Operations", kind: "text", placeholder: "upsert" },
  { key: "expectedVolume", label: "Expected volume / run", kind: "number" },
  { key: "notes", label: "Notes", kind: "textarea" },
];

export function Flows(): JSX.Element {
  const { projectId } = useParams();
  const nav = useNavigate();
  const [rows, setRows] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>(`/api/v1/projects/${projectId}/flows`)); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); setCreating(false); setEditing(null); }, [projectId]);

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/flows/${id}/archive`); await load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/flows/${id}/restore`); await load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  }

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);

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
    <div className="space-y-3">
      <ScreenHeader title="Flows" subtitle="Pipelines the engine runs. Triggered by schedule, webhook, poll, or on-demand."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
              {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
            </label>
            <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>{creating ? "Cancel" : "New flow"}</Button>
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}

      {creating && (
        <Card>
          <CardHeader>New flow</CardHeader>
          <CardBody>
            <EntityForm
              fields={fields}
              context={{ projectId }}
              submitLabel="Create"
              onSubmit={async (vals) => {
                await api.post(`/api/v1/projects/${projectId}/flows`, vals as any);
                setCreating(false); await load();
              }}
            />
          </CardBody>
        </Card>
      )}

      {editing && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit flow</span>
              {editing.stable_id && <Pill>{editing.stable_id}</Pill>}
              <span className="text-foreground/70 tabnum">#{editing.id}</span>
              <Button variant="ghost" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              fields={fields}
              context={{ projectId }}
              initial={rowToFormValues(editing, fields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/flows/${editing.id}`, vals as any);
                setEditing(null); await load();
              }}
            />
          </CardBody>
        </Card>
      )}

      <EntityTable
        rows={visibleRows}
        onRow={(r) => { if (r.archived_at_UTC == null) nav(`${r.id}`); }}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "trigger_type", label: "Trigger" },
          { key: "trigger_cron", label: "Cron" },
          { key: "direction", label: "Dir" },
          { key: "expected_volume", label: "Vol", className: "tabnum" },
          { key: "created_at_UTC", label: "Created" },
          actionColumn,
        ]}
        emptyText={showArchived ? "No flows." : "No active flows. Click ‘New flow’."}
      />
    </div>
  );
}
