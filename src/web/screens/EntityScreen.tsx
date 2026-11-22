// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { invalidateFkForPath } from "../fk.ts";
import { usePagedList, PAGE_LIMIT } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, ErrorBox, Loading, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";
import { useCanWriteProject } from "../access.ts";
import { useListView, useOpenRecord } from "../listNav.ts";

// Generic entity list screen — list + archive + restore + show-archived
// toggle. Records open on their own page (EntityDetail at `<path>/:id`) and
// New opens EntityCreate at `<path>/new`; Close there returns to this list
// with the same ?archived / ?offset view. Old `?open=<id>` links redirect to
// `<path>/<id>`. Used for every project-scoped entity registered in
// entitySchemas.ts. Per-entity DELETE buttons are intentionally absent: the
// global standard is archive-only. The route element is keyed by schema.path
// and the app shell keys by project, so state never leaks between screens.

// `embedded`: shown inside another page (e.g. an Overview tab), so record
// links are absolute (`/projects/:id/<path>/<id>`) instead of relative.
export function EntityScreen({ schema, embedded = false }: { schema: EntityScreenSchema; embedded?: boolean }): JSX.Element {
  const { projectId } = useParams();
  const view = useListView();
  const { showArchived, setShowArchived } = view;
  const list = usePagedList<any>(projectId ? schema.listUrl(projectId) : null, PAGE_LIMIT, view);
  // Viewers get a read-only list (the API refuses writes anyway).
  const canWrite = useCanWriteProject(projectId);
  const { rows, err, setErr } = list;
  const [busy, setBusy] = useState<number | null>(null);
  const [params] = useSearchParams();
  const openRecordRaw = useOpenRecord();
  const openRecord = React.useCallback((to: string, opts?: { replace?: boolean }) =>
    openRecordRaw(embedded ? `/projects/${projectId}/${schema.path}/${to}` : to, opts),
  [openRecordRaw, embedded, projectId, schema.path]);
  const openId = Number(params.get("open")) || null;

  // Old deep links (?open=<id>) now go to the record's own page.
  useEffect(() => {
    if (openId) openRecord(String(openId), { replace: true });
  }, [openId, openRecord]);

  const itemBase = (id: number) =>
    schema.itemUrl ? schema.itemUrl(projectId!, id) : `${schema.createUrl(projectId!)}/${id}`;

  function afterMutate() {
    if (projectId) invalidateFkForPath(schema.path, projectId);
    list.reload();
  }

  async function onArchive(id: number) {
    setBusy(id); setErr(null);
    try { await api.post(`${itemBase(id)}/archive`); afterMutate(); }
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
      const custom = schema.rowActions?.(r, {
        projectId: projectId!, open: () => openRecord(String(r.id)), reload: afterMutate, setErr,
      });
      if (custom !== undefined) return custom;
      const archived = r.archived_at_UTC != null;
      const working = busy === r.id;
      return (
        <div className="flex items-center justify-end gap-1">
          {!archived && (
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); openRecord(String(r.id)); }}>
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
          {canWrite && projectId && schema.headerActions?.({ projectId, reload: afterMutate })}
          {canWrite && <Button onClick={() => openRecord("new")}>New</Button>}
        </div>
      } />
      {err && <ErrorBox>{err}</ErrorBox>}

      {rows == null && !err ? <Loading /> : (
        <EntityTable
          rows={visibleRows}
          columns={canWrite ? [...schema.columns, actionColumn] : schema.columns}
          onRow={canWrite ? (r) => openRecord(String(r.id)) : undefined}
          canOpen={(r) => r.archived_at_UTC == null}
          rowLabel={() => "Open to edit"}
          emptyText={showArchived ? "No rows." : "No active rows. Toggle 'Show archived' to see archived items."}
          rowExtras={schema.rowExtras ? (r) => schema.rowExtras!(r, { projectId }) : undefined}
        />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading}
        onChange={list.setOffset} />
    </div>
  );
}
