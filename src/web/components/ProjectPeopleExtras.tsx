// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Project People tab: every entry is a user on the project's member list.
// "Add user" picks an existing user; "New" creates one (project access only,
// login off). Row actions remove / re-add the membership. The record page
// shows a read-only view when the viewer may not edit the user's contact
// details (only admins edit users who can sign in or have application access).
import React, { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { invalidateFk } from "../fk.ts";
import type { ColumnDef } from "./EntityTable.tsx";
import type { FieldDef } from "./EntityForm.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Input, Notice, Pill } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { PersonLinksRowPanel } from "./PersonLinksRowPanel.tsx";
import { channelLabel, primaryChannel } from "./ChannelsEditor.tsx";
import { isAdmin, roleLabel, useMe } from "../access.ts";

export interface MemberRow {
  id: number;
  email: string;
  display_name: string;
  role: string;
  login_enabled: boolean;
  phone?: string | null;
  org?: string | null;
  department?: string | null;
  notes?: string | null;
  channels?: Array<{ id: number; type: string; handle: string; primary: boolean }>;
  project_access?: string | null;
  contact_editable?: boolean;
  redacted_at_UTC?: string | null;
  user_archived_at_UTC?: string | null;
  membership_id: number;
  archived_at_UTC?: string | null;
  created_at_UTC?: string;
  [k: string]: unknown;
}

export const userFields: FieldDef[] = [
  { key: "displayName", label: "Name", kind: "text", required: true },
  { key: "email", label: "Email", kind: "text", required: true,
    help: "An existing user with this email is added as they are." },
  { key: "phone", label: "Phone", kind: "text" },
  { key: "org", label: "Organisation", kind: "text", help: "Empty: the project's client (or the platform's owner company when there is none)." },
  { key: "department", label: "Department", kind: "text" },
  { key: "channels", label: "Channels", kind: "channels" },
  { key: "notes", label: "Notes / area of ownership", kind: "textarea" },
];

/** Project access: Admin, the effective project role, or none. */
export function AccessPill({ row }: { row: Pick<MemberRow, "project_access"> }): JSX.Element {
  if (!row.project_access) return <span className="text-xs text-secondary">no access</span>;
  return <Pill>{roleLabel(row.project_access)}</Pill>;
}

export function LoginPill({ on }: { on: boolean }): JSX.Element {
  return on ? <Pill tone="success">login on</Pill> : <Pill tone="neutral">login off</Pill>;
}

export const memberColumns: ColumnDef<MemberRow>[] = [
  { key: "display_name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "org", label: "Org" },
  { key: "channels", label: "Channel", render: (r) => primaryChannel(r.channels) },
  { key: "project_access", label: "Project access", render: (r) => <AccessPill row={r} /> },
  { key: "login_enabled", label: "Login", render: (r) => <LoginPill on={!!r.login_enabled} /> },
];

// ── Add an existing user ─────────────────────────────────────────────────────

interface Candidate { id: number; display_name: string; email: string; org?: string | null; role: string; login_enabled: boolean }

const SHOW = 10;
const candSub = (c: Candidate) => [c.email, c.org].filter(Boolean).join(" · ");

function CandidatePicker({ projectId, value, onChange, disabled, refresh }: {
  projectId: string; value: Candidate | null; onChange: (c: Candidate | null) => void; disabled?: boolean; refresh: number;
}): JSX.Element {
  const searchId = useId();
  const listId = useId();
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<Candidate[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hi, setHi] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    const t = window.setTimeout(() => {
      const url = `/api/v1/projects/${projectId}/people/candidates?q=${encodeURIComponent(q.trim())}&limit=${SHOW}`;
      api.get<Candidate[]>(url, { signal: ac.signal })
        .then((rows) => { if (!ac.signal.aborted) { setErr(null); setHi(0); setLoading(false); setOpts(rows); } })
        .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setErr(errorMessage(e)); setLoading(false); } });
    }, 250);
    return () => { window.clearTimeout(t); ac.abort(); };
  }, [q, projectId, refresh]);

  const shown = (opts ?? []).slice(0, SHOW);
  // Keep the highlight on a real row even when the list shrinks or is empty.
  const hiAt = shown.length === 0 ? -1 : Math.min(Math.max(hi, 0), shown.length - 1);
  function choose(c: Candidate) { setQ(""); onChange(c); }

  if (value) {
    return (
      <div className="flex min-w-64 flex-1 flex-col gap-1">
        <span className="text-xs text-foreground">User</span>
        <div className="flex items-center gap-2 rounded-md border border-accent px-2 py-1 text-sm text-foreground">
          <span className="min-w-0 flex-1">
            <span className="font-medium">{value.display_name}</span>
            <span className="text-foreground/80"> · {candSub(value)}</span>
          </span>
          <LoginPill on={value.login_enabled} />
          <Button type="button" disabled={disabled} onClick={() => onChange(null)}>Change</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-64 flex-1 flex-col gap-1">
      <label htmlFor={searchId} className="text-xs text-foreground">Search users</label>
      <Input id={searchId} value={q} disabled={disabled} autoComplete="off" autoFocus
        // The listbox below is always rendered, so the combobox is always expanded.
        role="combobox" aria-expanded={true} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={hiAt >= 0 ? `${listId}-${shown[hiAt]!.id}` : undefined}
        placeholder="Type a name, email or organisation"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi(Math.max(0, Math.min(hiAt + 1, shown.length - 1))); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi(Math.max(hiAt - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); const o = hiAt >= 0 ? shown[hiAt] : undefined; if (o) choose(o); }
        }} />
      <ul id={listId} role="listbox" aria-label="Matching users"
        className="max-h-72 overflow-y-auto rounded-md border border-border text-sm">
        {opts == null || (loading && shown.length === 0) ? (
          <li className="px-2 py-1 text-foreground">Searching…</li>
        ) : shown.length === 0 ? (
          <li className="px-2 py-1 text-foreground">No users{q.trim() ? ` match “${q.trim()}”` : ""} who aren't on this project yet. Use New to create one.</li>
        ) : shown.map((c, i) => (
          <li key={c.id} id={`${listId}-${c.id}`} role="option" aria-selected={i === hiAt}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setHi(i)}
            onClick={() => { if (!disabled) choose(c); }}
            className={`flex cursor-pointer items-center gap-2 px-2 py-1 text-foreground ${i === hiAt ? "bg-elevated" : ""}`}>
            <span className="min-w-0 flex-1">
              <span className="font-medium">{c.display_name}</span>
              <span className="block truncate text-xs text-foreground/80">{candSub(c)}</span>
            </span>
            <LoginPill on={c.login_enabled} />
          </li>
        ))}
        {shown.length >= SHOW && (
          <li className="px-2 py-1 text-xs text-foreground">Showing the first {SHOW} — type more to narrow down.</li>
        )}
      </ul>
      {err && <span className="text-xs text-danger">{err}</span>}
    </div>
  );
}

