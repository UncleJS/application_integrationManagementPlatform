// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, errorMessage, withPage } from "../api.ts";
import { invalidateFkForPath } from "../fk.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";
import { rowToFormValues } from "../rowMap.ts";
import { useCanWriteProject } from "../access.ts";

// Generic entity screen — list + create + edit + archive + restore + show-
// archived toggle. `?open=<id>` (used by the Map tab) opens that record's
// editor; the parameter is removed once handled so Close doesn't reopen it. Used for every project-scoped entity registered in
// entitySchemas.ts. Per-entity DELETE buttons are intentionally absent: the
// global standard is archive-only. The route element is keyed by schema.path
// and the app shell keys by project, so state never leaks between screens.

export function EntityScreen({ schema }: { schema: EntityScreenSchema }): JSX.Element {
  const { projectId } = useParams();
  const list = usePagedList<any>(projectId ? schema.listUrl(projectId) : null);
  // Viewers get a read-only list (the API refuses writes anyway).
  const canWrite = useCanWriteProject(projectId);
  const { rows, err, setErr } = list;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get("open")) || null;
  const editRef = useRef<HTMLDivElement | null>(null);
  const scrollToEdit = useRef(false);

  // Deep link: open the record named by ?open=<id>. It may be on a later page,
  // so fall back to one fetch of the whole list (API max) before giving up.
  useEffect(() => {
    if (!openId || !projectId || rows == null) return;
    let cancelled = false;
    (async () => {
      let row = rows.find((r) => Number(r.id) === openId);
      if (!row) {
        try {
          const all = await api.get<any[]>(withPage(schema.listUrl(projectId), 1000, 0));
          row = all.find((r) => Number(r.id) === openId);
        } catch (e) { if (!cancelled) setErr(errorMessage(e)); }
      }
      if (cancelled) return;
      if (row && row.archived_at_UTC == null) {
        scrollToEdit.current = true;
        setEditing(row); setCreating(false);
      } else if (row) {
        setErr(`Record #${openId} is archived. Tick "Show archived" to see it.`);
      } else {
        setErr(`Record #${openId} not found in this project.`);
      }
      setParams((p) => { const n = new URLSearchParams(p); n.delete("open"); return n; }, { replace: true });
    })();
    return () => { cancelled = true; };
  }, [openId, projectId, rows, schema, setErr, setParams]);

  useEffect(() => {
    if (editing && scrollToEdit.current) {
      scrollToEdit.current = false;
      editRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [editing]);

  const itemBase = (id: number) =>
    schema.itemUrl ? schema.itemUrl(projectId!, id) : `${schema.createUrl(projectId!)}/${id}`;

  function afterMutate() {
    if (projectId) invalidateFkForPath(schema.path, projectId);
    list.reload();
  }

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`${itemBase(id)}/archive`); if (editing?.id === id) setEditing(null); afterMutate(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }
  async function onRestore(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`${itemBase(id)}/restore`); afterMutate(); }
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
      <ScreenHeader title={schema.label} description={schema.description} actions={
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-foreground">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Show archived
            {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
          </label>
          {canWrite && <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>{creating ? "Cancel" : "New"}</Button>}
        </div>
      } />
      {err && <ErrorBox>{err}</ErrorBox>}

      {canWrite && creating && (
        <Card>
          <CardHeader>New {schema.label.replace(/s$/, "")}</CardHeader>
          <CardBody>
            <EntityForm
              fields={schema.fields}
              context={{ projectId, editingRow: undefined }}
              submitLabel="Create"
              onSubmit={async (vals) => {
                await api.post(schema.createUrl(projectId!), vals as any);
                setCreating(false);
                afterMutate();
              }}
            />
          </CardBody>
        </Card>
      )}

      {canWrite && editing && (
        <div ref={editRef}>
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit {schema.label.replace(/s$/, "")}</span>
              {editing.stable_id && <Pill>{editing.stable_id}</Pill>}
              <span className="text-secondary tabnum">#{editing.id}</span>
              <Button variant="secondary" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              key={editing.id}
              fields={schema.fields}
              context={{ projectId, editingRow: editing }}
              initial={rowToFormValues(editing, schema.fields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(itemBase(editing.id), vals as any);
                setEditing(null);
                afterMutate();
              }}
            />
          </CardBody>
        </Card>
        </div>
      )}

      {rows == null && !err ? <Loading /> : (
        <EntityTable
          rows={visibleRows}
          columns={canWrite ? [...schema.columns, actionColumn] : schema.columns}
          onRow={canWrite ? (r) => { setEditing(r); setCreating(false); } : undefined}
          canOpen={(r) => r.archived_at_UTC == null}
          rowLabel={() => "Open to edit"}
          emptyText={showArchived ? "No rows." : "No active rows. Toggle 'Show archived' to see archived items."}
          rowExtras={schema.rowExtras ? (r) => schema.rowExtras!(r, { projectId }) : undefined}
        />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading}
        onChange={(o) => { setEditing(null); list.setOffset(o); }} />
    </div>
  );
}
