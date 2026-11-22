// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { invalidateFk } from "../fk.ts";
import { endpointFields } from "../endpointFields.ts";
import { rowToFormValues } from "../rowMap.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill } from "./ui.tsx";
import { EntityTable, type ColumnDef } from "./EntityTable.tsx";
import { EntityForm } from "./EntityForm.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";
import { EnvOverlaysPanel } from "./EnvOverlaysPanel.tsx";

interface SystemRow {
  id: number;
  stable_id?: string;
  name?: string;
}

interface EndpointRow {
  id: number;
  name: string;
  mechanism: string;
  path_or_resource?: string | null;
  local_seq?: number;
  system_stable_id?: string;
  stable_id_dotted?: string;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}


function endpointId(r: EndpointRow): string {
  return r.stable_id_dotted ?? (r.system_stable_id && r.local_seq != null
    ? `${r.system_stable_id}.E${r.local_seq}` : `#${r.id}`);
}

function endpointLabel(r: EndpointRow): string {
  return `${endpointId(r)} — ${r.name}`;
}

export function EndpointsRowPanel({
  system, projectId,
}: { system: SystemRow; projectId: string }) {
  const [rows, setRows] = useState<EndpointRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();
  // Viewers and locked projects can browse endpoints but not change them.
  const canWrite = useCanWriteProject(projectId);

  // Deep link from the Map tab: ?system=<id>&endpoint=<id> opens this system's
  // endpoints window with that endpoint in the editor.
  const wantSystem = Number(params.get("system"));
  const wantEndpoint = Number(params.get("endpoint"));
  useEffect(() => {
    if (wantSystem !== system.id || !wantEndpoint) return;
    setEditId(wantEndpoint);
    setOpen(true);
    setParams((p) => { const n = new URLSearchParams(p); n.delete("system"); n.delete("endpoint"); return n; }, { replace: true });
  }, [wantSystem, wantEndpoint, system.id, setParams]);

  // Endpoints per system are a short list; fetch up to the API max.
  const listUrl = `/api/v1/systems/${system.id}/endpoints?limit=1000`;
  const acRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    setErr(null);
    try {
      const r = await api.get<EndpointRow[]>(listUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setRows(r); setErr(null); }
    }
    catch (e) { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); }
  }, [listUrl]);

  useEffect(() => {
    setRows(null);
    load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const active = useMemo(() => (rows ?? []).filter((r) => r.archived_at_UTC == null), [rows]);

  function afterMutate() {
    invalidateFk("endpoint", projectId);
    return load();
  }

  // Each endpoint links to this page's own deep link (handled above), which
  // opens this window with that endpoint in the editor.
  const summary = (
    <SummaryLinks title="Endpoints" emptyText="none yet"
      items={rows == null ? null : active.map((r) => ({
        key: r.id,
        label: endpointLabel(r),
        to: `?system=${system.id}&endpoint=${r.id}`,
      }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">{summary}</span>
        {err && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage endpoints" : "View endpoints"}
      </Button>
      <Modal
        open={open}
        label={`Endpoints for ${system.name ?? system.stable_id ?? "system"}`}
        onClose={() => { setOpen(false); setEditId(null); }}
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">Endpoints —</span>
            {system.stable_id && <Pill>{system.stable_id}</Pill>}
            <span>{system.name}</span>
          </div>
        }
      >
        <EndpointsManageBody
          systemId={system.id}
          projectId={projectId}
          rows={rows}
          onReload={afterMutate}
          initialEditId={editId}
          canWrite={canWrite}
        />
      </Modal>
    </div>
  );
}

function EndpointsManageBody({
  systemId, projectId, rows, onReload, initialEditId, canWrite,
}: {
  systemId: number;
  projectId: string;
  rows: EndpointRow[] | null;
  onReload: () => Promise<void>;
  initialEditId?: number | null;   // open this endpoint's editor once rows load
  canWrite: boolean;               // false: read-only list, no create/edit/archive/restore
}) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<EndpointRow | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const handledEditId = useRef<number | null>(null);

  useEffect(() => {
    // Cleared on close: let the same endpoint's link open its editor again.
    if (!initialEditId) { handledEditId.current = null; return; }
    if (!canWrite || !initialEditId || rows == null || handledEditId.current === initialEditId) return;
    handledEditId.current = initialEditId;
    const row = rows.find((r) => r.id === initialEditId);
    if (row && row.archived_at_UTC == null) { setEditing(row); setCreating(false); }
    else setErr(row ? `Endpoint #${initialEditId} is archived.` : `Endpoint #${initialEditId} not found on this system.`);
  }, [canWrite, initialEditId, rows]);
  const [busy, setBusy] = useState<number | null>(null);

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/endpoints/${id}/archive`); if (editing?.id === id) setEditing(null); await onReload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`/api/v1/endpoints/${id}/restore`); await onReload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);

  const archivedCount = rows?.filter((r) => r.archived_at_UTC != null).length ?? 0;

  const columns: ColumnDef<EndpointRow>[] = [
    { key: "id", label: "ID", className: "tabnum",
      render: (r) => r.stable_id_dotted ?? (r.system_stable_id && r.local_seq != null
        ? `${r.system_stable_id}.E${r.local_seq}` : `#${r.id}`) },
    { key: "name", label: "Name" },
    { key: "mechanism", label: "Mechanism" },
    { key: "path_or_resource", label: "Path / resource" },
    { key: "created_at_UTC", label: "Created" },
  ];

  const actionColumn: ColumnDef<EndpointRow> = {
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
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-1 text-xs text-foreground">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived
          {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
        </label>
        {canWrite && (
          <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>
            {creating ? "Cancel" : "New endpoint"}
          </Button>
        )}
      </div>

      {err && <ErrorBox>{err}</ErrorBox>}

      {canWrite && creating && (
        <Card>
          <CardHeader>New endpoint</CardHeader>
          <CardBody>
            <EntityForm
              fields={endpointFields}
              submitLabel="Create"
              onSubmit={async (vals) => {
                await api.post(`/api/v1/systems/${systemId}/endpoints`, vals as any);
                setCreating(false);
                await onReload();
              }}
            />
          </CardBody>
        </Card>
      )}

      {canWrite && editing && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit endpoint</span>
              {(editing.stable_id_dotted || (editing.system_stable_id && editing.local_seq != null)) && (
                <Pill>{editing.stable_id_dotted ?? `${editing.system_stable_id}.E${editing.local_seq}`}</Pill>
              )}
              <span className="text-secondary tabnum">#{editing.id}</span>
              <Button variant="primary" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              key={editing.id}
              fields={endpointFields}
              initial={rowToFormValues(editing, endpointFields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/endpoints/${editing.id}`, vals as any);
                setEditing(null);
                await onReload();
              }}
            />
          </CardBody>
        </Card>
      )}

      <EntityTable
        rows={visibleRows}
        columns={canWrite ? [...columns, actionColumn] : columns}
        onRow={canWrite ? (r) => { setEditing(r); setCreating(false); } : undefined}
        canOpen={(r) => r.archived_at_UTC == null}
        rowLabel={() => "Open to edit"}
        rowExtras={(r) => <EnvOverlaysPanel kind="endpoint" owner={{ id: r.id, name: r.name, stable_id_dotted: endpointId(r) }} projectId={projectId} />}
        emptyText={showArchived ? "No endpoints." : canWrite ? "No active endpoints. Click 'New endpoint' to add one." : "No active endpoints."}
      />
    </div>
  );
}