function code(e: unknown): string | undefined {
  const d = (e as { details?: any } | null)?.details;
  return (d && typeof d === "object" ? (d.code ?? d.error) : undefined) ?? (e as Error | null)?.message;
}

/** "Add user" button + dialog for the People tab header. */
export function AddUser({ projectId, onAdded }: { projectId: string; onAdded: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<Candidate | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  function close() { setOpen(false); setPick(null); setErr(null); setNotice(null); }

  async function add() {
    if (!pick) return;
    setBusy(true); setErr(null); setNotice(null);
    try {
      await api.post(`/api/v1/projects/${projectId}/people`, { userId: pick.id });
      setNotice(`Added ${pick.display_name} to the project.`);
      setPick(null);
      setRefresh((r) => r + 1);
      invalidateFk("person", projectId);
      onAdded();
    } catch (e) {
      setErr(statusOf(e) === 409 && code(e) === "already_member" ? `${pick.display_name} is already on this project.` : errorMessage(e));
    } finally { setBusy(false); }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Add user</Button>
      <Modal open={open} onClose={close} widthClass="max-w-2xl" title="Add user to project">
        {open && (
          <div className="space-y-3 text-sm text-foreground">
            <p>
              Pick a user to add to this project's People list. Being on the list gives no access by itself:
              project roles are granted on the Project roles tab.
            </p>
            {err && <ErrorBox>{err}</ErrorBox>}
            {notice && <Notice>{notice}</Notice>}
            <div className="flex flex-wrap items-start gap-2">
              <CandidatePicker projectId={projectId} value={pick} onChange={setPick} disabled={busy} refresh={refresh} />
              <Button className="mt-5" disabled={busy || !pick} onClick={() => void add()}>{busy ? "Adding…" : "Add to project"}</Button>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" onClick={close}>Close</Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

// ── Row actions and record page ──────────────────────────────────────────────

/** List-row actions: Open + Remove for members, Re-add for former members. */
export function MemberRowActions({ row, projectId, onOpen, onDone, onError }: {
  row: MemberRow; projectId: string; onOpen: () => void; onDone: () => void; onError: (msg: string | null) => void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  const former = row.archived_at_UTC != null;
  async function act(path: "archive" | "restore") {
    setBusy(true); onError(null);
    try {
      await api.post(`/api/v1/projects/${projectId}/people/${row.id}/${path}`);
      invalidateFk("person", projectId);
      onDone();
    } catch (err) { onError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  return (
    <div className="flex items-center justify-end gap-1">
      {former ? (
        <Button variant="secondary" disabled={busy || row.user_archived_at_UTC != null}
          onClick={(e) => { e.stopPropagation(); void act("restore"); }}>{busy ? "…" : "Re-add"}</Button>
      ) : (
        <>
          <Button variant="ghost" disabled={busy} onClick={(e) => { e.stopPropagation(); onOpen(); }}>Open</Button>
          <Button variant="ghost" disabled={busy} title="Remove from this project"
            onClick={(e) => {
              e.stopPropagation();
              if (window.confirm(`Remove ${row.display_name} from this project? Their existing links stay; the user is not deleted.`)) void act("archive");
            }}>{busy ? "…" : "Remove"}</Button>
        </>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }): JSX.Element | null {
  if (children == null || children === "") return null;
  return (
    <div className="flex gap-2">
      <dt className="w-32 shrink-0 text-xs text-secondary">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </div>
  );
}

export function UserFacts({ row }: { row: MemberRow }): JSX.Element {
  return (
    <dl className="space-y-1 text-sm">
      <Fact label="Name">{row.display_name}</Fact>
      <Fact label="Email">{row.email}</Fact>
      <Fact label="Phone">{row.phone}</Fact>
      <Fact label="Organisation">{row.org}</Fact>
      <Fact label="Department">{row.department}</Fact>
      <Fact label="Channels">
        {row.channels?.length ? (
          <ul>{row.channels.map((c) => <li key={c.id}>{channelLabel(c.type)}: {c.handle}{c.primary ? " (primary)" : ""}</li>)}</ul>
        ) : null}
      </Fact>
      <Fact label="Notes"><span className="whitespace-pre-wrap">{row.notes}</span></Fact>
    </dl>
  );
}

/** Record-page content: access summary, read-only facts when not editable, and the user's links. */
export function MemberDetailExtras({ row, projectId }: { row: MemberRow; projectId: string }): JSX.Element {
  const me = useMe();
  return (
    <div className="space-y-3">
      <Card>
        <CardHeader>Access</CardHeader>
        <CardBody className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>Application role: <Pill>{roleLabel(row.role)}</Pill></span>
            <span>On this project: <AccessPill row={row} /></span>
            <LoginPill on={!!row.login_enabled} />
          </div>
          <p className="text-xs text-secondary">
            Project roles are granted on the Project roles tab. Sign-in and application roles are managed
            {isAdmin(me) ? <> in <Link className="underline" to="/admin/users">Admin › Users</Link>.</> : " by a platform admin (Admin › Users)."}
          </p>
        </CardBody>
      </Card>
      {!row.contact_editable && (
        <Card>
          <CardHeader>Contact</CardHeader>
          <CardBody className="space-y-2">
            <Notice>
              {row.role !== "none" || row.login_enabled
                ? "This user can sign in or has application access, so only a platform admin edits their details."
                : "Only the integration manager or a platform admin edits this user's details."}
            </Notice>
            <UserFacts row={row} />
          </CardBody>
        </Card>
      )}
      <Card>
        <CardHeader>On this project</CardHeader>
        <CardBody><PersonLinksRowPanel person={row} projectId={projectId} /></CardBody>
      </Card>
    </div>
  );
}
