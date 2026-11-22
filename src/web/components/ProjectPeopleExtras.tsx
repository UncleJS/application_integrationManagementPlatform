// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Project People tab additions for central contacts (client / global people
// and platform users): "Add from directory", the row actions and record page
// of a shared contact (read-only here, "Remove from project"), and "Share…"
// to turn a project's own contact into a client or global one.
import React, { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { invalidateFk } from "../fk.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Input, Notice, Pill } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { PersonFacts } from "./PeopleDirectory.tsx";
import { PersonLinksRowPanel } from "./PersonLinksRowPanel.tsx";
import { isAdmin, isClientAdmin, useMe } from "../access.ts";
import { directoryPath, isCentral, SCOPE_LABEL, type PersonRow } from "../personFields.ts";

// ── Directory search ─────────────────────────────────────────────────────────

export type DirectoryCandidate =
  | { kind: "person"; personId: number; scope_type: "global" | "client"; full_name: string; email?: string | null; org?: string | null }
  | { kind: "user"; userId: number; display_name?: string | null; email?: string | null; personId: number | null };

const SHOW = 10;

const candKey = (c: DirectoryCandidate) => (c.kind === "person" ? `p${c.personId}` : `u${c.userId}`);
export const candName = (c: DirectoryCandidate) =>
  c.kind === "person" ? c.full_name : (c.display_name || c.email || `user #${c.userId}`);
function candSub(c: DirectoryCandidate): string {
  const bits = c.kind === "person" ? [c.email, c.org] : [c.display_name ? c.email : null];
  return bits.filter(Boolean).join(" · ");
}

export function CandidatePill({ c }: { c: DirectoryCandidate }): JSX.Element {
  if (c.kind === "user") return <Pill tone="cyan">Platform user</Pill>;
  return c.scope_type === "global" ? <Pill tone="violet">Global</Pill> : <Pill tone="teal">Client</Pill>;
}

/**
 * Type-ahead over GET /projects/:projectId/people/directory (debounced, 10
 * results): central contacts and platform users not yet on the project.
 * Modelled on PrincipalPicker. `refresh` re-runs the search (after an add).
 */
export function DirectoryPicker({ projectId, value, onChange, disabled, refresh = 0 }: {
  projectId: string;
  value: DirectoryCandidate | null;
  onChange: (c: DirectoryCandidate | null) => void;
  disabled?: boolean;
  refresh?: number;
}): JSX.Element {
  const searchId = useId();
  const listId = useId();
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<DirectoryCandidate[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hi, setHi] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    const t = window.setTimeout(() => {
      const url = `/api/v1/projects/${projectId}/people/directory?q=${encodeURIComponent(q.trim())}&limit=${SHOW}`;
      api.get<DirectoryCandidate[]>(url, { signal: ac.signal })
        .then((rows) => {
          if (ac.signal.aborted) return;
          setErr(null); setHi(0); setLoading(false); setOpts(rows);
        })
        .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setErr(errorMessage(e)); setLoading(false); } });
    }, 250);
    return () => { window.clearTimeout(t); ac.abort(); };
  }, [q, projectId, refresh]);

  const shown = (opts ?? []).slice(0, SHOW);

  function choose(c: DirectoryCandidate) { setQ(""); onChange(c); }

  if (value) {
    return (
      <div className="flex min-w-64 flex-1 flex-col gap-1">
        <span className="text-xs text-foreground">Contact</span>
        <div className="flex items-center gap-2 rounded-md border border-accent px-2 py-1 text-sm text-foreground">
          <CandidatePill c={value} />
          <span className="min-w-0 flex-1">
            <span className="font-medium">{candName(value)}</span>
            {candSub(value) && <span className="text-foreground/80"> · {candSub(value)}</span>}
          </span>
          <Button type="button" disabled={disabled} onClick={() => onChange(null)}>Change</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-64 flex-1 flex-col gap-1">
      <label htmlFor={searchId} className="text-xs text-foreground">Search the directory</label>
      <Input id={searchId} value={q} disabled={disabled} autoComplete="off" autoFocus
        role="combobox" aria-expanded={shown.length > 0} aria-controls={listId}
        aria-activedescendant={shown[hi] ? `${listId}-${candKey(shown[hi])}` : undefined}
        placeholder="Type a name, email or organisation"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, shown.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); const o = shown[hi]; if (o) choose(o); }
        }} />
      <ul id={listId} role="listbox" aria-label="Matching contacts"
        className="max-h-72 overflow-y-auto rounded-md border border-border text-sm">
        {opts == null || (loading && shown.length === 0) ? (
          <li className="px-2 py-1 text-foreground">Searching…</li>
        ) : shown.length === 0 ? (
          <li className="px-2 py-1 text-foreground">No matching contacts or users{q.trim() ? ` for “${q.trim()}”` : ""} that aren't on this project yet.</li>
        ) : shown.map((c, i) => (
          <li key={candKey(c)} id={`${listId}-${candKey(c)}`} role="option" aria-selected={i === hi}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setHi(i)}
            onClick={() => { if (!disabled) choose(c); }}
            className={`flex cursor-pointer items-center gap-2 px-2 py-1 text-foreground ${i === hi ? "bg-elevated" : ""}`}>
            <span className="min-w-0 flex-1">
              <span className="font-medium">{candName(c)}</span>
              {candSub(c) && <span className="block truncate text-xs text-foreground/80">{candSub(c)}</span>}
            </span>
            <CandidatePill c={c} />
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

// ── Add from directory ──────────────────────────────────────────────────────

function code(e: unknown): string | undefined {
  const d = (e as { details?: any } | null)?.details;
  return (d && typeof d === "object" ? (d.code ?? d.error) : undefined) ?? (e as Error | null)?.message;
}

function addError(e: unknown, who: string): string {
  if (statusOf(e) === 409 && code(e) === "already_member") return `${who} is already on this project.`;
  if (statusOf(e) === 422) return `${who} can't be added to this project (not in this project's client or global directory). ${errorMessage(e)}`;
  if (statusOf(e) === 409) return `Could not add ${who}: ${errorMessage(e)} (is the project locked?)`;
  return errorMessage(e);
}

/** "Add from directory" button + dialog for the People tab header. */
export function AddFromDirectory({ projectId, onAdded }: { projectId: string; onAdded: () => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<DirectoryCandidate | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  function close() { setOpen(false); setPick(null); setErr(null); setNotice(null); }

  async function add() {
    if (!pick) return;
    const who = candName(pick);
    setBusy(true); setErr(null); setNotice(null);
    try {
      const body = pick.kind === "person" ? { personId: pick.personId } : { userId: pick.userId };
      await api.post<{ membershipId: number; personId: number }>(`/api/v1/projects/${projectId}/people/members`, body);
      setNotice(`Added ${who} to the project.`);
      setPick(null);
      setRefresh((r) => r + 1);
      invalidateFk("person", projectId);
      onAdded();
    } catch (e) { setErr(addError(e, who)); }
    finally { setBusy(false); }
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Add from directory</Button>
      <Modal open={open} onClose={close} widthClass="max-w-2xl" title="Add from directory">
        {open && (
          <div className="space-y-3 text-sm text-foreground">
            <p>
              Pick a client or global contact, or a platform user, to add to this project. Shared contacts are
              edited in their directory; on this project you give them project roles, systems and RACI.
            </p>
            {err && <ErrorBox>{err}</ErrorBox>}
            {notice && <Notice>{notice}</Notice>}
            <div className="flex flex-wrap items-start gap-2">
              <DirectoryPicker projectId={projectId} value={pick} onChange={setPick} disabled={busy} refresh={refresh} />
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

// ── Shared (central) rows ───────────────────────────────────────────────────

async function removeMembership(projectId: string, row: PersonRow): Promise<void> {
  if (row.membership_id == null) throw new Error("This contact has no membership on this project.");
  await api.post(`/api/v1/projects/${projectId}/people/members/${row.membership_id}/archive`);
  invalidateFk("person", projectId);
}

const confirmRemove = (row: PersonRow) =>
  window.confirm(`Remove ${row.full_name} from this project? The contact stays in its ${SCOPE_LABEL[row.scope_type ?? "project"].toLowerCase()} directory.`);

/** List-row actions for a shared contact: Open and Remove (no Edit / Archive). */
export function CentralRowActions({ row, projectId, onOpen, onDone, onError }: {
  row: PersonRow; projectId: string; onOpen: () => void; onDone: () => void; onError: (msg: string | null) => void;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center justify-end gap-1">
      <Button variant="ghost" disabled={busy} onClick={(e) => { e.stopPropagation(); onOpen(); }}>Open</Button>
      <Button variant="ghost" disabled={busy || row.membership_id == null} title="Remove from this project"
        onClick={async (e) => {
          e.stopPropagation();
          if (!confirmRemove(row)) return;
          setBusy(true); onError(null);
          try { await removeMembership(projectId, row); onDone(); }
          catch (err) { onError(errorMessage(err)); }
          finally { setBusy(false); }
        }}>
        {busy ? "…" : "Remove"}
      </Button>
    </div>
  );
}

/** Record-page content for a person: the shared notice + read-only view, or Share… for own people. */
export function PersonDetailExtras({ row, projectId, canWrite, back, reload }: {
  row: PersonRow; projectId: string; canWrite: boolean; back: () => void; reload: () => void;
}): JSX.Element | null {
  if (isCentral(row)) return <CentralPersonView row={row} projectId={projectId} canWrite={canWrite} back={back} />;
  if (!canWrite) return null;
  return <SharePerson row={row} projectId={projectId} reload={reload} />;
}

function CentralPersonView({ row, projectId, canWrite, back }: {
  row: PersonRow; projectId: string; canWrite: boolean; back: () => void;
}): JSX.Element {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const scope = SCOPE_LABEL[row.scope_type ?? "project"];
  const path = directoryPath(row);
  // The global directory is in the admin area (platform admins only).
  const canFollow = path != null && (row.scope_type !== "global" || isAdmin(me));

  async function remove() {
    if (!confirmRemove(row)) return;
    setBusy(true); setErr(null);
    try { await removeMembership(projectId, row); back(); }
    catch (e) { setErr(errorMessage(e)); setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <Notice>
        This contact is shared ({scope}).{" "}
        {canFollow
          ? <>Edit it in <Link to={path!} className="underline">the {scope.toLowerCase()} directory</Link>.</>
          : row.scope_type === "global"
            ? <>Edit it in the global directory (platform admins).</>
            : <>Edit it in the client's People directory.</>}
        {" "}Changes there show on every project that uses it.
      </Notice>
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <span>Contact</span>
            {canWrite && (
              <Button variant="danger" disabled={busy || row.membership_id == null} onClick={() => void remove()}>
                {busy ? "Removing…" : "Remove from project"}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardBody><PersonFacts row={row} /></CardBody>
      </Card>
      <Card>
        <CardHeader>On this project</CardHeader>
        <CardBody><PersonLinksRowPanel person={row} projectId={projectId} /></CardBody>
      </Card>
    </div>
  );
}

function SharePerson({ row, projectId, reload }: { row: PersonRow; projectId: string; reload: () => void }): JSX.Element | null {
  const me = useMe();
  const [clientId, setClientId] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.get<{ client_id?: number | null }>(`/api/v1/projects/${projectId}`, { signal: ac.signal })
      .then((p) => { if (!ac.signal.aborted) setClientId(p.client_id ?? null); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setClientId(null); });
    return () => ac.abort();
  }, [projectId]);

  const mayClient = clientId != null && isClientAdmin(me, clientId);
  const mayGlobal = isAdmin(me);
  if (clientId === undefined || (!mayClient && !mayGlobal)) return null;

  async function promote(scope: "client" | "global") {
    const where = scope === "client"
      ? "the client's directory: every project of this client can add it"
      : "the global directory: every project can add it";
    if (!window.confirm(`Share ${row.full_name}? It moves to ${where}. It stays on this project with its roles and links, and from then on it is edited in that directory.`)) return;
    setBusy(true); setErr(null);
    try {
      await api.post(`/api/v1/projects/${projectId}/people/${row.id}/promote`, { scope });
      invalidateFk("person", projectId);
      reload();
    } catch (e) { setErr(errorMessage(e)); setBusy(false); }
  }

  return (
    <Card>
      <CardHeader>Share…</CardHeader>
      <CardBody className="space-y-2 text-sm">
        <p>
          This contact belongs to this project only. Make it central so other projects can pick it from the
          directory instead of creating a duplicate.
        </p>
        {err && <ErrorBox>{err}</ErrorBox>}
        <div className="flex flex-wrap gap-2">
          {mayClient && <Button variant="secondary" disabled={busy} onClick={() => void promote("client")}>Share with the client</Button>}
          {mayGlobal && <Button variant="secondary" disabled={busy} onClick={() => void promote("global")}>Make global</Button>}
        </div>
      </CardBody>
    </Card>
  );
}
