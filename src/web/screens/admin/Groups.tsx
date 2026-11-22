// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: user groups. A group collects users so a client or project
// role can be given to all of them at once (on the client / project pages).
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../../api.ts";
import { usePagedList } from "../../usePagedList.ts";
import { Pager } from "../../components/Pager.tsx";
import { Modal } from "../../components/Modal.tsx";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Loading, Notice, ScreenHeader } from "../../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../../components/EntityTable.tsx";
import { EntityForm, type FieldDef } from "../../components/EntityForm.tsx";
import { PrincipalPicker, userLabel } from "../../components/PrincipalPicker.tsx";
import { rowToFormValues } from "../../rowMap.ts";

interface GroupRow {
  id: number;
  name: string;
  description?: string | null;
  member_count?: number;
  archived_at_UTC?: string | null;
  created_at_UTC?: string;
  [k: string]: unknown;
}

interface MemberRow { id: number; user_id: number; email: string; display_name?: string | null }

const fields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true, help: "Must be unique among active groups" },
  { key: "description", label: "Description", kind: "textarea" },
];

export function Groups(): JSX.Element {
  const [showArchived, setShowArchived] = useState(false);
  const list = usePagedList<GroupRow>(`/api/v1/admin/groups${showArchived ? "?includeArchived=true" : ""}`);
  const { rows, err, setErr } = list;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<GroupRow | null>(null);
  const [membersOf, setMembersOf] = useState<GroupRow | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(g: GroupRow, what: "archive" | "restore") {
    setBusy(g.id); setErr(null); setNotice(null);
    try { await api.post(`/api/v1/admin/groups/${g.id}/${what}`); setNotice(`${what === "archive" ? "Archived" : "Restored"} ${g.name}.`); list.reload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const columns: ColumnDef<GroupRow>[] = [
    { key: "name", label: "Name" },
    { key: "description", label: "Description" },
    ...(rows?.some((r) => r.member_count != null) ? [{ key: "member_count", label: "Members", className: "tabnum" }] : []),
    { key: "created_at_UTC", label: "Created", className: "tabnum" },
    {
      key: "_actions", label: "",
      render: (g) => (
        <div className="flex justify-end gap-1">
          {g.archived_at_UTC != null ? (
            <Button variant="secondary" disabled={busy === g.id} onClick={() => act(g, "restore")}>Restore</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setMembersOf(g)}>Members</Button>
              <Button variant="ghost" onClick={() => { setEditing(g); setCreating(false); }}>Edit</Button>
              <Button variant="ghost" disabled={busy === g.id} onClick={() => act(g, "archive")}>Archive</Button>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <ScreenHeader title="Groups"
        subtitle="Give a client or project role to a group on the client page or the project Access tab; every member gets it."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived
            </label>
            <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>{creating ? "Cancel" : "New group"}</Button>
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      {creating && (
        <Card>
          <CardHeader>New group</CardHeader>
          <CardBody>
            <EntityForm fields={fields} submitLabel="Create" onSubmit={async (vals) => {
              const g = await api.post<GroupRow>("/api/v1/admin/groups", vals as any);
              setCreating(false); list.reload();
              if (g?.id) setMembersOf(g);
            }} />
          </CardBody>
        </Card>
      )}
      {editing && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit group</span>
              <Button variant="ghost" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm key={editing.id} fields={fields} initial={rowToFormValues(editing, fields)} submitLabel="Save changes"
              onSubmit={async (vals) => { await api.patch(`/api/v1/admin/groups/${editing.id}`, vals as any); setEditing(null); list.reload(); }} />
          </CardBody>
        </Card>
      )}
      {rows == null && !err ? <Loading /> : (
        <EntityTable rows={(rows ?? []).filter((g) => showArchived || g.archived_at_UTC == null)} columns={columns}
          showArchived={showArchived} emptyText="No groups yet. Click ‘New group’." />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />

      <Modal open={membersOf != null} onClose={() => { setMembersOf(null); list.reload(); }} widthClass="max-w-2xl"
        title={membersOf ? `Members — ${membersOf.name}` : "Members"}>
        {membersOf && <GroupMembers group={membersOf} />}
      </Modal>
    </div>
  );
}

function GroupMembers({ group }: { group: GroupRow }): JSX.Element {
  const base = `/api/v1/admin/groups/${group.id}/members`;
  const [rows, setRows] = useState<MemberRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    api.get<MemberRow[]>(withPage(base, 1000, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [base, tick]);

  const memberIds = useMemo(() => new Set((rows ?? []).map((m) => m.user_id)), [rows]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); reload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-3 text-sm">
      {err && <ErrorBox>{err}</ErrorBox>}
      {rows == null ? (err ? null : <Loading />) : rows.length === 0 ? <Empty>No members yet.</Empty> : (
        <ul className="space-y-1">
          {rows.map((m) => (
            <li key={m.id} className="flex items-center gap-2 rounded-md border border-border bg-elevated px-2 py-1">
              <span className="flex-1">{userLabel(m)}</span>
              <Button variant="secondary" disabled={busy} aria-label={`Remove ${m.email}`}
                onClick={() => run(() => api.post(`${base}/${m.id}/archive`))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
        <PrincipalPicker type="user" value={pick} onChange={(id) => setPick(id)} disabled={busy} exclude={memberIds} />
        <Button disabled={busy || !pick} onClick={() => run(async () => { await api.post(base, { userId: Number(pick) }); setPick(""); })}>Add</Button>
      </div>
    </div>
  );
}
