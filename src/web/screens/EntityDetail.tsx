// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// One record of a project entity (any schema in entitySchemas.ts) on its own
// page at `<path>/:id`. Close and Save return to the list view it was opened
// from (listNav.ts), so lists and record details never share a page.
import React, { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { invalidateFkForPath } from "../fk.ts";
import { Button, Card, CardBody, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";
import { rowToFormValues } from "../rowMap.ts";
import { useCanWriteProject } from "../access.ts";
import { useBackToList } from "../listNav.ts";

export const singular = (label: string) => label.replace(/s$/, "");

/**
 * Load one row by id. Every schema has a GET-by-id route at its item URL
 * (itemUrl, or `${createUrl}/:id` for the generic CRUD routes), returning the
 * same row shape as the list. A 404, or a row of another project, means "not
 * found in this project".
 */
function useEntityRow(schema: EntityScreenSchema, projectId: string | undefined, id: number) {
  const [row, setRow] = useState<any | null | undefined>(undefined); // undefined = loading, null = not found
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!projectId || !id) { setRow(null); return; }
    const ac = new AbortController();
    if (tick === 0) setRow(undefined);
    setErr(null);
    const url = schema.itemUrl ? schema.itemUrl(projectId, id) : `${schema.createUrl(projectId)}/${id}`;
    api.get<any>(url, { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        const otherProject = r?.project_id != null && String(r.project_id) !== String(projectId);
        setRow(r && Number(r.id) === id && !otherProject ? r : null);
      })
      .catch((e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        // 403/404: the row is not in this project (or not visible) → "not found".
        const st = statusOf(e);
        if (st === 404 || st === 403) { setRow(null); return; }
        setErr(errorMessage(e)); setRow(null);
      });
    return () => ac.abort();
  }, [schema, projectId, id, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { row, err, reload };
}

export function EntityDetail({ schema }: { schema: EntityScreenSchema }): JSX.Element {
  const { projectId, id: idParam } = useParams();
  const id = Number(idParam) || 0;
  const listPath = `/projects/${projectId}/${schema.path}`;
  const back = useBackToList(listPath);
  const canWrite = useCanWriteProject(projectId);
  const { row, err, reload } = useEntityRow(schema, projectId, id);
  const label = schema.singularLabel ?? singular(schema.label);
  const readOnly = !!row && !!schema.readOnlyRow?.(row);
  const extras = row && projectId && row.archived_at_UTC == null && schema.detailExtras
    ? schema.detailExtras(row, { projectId, canWrite, back, reload })
    : null;

  const itemBase = (rid: number) =>
    schema.itemUrl ? schema.itemUrl(projectId!, rid) : `${schema.createUrl(projectId!)}/${rid}`;

  const header = (
    <ScreenHeader title={`${canWrite && !readOnly ? "Edit" : ""} ${label}`.trim()} description={schema.description}
      subtitle={row ? `${row.stable_id ? `${row.stable_id} · ` : ""}#${row.id}` : undefined}
      actions={
        <div className="flex items-center gap-2">
          {row?.stable_id && <Pill>{row.stable_id}</Pill>}
          {row?.archived_at_UTC != null && <Pill tone="archived">archived</Pill>}
          <Button variant="primary" onClick={back}>Close</Button>
        </div>
      } />
  );

  let body: React.ReactNode;
  if (err) body = <ErrorBox>{err}</ErrorBox>;
  else if (row === undefined) body = <Loading />;
  else if (row === null) body = (
    <ErrorBox>{label} #{idParam} was not found in this project. <Link to={listPath} className="underline">Back to {schema.label}</Link></ErrorBox>
  );
  else if (row.archived_at_UTC != null) body = (
    <Notice>This {label.toLowerCase()} is archived. Restore it from the list (tick "Show archived") to edit it.</Notice>
  );
  else if (readOnly) body = extras;
  else if (!canWrite) body = <><Notice>You have read-only access to this project.</Notice>{extras}</>;
  else body = (
    <>
    <Card>
      <CardBody>
        <EntityForm
          key={row.id}
          fields={schema.fields}
          context={{ projectId, editingRow: row }}
          initial={rowToFormValues(row, schema.fields)}
          submitLabel="Save changes"
          onSubmit={async (vals) => {
            await api.patch(itemBase(row.id), vals as any);
            if (projectId) invalidateFkForPath(schema.path, projectId);
            back();
          }}
        />
      </CardBody>
    </Card>
    {extras}
    </>
  );

  return <div className="space-y-3">{header}{body}</div>;
}
