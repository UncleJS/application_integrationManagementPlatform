// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Central contacts (people shared between projects): the list, New and record
// pages of one directory. A directory is either global (/api/v1/people) or one
// client's (/api/v1/clients/:clientId/people). Projects pick these people on
// their People tab ("Add from directory") instead of creating duplicates.
import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf, withPage } from "../api.ts";
import { usePagedList, PAGE_LIMIT } from "../usePagedList.ts";
import { useBackToList, useListView, useOpenRecord, useReplaceRecord } from "../listNav.ts";
import { Pager } from "./Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "./ui.tsx";
import { EntityTable, type ColumnDef } from "./EntityTable.tsx";
import { EntityForm, type FieldDef } from "./EntityForm.tsx";
import { formatUTCToLocal } from "./DateTimeInput.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { personFields, SCOPE_LABEL, type PersonRow, type PersonScope } from "../personFields.ts";

const SCOPE_TONE: Record<PersonScope, "neutral" | "teal" | "violet"> = { project: "neutral", client: "teal", global: "violet" };

export function ScopePill({ scope }: { scope: PersonScope | string | null | undefined }): JSX.Element {
  const s = (scope === "client" || scope === "global" ? scope : "project") as PersonScope;
  return <Pill tone={SCOPE_TONE[s]}>{SCOPE_LABEL[s]}</Pill>;
}

export const scopeColumn: ColumnDef<PersonRow> = {
  key: "scope_type", label: "Scope", render: (r) => <ScopePill scope={r.scope_type} />,
};

/** One directory: where its API lives and where its pages are. */
export interface PeopleDirectoryDef {
  apiBase: string;            // /api/v1/people or /api/v1/clients/:id/people
  listPath: string;           // page that shows the list (Close returns here)
  recordPath: (id: number | "new") => string;
  noun: string;               // "global contact", "client contact"
  fields?: FieldDef[];        // form fields; defaults to personFields
}

