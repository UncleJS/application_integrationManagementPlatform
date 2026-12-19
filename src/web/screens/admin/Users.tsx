// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin: every user, with or without sign-in. Create and edit contact
// details and channels, set the application role ("Project access only" = no
// application access, only client / project grants), allow or block login,
// reset the password (shown once), deactivate / restore, and see each user's
// grants and projects.
import React, { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../../api.ts";
import { usePagedList } from "../../usePagedList.ts";
import { Pager } from "../../components/Pager.tsx";
import { Modal } from "../../components/Modal.tsx";
import { Button, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader, Select, Textarea } from "../../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../../components/EntityTable.tsx";
import { ChannelsEditor, cleanChannels, primaryChannel, type ChannelValue } from "../../components/ChannelsEditor.tsx";
import { LoginPill } from "../../components/ProjectPeopleExtras.tsx";
import { GLOBAL_ROLES, roleLabel, useMe, type GlobalRole } from "../../access.ts";

const MIN_PASSWORD = 12;

interface UserRow {
  id: number;
  email: string;
  display_name: string;
  role: GlobalRole;
  login_enabled: boolean;
  phone?: string | null;
  org?: string | null;
  department?: string | null;
  notes?: string | null;
  channels?: Array<{ id: number; type: ChannelValue["type"]; handle: string; primary: boolean }>;
  project_count?: number;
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

interface ProjectRow {
  membership_id: number;
  project_id: number;
  stable_id?: string | null;
  name: string;
  project_archived_at_UTC?: string | null;
  client_id?: number | null;
  client_name?: string | null;
}

function who(u: Pick<UserRow, "display_name" | "email">): string { return u.display_name || u.email; }

export function Users(): JSX.Element {
  const me = useMe();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<"" | GlobalRole>("");
  const [login, setLogin] = useState<"" | "on" | "off">("");
  const [showArchived, setShowArchived] = useState(false);
  const ids = { search: useId(), role: useId(), login: useId() };

  useEffect(() => { const t = window.setTimeout(() => setQuery(q.trim()), 300); return () => window.clearTimeout(t); }, [q]);

  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (role) params.set("role", role);
  if (login) params.set("login", login);
  if (showArchived) params.set("includeArchived", "true");
  const qs = params.toString();
  const list = usePagedList<UserRow>(`/api/v1/admin/users${qs ? `?${qs}` : ""}`);
  const { rows, err, setErr } = list;
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ email: string; password: string; created: boolean; loginEnabled: boolean } | null>(null);
  const [accessFor, setAccessFor] = useState<UserRow | null>(null);
  const [editFor, setEditFor] = useState<UserRow | null>(null);

  async function run(u: UserRow, fn: () => Promise<unknown>, ok: string) {
    setBusy(u.id); setErr(null); setNotice(null);
    try { await fn(); setNotice(ok); list.reload(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  async function resetPassword(u: UserRow) {
    if (!window.confirm(`Reset the password of ${who(u)}? A new 50-character password is generated; they must choose their own at next sign-in.`)) return;
    setBusy(u.id); setErr(null); setNotice(null);
    try {
      const r = await api.post<{ tempPassword: string }>(`/api/v1/admin/users/${u.id}/reset-password`, {});
      setSecret({ email: u.email, password: r.tempPassword, created: false, loginEnabled: !!u.login_enabled });
      list.reload();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const columns: ColumnDef<UserRow>[] = [
    { key: "display_name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "org", label: "Org" },
    { key: "channels", label: "Channel", render: (u) => primaryChannel(u.channels) },
    {
      key: "role", label: "Application role",
      render: (u) => u.archived_at_UTC != null ? roleLabel(u.role) : (
        <Select aria-label={`Application role for ${u.email}`} value={u.role} className="w-44"
          disabled={busy === u.id || u.id === me.userId}
          title={u.id === me.userId ? "You can't change your own application role" : undefined}
          onChange={(e) => {
            const v = e.target.value as GlobalRole;
            if (v !== u.role) void run(u, () => api.patch(`/api/v1/admin/users/${u.id}`, { role: v }), `${who(u)} is now ${roleLabel(v)}.`);
          }}>
          {GLOBAL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
        </Select>
      ),
    },
    {
      key: "login_enabled", label: "Login",
      render: (u) => (
        <span className="flex flex-wrap items-center gap-1">
          <LoginPill on={!!u.login_enabled} />
          {u.login_enabled && u.must_change_password ? <Pill tone="warning">temporary password</Pill> : null}
        </span>
      ),
    },
    { key: "project_count", label: "Projects", className: "tabnum" },
    { key: "last_login_at_UTC", label: "Last sign-in", className: "tabnum" },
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
              {u.id !== me.userId && (
                <Button variant="ghost" disabled={busy === u.id}
                  onClick={() => run(u, () => api.patch(`/api/v1/admin/users/${u.id}`, { loginEnabled: !u.login_enabled }),
                    u.login_enabled ? `${who(u)} can no longer sign in.` : `${who(u)} can now sign in.`)}>
                  {u.login_enabled ? "Block login" : "Allow login"}
                </Button>
              )}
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
      <ScreenHeader title="Users"
        description="Everyone the platform knows about. Application role and login decide access; client and project roles are set on those pages."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={ids.search} className="sr-only">Search users</label>
            <Input id={ids.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or org" className="w-56" />
            <label htmlFor={ids.role} className="sr-only">Filter by application role</label>
            <Select id={ids.role} value={role} onChange={(e) => setRole(e.target.value as "" | GlobalRole)} className="w-44">
              <option value="">All roles</option>
              {GLOBAL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </Select>
            <label htmlFor={ids.login} className="sr-only">Filter by login</label>
            <Select id={ids.login} value={login} onChange={(e) => setLogin(e.target.value as "" | "on" | "off")} className="w-32">
              <option value="">Any login</option>
              <option value="on">Login on</option>
              <option value="off">Login off</option>
            </Select>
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
          showArchived={showArchived} emptyText={query || role || login ? "No users match." : "No users."} />
      )}
      <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />

      <Modal open={creating} onClose={() => setCreating(false)} title="New user" widthClass="max-w-2xl">
        {creating && (
          <UserForm onDone={(u, tempPassword) => {
            setCreating(false);
            if (tempPassword) setSecret({ email: u.email, password: tempPassword, created: true, loginEnabled: !!u.login_enabled });
            else setNotice(`Created ${who(u)}.`);
            list.reload();
          }} />
        )}
      </Modal>

      <Modal open={secret != null} onClose={() => setSecret(null)} title="Generated password" widthClass="max-w-2xl">
        {secret && <TempPassword {...secret} onClose={() => setSecret(null)} />}
      </Modal>

      <Modal open={editFor != null} onClose={() => setEditFor(null)} widthClass="max-w-2xl"
        title={editFor ? `Edit — ${who(editFor)}` : "Edit user"}>
        {editFor && (
          <UserForm user={editFor} self={editFor.id === me.userId}
            onDone={(u) => { setNotice(`Saved ${who(u)}.`); setEditFor(null); list.reload(); }} />
        )}
      </Modal>

      <Modal open={accessFor != null} onClose={() => setAccessFor(null)} widthClass="max-w-3xl"
        title={accessFor ? `Access — ${who(accessFor)}` : "Access"}>
        {accessFor && <AccessList user={accessFor} />}
      </Modal>
    </div>
  );
}

const toChannels = (u?: UserRow): ChannelValue[] =>
  (u?.channels ?? []).map((c) => ({ type: c.type, handle: c.handle, primary: !!c.primary }));

/** Create (no `user`) or edit a user. Edit sends only the changed fields. */
function UserForm({ user, self = false, onDone }: {
  user?: UserRow; self?: boolean; onDone: (u: UserRow, tempPassword?: string | null) => void;
}): JSX.Element {
  const editing = user != null;
  const [f, setF] = useState({
    email: user?.email ?? "",
    displayName: user?.display_name ?? "",
    phone: user?.phone ?? "",
    org: user?.org ?? "",
    department: user?.department ?? "",
    notes: user?.notes ?? "",
  });
  const [role, setRole] = useState<GlobalRole>(user?.role ?? "none");
  const [loginEnabled, setLoginEnabled] = useState<boolean>(user?.login_enabled ?? false);
  const [channels, setChannels] = useState<ChannelValue[]>(toChannels(user));
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = useId();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const contact: Record<string, unknown> = {
        email: f.email.trim(), displayName: f.displayName.trim(),
        phone: f.phone.trim() || null, org: f.org.trim() || null,
        department: f.department.trim() || null, notes: f.notes.trim() || null,
      };
      const ch = cleanChannels(channels);
      if (!editing) {
        const body: Record<string, unknown> = { ...contact, role, loginEnabled, channels: ch };
        for (const k of ["phone", "org", "department", "notes"]) if (body[k] == null) delete body[k];
        if (password) body.password = password;
        const r = await api.post<{ user: UserRow; tempPassword: string | null }>("/api/v1/admin/users", body);
        onDone(r.user, r.tempPassword);
        return;
      }
      const before: Record<string, unknown> = {
        email: user.email, displayName: user.display_name, phone: user.phone ?? null, org: user.org ?? null,
        department: user.department ?? null, notes: user.notes ?? null,
      };
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(contact)) if (v !== before[k]) body[k] = v;
      if (role !== user.role) body.role = role;
      if (loginEnabled !== !!user.login_enabled) body.loginEnabled = loginEnabled;
      if (JSON.stringify(ch) !== JSON.stringify(cleanChannels(toChannels(user)))) body.channels = ch;
      const r = Object.keys(body).length ? await api.patch<UserRow>(`/api/v1/admin/users/${user.id}`, body) : user;
      onDone(r);
    } catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  }

  const field = (k: keyof typeof f, label: string, opts: { required?: boolean; type?: string; help?: string } = {}) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${id}-${k}`} className="text-xs text-foreground">
        {label}{opts.required && <span aria-hidden="true" className="ml-1 text-danger">*</span>}
      </label>
      <Input id={`${id}-${k}`} type={opts.type ?? "text"} required={opts.required} value={f[k]} onChange={set(k)} autoComplete="off" />
      {opts.help && <span className="text-[11px] text-secondary">{opts.help}</span>}
    </div>
  );

  return (
    <form onSubmit={submit} className="grid grid-cols-1 gap-3 text-sm md:grid-cols-2">
      {field("displayName", "Name", { required: true })}
      {field("email", "Email", { required: true, type: "email" })}
      {field("phone", "Phone")}
      {field("org", "Organisation", editing ? {} : { help: "Empty: the platform's owner company." })}
      {field("department", "Department")}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-role`} className="text-xs text-foreground">Application role</label>
        <Select id={`${id}-role`} value={role} disabled={self} onChange={(e) => setRole(e.target.value as GlobalRole)}>
          {GLOBAL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
        </Select>
        <span className="text-[11px] text-secondary">
          {self ? "You can't change your own role." : "Project access only: no application access; only client and project roles apply."}
        </span>
      </div>
      <div className="flex flex-col gap-1 md:col-span-2">
        <span id={`${id}-ch`} className="text-xs text-foreground">Channels</span>
        <ChannelsEditor value={channels} onChange={setChannels} disabled={busy} labelledBy={`${id}-ch`} />
      </div>
      <div className="flex flex-col gap-1 md:col-span-2">
        <label htmlFor={`${id}-notes`} className="text-xs text-foreground">Notes / area of ownership</label>
        <Textarea id={`${id}-notes`} value={f.notes} onChange={set("notes")} />
      </div>
      <label className="flex items-center gap-2 text-foreground md:col-span-2">
        <input type="checkbox" checked={loginEnabled} disabled={self} onChange={(e) => setLoginEnabled(e.target.checked)} />
        Allow login
        <span className="text-[11px] text-secondary">
          {self ? "(you can't block your own login)" : "Off: the user exists for projects (People, RACI, roles) but can't sign in."}
        </span>
      </label>
      {!editing && (
        <div className="flex flex-col gap-1 md:col-span-2">
          <label htmlFor={`${id}-pw`} className="text-xs text-foreground">Password (optional)</label>
          <div className="flex items-center gap-2">
            <Input id={`${id}-pw`} className="flex-1" type={showPassword ? "text" : "password"} value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={MIN_PASSWORD} />
            <Button variant="secondary" aria-pressed={showPassword} aria-controls={`${id}-pw`}
              onClick={() => setShowPassword((v) => !v)}>{showPassword ? "Hide" : "Show"}</Button>
          </div>
          <span className="text-[11px] text-secondary">
            Leave empty to generate a random 50-character password (shown once). The user must change it at first sign-in.
          </span>
        </div>
      )}
      {err && <div className="md:col-span-2"><ErrorBox>{err}</ErrorBox></div>}
      <div className="flex justify-end md:col-span-2">
        <Button type="submit" disabled={busy || !f.email.trim() || !f.displayName.trim()}>
          {busy ? "Saving…" : editing ? "Save changes" : "Create user"}
        </Button>
      </div>
    </form>
  );
}

function TempPassword({ email, password, created, loginEnabled, onClose }: {
  email: string; password: string; created: boolean; loginEnabled: boolean; onClose: () => void;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(password); setCopied(true); } catch { setCopied(false); }
  }
  return (
    <div className="space-y-3 text-sm">
      <p>
        {created ? "User created" : "Password reset"} for <b>{email}</b>. This is their temporary password; they must
        change it at first sign-in.
        {!loginEnabled && " Their login is off: allow login before they can use it."}
      </p>
      <Notice>This is the only time the password is shown. Copy it now.</Notice>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded-md border border-border bg-elevated px-2 py-1.5 font-mono text-foreground select-all">{password}</code>
        <Button variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
      </div>
      <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
    </div>
  );
}

function AccessList({ user }: { user: UserRow }): JSX.Element {
  const [rows, setRows] = useState<AccessRow[] | null>(null);
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    const fail = (e: unknown) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); };
    api.get<AccessRow[]>(withPage(`/api/v1/admin/users/${user.id}/access`, 1000, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); }).catch(fail);
    api.get<ProjectRow[]>(`/api/v1/admin/users/${user.id}/projects`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setProjects(r); }).catch(fail);
    return () => ac.abort();
  }, [user.id]);

  const keyed = (rows ?? []).map((r, i) => ({ ...r, id: `${r.assignment_id}-${i}` }));
  const projectRows = (projects ?? []).map((p) => ({ ...p, id: p.membership_id }));
  return (
    <div className="space-y-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        Application role: <Pill>{roleLabel(user.role)}</Pill>
        <LoginPill on={!!user.login_enabled} />
        {user.role === "admin" && " Platform admins have full access everywhere."}
      </p>
      {err && <ErrorBox>{err}</ErrorBox>}
      <h3 className="text-xs font-semibold text-foreground">Client and project roles</h3>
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
      <h3 className="text-xs font-semibold text-foreground">On the People list of</h3>
      {projects == null ? (err ? null : <Loading />) : (
        <EntityTable rows={projectRows} showArchived={false} emptyText="Not on any project's People list."
          columns={[
            { key: "name", label: "Project", render: (p) => (
              <Link className="underline" to={`/projects/${p.project_id}/people/${user.id}`}>
                {p.stable_id ? `${p.stable_id} ` : ""}{p.name}
              </Link>
            ) },
            { key: "client_name", label: "Client" },
          ]} />
      )}
    </div>
  );
}
