// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useId, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, statusOf } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Input, Loading, Notice, ScreenHeader, Select } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";

type MemberRole = "editor" | "viewer";
const ROLES: MemberRole[] = ["editor", "viewer"];

interface MemberRow {
  id: number;
  user_id: number;
  email: string;
  display_name?: string | null;
  role: MemberRole;
  created_at_UTC: string;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

// Friendlier text for the statuses the members API uses.
function memberError(e: unknown, action: string): string {
  switch (statusOf(e)) {
    case 403: return `You don't have permission to ${action} (403). Only admins and project editors can manage members.`;
    case 404: return action === "add a member" ? `No user with that email exists (404).` : errorMessage(e);
    case 409: return `Conflict (409): ${(e as Error).message}`;
    default:  return errorMessage(e);
  }
}

export function Members(): JSX.Element {
  const { projectId } = useParams();
  const [showArchived, setShowArchived] = useState(false);
  const base = projectId ? `/api/v1/projects/${projectId}/members` : null;
  const list = usePagedList<MemberRow>(base ? `${base}${showArchived ? "?archived=true" : ""}` : null);
  const { rows, err, setErr } = list;
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("viewer");
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const emailId = useId();
  const roleId = useId();

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!base) return;
    setAdding(true); setAddErr(null); setNotice(null);
    try {
      const m = await api.post<MemberRow>(base, { email: email.trim(), role });
      setNotice(`Added ${m?.email ?? email} as ${m?.role ?? role}.`);
      setEmail("");
      list.reload();
    } catch (x) { setAddErr(memberError(x, "add a member")); }
    finally { setAdding(false); }
  }

  async function act(r: MemberRow, what: "archive" | "restore" | { role: MemberRole }) {
    if (!base) return;
    setBusy(r.id); setErr(null); setNotice(null);
    try {
      if (typeof what === "string") {
        await api.post(`${base}/${r.id}/${what}`);
        setNotice(`${what === "archive" ? "Removed" : "Restored"} ${r.email}.`);
      } else {
        await api.patch(`${base}/${r.id}`, { role: what.role });
        setNotice(`${r.email} is now ${what.role}.`);
      }
      list.reload();
    } catch (x) {
      setErr(memberError(x, typeof what === "string" ? `${what} members` : "change roles"));
    } finally { setBusy(null); }
  }

  const columns: ColumnDef<MemberRow>[] = [
    { key: "email", label: "Email" },
    { key: "display_name", label: "Name" },
    {
      key: "role", label: "Role",
      render: (r) => r.archived_at_UTC != null ? r.role : (
        <Select aria-label={`Role for ${r.email}`} value={r.role} disabled={busy === r.id} className="w-28"
          onChange={(e) => { const v = e.target.value as MemberRole; if (v !== r.role) act(r, { role: v }); }}>
          {ROLES.map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
      ),
    },
    { key: "created_at_UTC", label: "Added", className: "tabnum" },
    {
      key: "_actions", label: "",
      render: (r) => (
        <div className="flex justify-end">
          {r.archived_at_UTC != null ? (
            <Button variant="secondary" disabled={busy === r.id} onClick={() => act(r, "restore")}>{busy === r.id ? "…" : "Restore"}</Button>
          ) : (
            <Button variant="ghost" disabled={busy === r.id} onClick={() => act(r, "archive")}>{busy === r.id ? "…" : "Remove"}</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <ScreenHeader title="Members" subtitle="Who can see and change this project. Admins always have full access; editors can change data and run flows; viewers are read-only."
        actions={
          <label className="flex items-center gap-1 text-xs text-foreground">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Show removed
          </label>
        } />
      <Card>
        <CardHeader>Add member</CardHeader>
        <CardBody>
          <form onSubmit={add} className="flex flex-wrap items-end gap-3">
            <div className="flex min-w-64 flex-1 flex-col gap-1">
              <label htmlFor={emailId} className="text-xs text-foreground">User email</label>
              <Input id={emailId} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={roleId} className="text-xs text-foreground">Role</label>
              <Select id={roleId} value={role} onChange={(e) => setRole(e.target.value as MemberRole)} className="w-32">
                {ROLES.map((x) => <option key={x} value={x}>{x}</option>)}
              </Select>
            </div>
            <Button type="submit" disabled={adding || !email.trim()}>{adding ? "Adding…" : "Add"}</Button>
          </form>
          {addErr && <div className="mt-3"><ErrorBox>{addErr}</ErrorBox></div>}
        </CardBody>
      </Card>
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      <Card>
        <CardBody className="space-y-3">
          {rows == null ? (err ? null : <Loading />) : (
            <EntityTable rows={rows} columns={columns} showArchived={showArchived}
              emptyText={showArchived ? "No members." : "No active members yet."} />
          )}
          <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
        </CardBody>
      </Card>
    </div>
  );
}