const listColumns: ColumnDef<PersonRow>[] = [
  { key: "id", label: "#", className: "tabnum" },
  { key: "full_name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "org", label: "Org" },
  { key: "department", label: "Department" },
  { key: "created_at_UTC", label: "Created", className: "tabnum" },
];

/** The list with Show archived, New, Edit / Archive / Restore. */
export function DirectoryPeopleList({ dir, canWrite, header }: {
  dir: PeopleDirectoryDef; canWrite: boolean; header?: (actions: React.ReactNode) => React.ReactNode;
}): JSX.Element {
  const view = useListView();
  const { showArchived, setShowArchived } = view;
  const list = usePagedList<PersonRow>(`${dir.apiBase}?includeArchived=true`, PAGE_LIMIT, view);
  const { rows, err, setErr } = list;
  const openRecord = useOpenRecord();
  const [busy, setBusy] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(p: PersonRow, what: "archive" | "restore") {
    setBusy(p.id); setErr(null); setNotice(null);
    try {
      await api.post(`${dir.apiBase}/${p.id}/${what}`);
      setNotice(`${what === "archive" ? "Archived" : "Restored"} ${p.full_name}.`);
      list.reload();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const visible = useMemo(
    () => (rows ?? []).filter((r) => showArchived || r.archived_at_UTC == null), [rows, showArchived]);
  const archivedCount = rows?.filter((r) => r.archived_at_UTC != null).length ?? 0;

  const actionColumn: ColumnDef<PersonRow> = {
    key: "_actions", label: "",
    render: (p) => (
      <div className="flex justify-end gap-1">
        {p.archived_at_UTC != null ? (
          <Button variant="secondary" disabled={busy === p.id} onClick={(e) => { e.stopPropagation(); void act(p, "restore"); }}>
            {busy === p.id ? "…" : "Restore"}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={(e) => { e.stopPropagation(); openRecord(dir.recordPath(p.id)); }}>Edit</Button>
            <Button variant="ghost" disabled={busy === p.id} onClick={(e) => { e.stopPropagation(); void act(p, "archive"); }}>
              {busy === p.id ? "…" : "Archive"}
            </Button>
          </>
        )}
      </div>
    ),
  };

  const actions = (
    <div className="flex items-center gap-2">
      <label className="flex items-center gap-1 text-xs text-foreground">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
        Show archived
        {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
      </label>
      {canWrite && <Button onClick={() => openRecord(dir.recordPath("new"))}>New</Button>}
    </div>
  );

  return (
    <div className="space-y-3">
      {header ? header(actions) : <div className="flex justify-end">{actions}</div>}
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      {rows == null && !err ? <Loading /> : (
        <EntityTable rows={visible} columns={canWrite ? [...listColumns, actionColumn] : listColumns}
          showArchived={showArchived}
          onRow={(p) => openRecord(dir.recordPath(p.id))} canOpen={(p) => p.archived_at_UTC == null}
          rowLabel={() => (canWrite ? "Open to edit" : "Open")}
          emptyText={showArchived ? "No contacts." : `No active ${dir.noun}s yet.${canWrite ? " Click ‘New’." : ""}`} />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
    </div>
  );
}

export function DirectoryPersonCreate({ dir, canWrite, title, description }: {
  dir: PeopleDirectoryDef; canWrite: boolean; title: string; description: string;
}): JSX.Element {
  const back = useBackToList(dir.listPath);
  const replaceRecord = useReplaceRecord();
  return (
    <div className="space-y-3">
      <ScreenHeader title={title} description={description}
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      {!canWrite ? <Notice>You can't add contacts to this directory.</Notice> : (
        <Card>
          <CardHeader>{title}</CardHeader>
          <CardBody>
            <EntityForm fields={dir.fields ?? personFields} submitLabel="Create" onSubmit={async (vals) => {
              const p = await api.post<PersonRow>(dir.apiBase, vals as any);
              if (p?.id != null) replaceRecord(dir.recordPath(p.id)); else back();
            }} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}

interface UsedOnProject { project_id: number; stable_id?: string | null; name: string; client_id?: number | null; membership_id?: number | null }

/** Record page: edit (or read-only details), archive / restore, and the projects using this person. */
export function DirectoryPersonDetail({ dir, personId, canWrite, description }: {
  dir: PeopleDirectoryDef; personId: string | undefined; canWrite: boolean; description: string;
}): JSX.Element {
  const back = useBackToList(dir.listPath);
  const [row, setRow] = useState<PersonRow | null>(null);
  const [err, setErr] = useState<{ status?: number; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const url = `${dir.apiBase}/${personId}`;

  useEffect(() => {
    const ac = new AbortController();
    setErr(null);
    api.get<PersonRow>(url, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRow(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr({ status: statusOf(e), message: errorMessage(e) }); });
    return () => ac.abort();
  }, [url, tick]);

  if (err?.status === 404) {
    return (
      <div className="space-y-3">
        <ErrorBox>Contact #{personId} was not found in this directory. <Link to={dir.listPath} className="underline">Back to the list</Link></ErrorBox>
      </div>
    );
  }
  if (err && !row) return <ErrorBox>{err.message}</ErrorBox>;
  if (!row) return <Loading />;
  const archived = row.archived_at_UTC != null;

  async function act(what: "archive" | "restore") {
    setBusy(true); setErr(null); setNotice(null);
    try {
      await api.post(`${url}/${what}`);
      setNotice(what === "archive" ? `Archived ${row!.full_name}.` : `Restored ${row!.full_name}.`);
      setTick((t) => t + 1);
    } catch (e) { setErr({ status: statusOf(e), message: errorMessage(e) }); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <ScreenHeader title={row.full_name} description={description} subtitle={`#${row.id}`}
        actions={
          <div className="flex items-center gap-2">
            <ScopePill scope={row.scope_type ?? (dir.apiBase.includes("/clients/") ? "client" : "global")} />
            {row.user_id != null && <Pill tone="cyan">Platform user</Pill>}
            {archived && <Pill tone="archived">archived</Pill>}
            {canWrite && (archived
              ? <Button variant="secondary" disabled={busy} onClick={() => void act("restore")}>{busy ? "…" : "Restore"}</Button>
              : <Button variant="ghost" disabled={busy} onClick={() => void act("archive")}>{busy ? "…" : "Archive"}</Button>)}
            <Button variant="primary" onClick={back}>Close</Button>
          </div>
        } />
      {err && <ErrorBox>{err.message}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      {archived ? (
        <Notice>This contact is archived. Restore it to edit it.</Notice>
      ) : canWrite ? (
        <Card>
          <CardHeader>Edit contact</CardHeader>
          <CardBody>
            <EntityForm key={`${row.id}-${tick}`} fields={dir.fields ?? personFields} initial={rowToFormValues(row, dir.fields ?? personFields)} submitLabel="Save changes"
              onSubmit={async (vals) => { await api.patch(url, vals as any); back(); }} />
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader>Contact</CardHeader>
          <CardBody><PersonFacts row={row} /></CardBody>
        </Card>
      )}
      <UsedOnProjects url={`${url}/projects`} personId={row.id} tick={tick} />
    </div>
  );
}

/** Read-only details of one person. */
export function PersonFacts({ row }: { row: PersonRow }): JSX.Element {
  const facts: [string, React.ReactNode][] = [
    ["Full name", row.full_name], ["Email", row.email], ["Phone", row.phone], ["Channel", row.channel],
    ["Organisation", row.org], ["Department", row.department], ["Notes", row.notes],
    ["Created", row.created_at_UTC ? formatUTCToLocal(row.created_at_UTC) : null],
    ["Updated", row.updated_at_UTC ? formatUTCToLocal(row.updated_at_UTC) : null],
  ];
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm text-foreground">
      {facts.filter(([, v]) => v != null && v !== "").map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="font-semibold">{k}</dt>
          <dd className="whitespace-pre-wrap tabnum">{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function UsedOnProjects({ url, personId, tick }: { url: string; personId: number; tick: number }): JSX.Element {
  const [rows, setRows] = useState<UsedOnProject[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setErr(null);
    api.get<UsedOnProject[]>(withPage(url, 1000, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [url, tick]);
  return (
    <Card>
      <CardHeader>
        Used on projects {rows && <span className="rounded bg-elevated px-1.5 py-0.5 text-xs tabnum">{rows.length}</span>}
      </CardHeader>
      <CardBody>
        {err ? <ErrorBox>{err}</ErrorBox> : rows == null ? <Loading /> : (
          <EntityTable rows={rows.map((r) => ({ ...r, id: r.project_id }))} showArchived={false}
            emptyText="No project uses this contact yet. Add it on a project's People tab (Add from directory)."
            columns={[
              { key: "stable_id", label: "ID", className: "tabnum" },
              {
                key: "name", label: "Project",
                render: (p) => <Link to={`/projects/${p.project_id}/people/${personId}`} className="underline">{p.name}</Link>,
              },
            ]} />
        )}
      </CardBody>
    </Card>
  );
}
