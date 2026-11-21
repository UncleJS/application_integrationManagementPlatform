// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: login users. Create (with a temporary password shown once),
// change global role, reset password, deactivate / restore, and see every
// grant a user holds with where it comes from.
import React, { useEffect, useId, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../../api.ts";
import { usePagedList } from "../../usePagedList.ts";
import { Pager } from "../../components/Pager.tsx";
import { Modal } from "../../components/Modal.tsx";
import { Button, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader, Select } from "../../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../../components/EntityTable.tsx";
import { GLOBAL_ROLES, roleLabel, useMe, type GlobalRole } from "../../access.ts";

interface UserRow {
  id: number;
  email: string;
  display_name?: string | null;
  role: GlobalRole;
  must_change_password?: boolean | number;
  last_login_at_UTC?: string | null;
  archived_at_UTC?: string | null;
  created_at_UTC?: string;
  [k: string]: unknown;
}

interface AccessRow {
  assignment_id: number;
  source: "direct" | "group";
  group_id?: number | null;
  group_name?: string | null;
  scope_type: "client" | "project";
  client_id?: number | null;
  client_name?: string | null;
  project_id?: number | null;
  project_name?: string | null;
  role: string;
}

function who(u: UserRow): string { return u.display_name || u.email; }

export function Users(): JSX.Element {
  const me = useMe();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const searchId = useId();

  useEffect(() => { const t = window.setTimeout(() => setQuery(q.trim()), 300); return () => window.clearTimeout(t); }, [q]);

  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (showArchived) params.set("includeArchived", "true");
  const qs = params.toString();
  const list = usePagedList<UserRow>(`/api/v1/admin/users${qs ? `?${qs}` : ""}`);
  const { rows, err, setErr } = list;
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ email: string; password: string; created: boolean } | null>(null);
  const [accessFor, setAccessFor] = useState<UserRow | null>(null);
  const [editFor, setEditFor] = useState<UserRow | null>(null);

  async function run(u: UserRow, fn: () => Promise<unknown>, ok: string) {
    setBusy(u.id); setErr(null); setNotice(null);
    try { await fn(); setNotice(ok); list.reload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  async function resetPassword(u: UserRow) {
    if (!window.confirm(`Reset the password of ${who(u)}? They must choose a new one at next sign-in.`)) return;
    setBusy(u.id); setErr(null); setNotice(null);
    try {
      const r = await api.post<{ tempPassword: string }>(`/api/v1/admin/users/${u.id}/reset-password`, {});
      setSecret({ email: u.email, password: r.tempPassword, created: false });
      list.reload();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const columns: ColumnDef<UserRow>[] = [
    { key: "email", label: "Email" },
    { key: "display_name", label: "Name" },
    {
      key: "role", label: "Global role",
      render: (u) => u.archived_at_UTC != null ? roleLabel(u.role) : (
        <Select aria-label={`Global role for ${u.email}`} value={u.role} className="w-28" disabled={busy === u.id}
          onChange={(e) => {
            const v = e.target.value as GlobalRole;
            if (v !== u.role) void run(u, () => api.patch(`/api/v1/admin/users/${u.id}`, { role: v }), `${who(u)} is now ${roleLabel(v)}.`);
          }}>
          {GLOBAL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
        </Select>
      ),
    },
    { key: "must_change_password", label: "Password", render: (u) => u.must_change_password ? <Pill tone="warning">temporary</Pill> : "" },
    { key: "last_login_at_UTC", label: "Last sign-in", className: "tabnum" },
    { key: "created_at_UTC", label: "Created", className: "tabnum" },
    {
      key: "_actions", label: "",
      render: (u) => (
        <div className="flex flex-wrap justify-end gap-1">
          <Button variant="ghost" onClick={() => setAccessFor(u)}>Access</Button>
          {u.archived_at_UTC != null ? (
            <Button variant="secondary" disabled={busy === u.id}
              onClick={() => run(u, () => api.post(`/api/v1/admin/users/${u.id}/restore`), `Restored ${who(u)}.`)}>Restore</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={busy === u.id} onClick={() => setEditFor(u)}>Edit</Button>
              <Button variant="ghost" disabled={busy === u.id} onClick={() => resetPassword(u)}>Reset password</Button>
              {u.id !== me.userId && (
                <Button variant="ghost" disabled={busy === u.id}
                  onClick={() => {
                    if (window.confirm(`Deactivate ${who(u)}? Their sessions end now.`))
                      void run(u, () => api.post(`/api/v1/admin/users/${u.id}/archive`), `Deactivated ${who(u)}.`);
                  }}>Deactivate</Button>
              )}
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <ScreenHeader title="Users" subtitle="Login users and their global role. Client and project roles are given on the client and project pages."
        actions={
          <div className="flex items-center gap-2">
            <label htmlFor={searchId} className="sr-only">Search users</label>
            <Input id={searchId} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" className="w-56" />
            <label className="flex items-center gap-1 text-xs text-foreground">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show deactivated
            </label>
            <Button onClick={() => setCreating(true)}>New user</Button>
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      {rows == null && !err ? <Loading /> : (
        <EntityTable rows={(rows ?? []).filter((u) => showArchived || u.archived_at_UTC == null)} columns={columns}
          showArchived={showArchived} emptyText={query ? "No users match." : "No users."} />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />

      <Modal open={creating} onClose={() => setCreating(false)} title="New user" widthClass="max-w-lg">
        <CreateUserForm onDone={(email, password) => {
          setCreating(false);
          setSecret({ email, password, created: true });
          list.reload();
        }} />
      </Modal>

      <Modal open={secret != null} onClose={() => setSecret(null)} title="Temporary password" widthClass="max-w-lg">
        {secret && <TempPassword {...secret} onClose={() => setSecret(null)} />}
      </Modal>

      <Modal open={editFor != null} onClose={() => setEditFor(null)} widthClass="max-w-lg"
        title={editFor ? `Edit — ${who(editFor)}` : "Edit user"}>
        {editFor && <EditUserForm user={editFor} onDone={() => { setNotice(`Saved ${editFor.email}.`); setEditFor(null); list.reload(); }} />}
      </Modal>

      <Modal open={accessFor != null} onClose={() => setAccessFor(null)} widthClass="max-w-3xl"
        title={accessFor ? `Access — ${who(accessFor)}` : "Access"}>
        {accessFor && <AccessList user={accessFor} />}
      </Modal>
    </div>
  );
}

function CreateUserForm({ onDone }: { onDone: (email: string, password: string) => void }): JSX.Element {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<GlobalRole>("viewer");
  const [temp, setTemp] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ids = { email: useId(), name: useId(), role: useId(), temp: useId() };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const body: Record<string, string> = { email: email.trim(), displayName: displayName.trim(), role };
      if (temp) body.tempPassword = temp;
      const r = await api.post<{ user: UserRow; tempPassword: string }>("/api/v1/admin/users", body);
      onDone(r.user?.email ?? email.trim(), r.tempPassword);
    } catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.email} className="text-xs text-foreground">Email</label>
        <Input id={ids.email} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className="text-xs text-foreground">Display name</label>
        <Input id={ids.name} required value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="off" />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.role} className="text-xs text-foreground">Global role</label>
        <Select id={ids.role} value={role} onChange={(e) => setRole(e.target.value as GlobalRole)}>
          {GLOBAL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
        </Select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.temp} className="text-xs text-foreground">Temporary password (optional — leave empty to generate one)</label>
        <Input id={ids.temp} type="text" value={temp} onChange={(e) => setTemp(e.target.value)} autoComplete="off" minLength={12} />
      </div>
      {err && <ErrorBox>{err}</ErrorBox>}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !email.trim() || !displayName.trim()}>{busy ? "Creating…" : "Create user"}</Button>
      </div>
    </form>
  );
}

function EditUserForm({ user, onDone }: { user: UserRow; onDone: () => void }): JSX.Element {
  const [email, setEmail] = useState(user.email);
  const [displayName, setDisplayName] = useState(user.display_name ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const emailId = useId(); const nameId = useId();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body: Record<string, string> = {};
    if (email.trim() !== user.email) body.email = email.trim();
    if (displayName.trim() !== (user.display_name ?? "")) body.displayName = displayName.trim();
    if (Object.keys(body).length === 0) { onDone(); return; }
    setBusy(true); setErr(null);
    try { await api.patch(`/api/v1/admin/users/${user.id}`, body); onDone(); }
    catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <div className="flex flex-col gap-1">
        <label htmlFor={emailId} className="text-xs text-foreground">Email</label>
        <Input id={emailId} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className="text-xs text-foreground">Display name</label>
        <Input id={nameId} required value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="off" />
      </div>
      {err && <ErrorBox>{err}</ErrorBox>}
      <div className="flex justify-end"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button></div>
    </form>
  );
}

function TempPassword({ email, password, created, onClose }: { email: string; password: string; created: boolean; onClose: () => void }): JSX.Element {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(password); setCopied(true); } catch { setCopied(false); }
  }
  return (
    <div className="space-y-3 text-sm">
      <p>{created ? "User created" : "Password reset"} for <b>{email}</b>. Give them this temporary password; they must change it at first sign-in.</p>
      <Notice>This is the only time the password is shown. Copy it now.</Notice>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-md border border-border bg-elevated px-2 py-1.5 font-mono text-foreground select-all">{password}</code>
        <Button variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
      </div>
      <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
    </div>
  );
}

function AccessList({ user }: { user: UserRow }): JSX.Element {
  const [rows, setRows] = useState<AccessRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api.get<AccessRow[]>(withPage(`/api/v1/admin/users/${user.id}/access`, 1000, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [user.id]);

  const keyed = (rows ?? []).map((r, i) => ({ ...r, id: `${r.assignment_id}-${i}` }));
  return (
    <div className="space-y-3 text-sm">
      <p>Global role: <Pill>{roleLabel(user.role)}</Pill>{user.role === "admin" && " — platform admins have full access everywhere."}</p>
      {err && <ErrorBox>{err}</ErrorBox>}
      {rows == null ? (err ? null : <Loading />) : (
        <EntityTable rows={keyed} showArchived={false} emptyText="No client or project roles."
          columns={[
            { key: "scope", label: "Scope", render: (r) => r.scope_type === "client"
              ? <span>Client: {r.client_name ?? `#${r.client_id}`}</span>
              : <span>Project: {r.project_name ?? `#${r.project_id}`}{r.client_name ? ` (${r.client_name})` : ""}</span> },
            { key: "role", label: "Role", render: (r) => roleLabel(r.role) },
            { key: "source", label: "Source", render: (r) => r.source === "group"
              ? <span>Group: {r.group_name ?? `#${r.group_id}`}</span> : <span>Direct</span> },
          ]} />
      )}
    </div>
  );
}
