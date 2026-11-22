// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// One record of a project entity (any schema in entitySchemas.ts) on its own
// page at `<path>/:id`. Close and Save return to the list view it was opened
// from (listNav.ts), so lists and record details never share a page.
import React, { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { invalidateFkForPath } from "../fk.ts";
import { Button, Card, CardBody, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";
import { rowToFormValues } from "../rowMap.ts";
import { useCanWriteProject } from "../access.ts";
import { useBackToList } from "../listNav.ts";

export const singular = (label: string) => label.replace(/s$/, "");

/**
 * Load one row. List endpoints are the source of truth for every schema (not
 * all entities have a GET-by-id route), so fetch the whole list once (API max)
 * and pick the id.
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
    api.get<any[]>(withPage(schema.listUrl(projectId), 1000, 0), { signal: ac.signal })
      .then((all) => { if (!ac.signal.aborted) setRow(all.find((r) => Number(r.id) === id) ?? null); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setErr(errorMessage(e)); setRow(null); } });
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
