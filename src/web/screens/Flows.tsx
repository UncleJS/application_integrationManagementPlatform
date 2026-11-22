// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { usePagedList, PAGE_LIMIT } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, ErrorBox, Loading, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import type { FieldDef } from "../components/EntityForm.tsx";
import { FLOW_DIRECTION, FLOW_DIRECTION_LABEL, FLOW_TRIGGER_TYPE } from "../../shared/enums.ts";
import { useCanWriteProject } from "../access.ts";
import { FlowLinkRowPanel } from "../components/FlowLinkRowPanel.tsx";
import { useListView, useOpenRecord } from "../listNav.ts";
import { fkCol } from "../entitySchemas.ts";

const opt = (values: readonly string[]) => values.map((v) => ({ value: v, label: v }));

// Shared with FlowCreate (POST) and FlowDetail (PATCH); both send the form
// values as-is.
export const flowFields: FieldDef[] = [
  // Two-column form: Name | Direction, then Endpoint A (left) | Endpoint B (right).
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "direction", label: "Direction", kind: "select",
    options: FLOW_DIRECTION.map((v) => ({ value: v, label: FLOW_DIRECTION_LABEL[v] })),
    help: "Which way data moves between Endpoint A and Endpoint B." },
  { key: "endpointAId", label: "Endpoint A", kind: "fk", fkKind: "endpoint",
    help: "Side A of the direction (e.g. the endpoint the data is read from)." },
  { key: "endpointBId", label: "Endpoint B", kind: "fk", fkKind: "endpoint",
    help: "Side B of the direction (e.g. the endpoint the data is written to)." },
  { key: "triggerType", label: "Trigger", kind: "select", required: true, options: opt(FLOW_TRIGGER_TYPE) },
  { key: "triggerCron", label: "Cron (when schedule/poll)", kind: "text", placeholder: "@daily | @hourly | */5 * * * *" },
  { key: "triggerEndpointId", label: "Trigger endpoint (when webhook)", kind: "fk", fkKind: "endpoint" },
  { key: "operationTypes", label: "Operations", kind: "text", placeholder: "upsert" },
  { key: "expectedVolume", label: "Expected volume / run", kind: "number" },
  { key: "notes", label: "Notes", kind: "textarea" },
];

export function Flows(): JSX.Element {
  const { projectId } = useParams();
  const openRecord = useOpenRecord();
  const view = useListView();
  const { showArchived, setShowArchived } = view;
  const list = usePagedList<any>(projectId ? `/api/v1/projects/${projectId}/flows` : null, PAGE_LIMIT, view);
  // Viewers and locked projects get a read-only list; opening a flow still works.
  const canWrite = useCanWriteProject(projectId);
  const { rows, err, setErr } = list;
  const [busy, setBusy] = useState<number | null>(null);
  const load = list.reload;

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/flows/${id}/archive`); load(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/flows/${id}/restore`); load(); }
    catch (e) { setErr(errorMessage(e)); }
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
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); openRecord(`${r.id}?tab=details`); }}>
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
      <ScreenHeader title="Flows" description="Integration pipelines, triggered by schedule, webhook, poll or on demand."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
              {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
            </label>
            {canWrite && <Button onClick={() => openRecord("new")}>New flow</Button>}
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}

      {rows == null && !err ? <Loading /> : (
      <EntityTable
        rows={visibleRows}
        onRow={(r) => openRecord(String(r.id))}
        canOpen={(r) => r.archived_at_UTC == null}
        rowLabel={() => "Open flow"}
        rowExtras={projectId ? (r) => (
          <div className="space-y-1">
            <FlowLinkRowPanel flow={r} projectId={projectId} kind="mapping" />
            <FlowLinkRowPanel flow={r} projectId={projectId} kind="connection" />
          </div>
        ) : undefined}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "trigger_type", label: "Trigger" },
          { key: "trigger_cron", label: "Cron" },
          fkCol("endpoint_a_id", "Endpoint A", "endpoint"),
          { key: "direction", label: "Dir",
            render: (r) => FLOW_DIRECTION_LABEL[r.direction as keyof typeof FLOW_DIRECTION_LABEL] ?? r.direction },
          fkCol("endpoint_b_id", "Endpoint B", "endpoint"),
          { key: "expected_volume", label: "Vol", className: "tabnum" },
          { key: "created_at_UTC", label: "Created" },
          ...(canWrite ? [actionColumn] : []),
        ]}
        emptyText={showArchived ? "No flows." : canWrite ? "No active flows. Click ‘New flow’." : "No active flows."}
      />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading}
        onChange={list.setOffset} />
    </div>
  );
}
