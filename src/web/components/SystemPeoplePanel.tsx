// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// People attached to a system, each with a role (Manager, SME, Backup SME).
// A system can have any number of each, and one person can hold several roles.
// Removing a person archives the link; adding them again creates a new link.
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { SYSTEM_PERSON_ROLE, type SystemPersonRole } from "../../shared/enums.ts";
import { Button, Empty, ErrorBox, Loading, Pill, Select } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { Link } from "react-router-dom";
import { SummaryLinks } from "./SummaryLinks.tsx";

// Opens the person's record on the People tab.
const personUrl = (projectId: string, personId: number) => `/projects/${projectId}/people?open=${personId}`;

const ALL = 1000; // API max page size.
const SUMMARY_LIMIT = 3;

export const ROLE_LABEL: Record<SystemPersonRole, string> = {
  manager: "Manager",
  sme: "SME",
  backup_sme: "Backup SME",
};

function roleLabel(r: string): string {
  return (ROLE_LABEL as Record<string, string>)[r] ?? r;
}

function roleRank(r: string): number {
  const i = (SYSTEM_PERSON_ROLE as readonly string[]).indexOf(r);
  return i < 0 ? SYSTEM_PERSON_ROLE.length : i;
}

interface SystemRow { id: number; stable_id?: string; name?: string }

interface LinkRow {
  id: number;
  person_id: number;
  responsibility: string;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
}

interface PersonRow { id: number; full_name: string; archived_at_UTC?: string | null }

export function SystemPeoplePanel({ system, projectId }: { system: SystemRow; projectId: string }): JSX.Element {
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const acRef = useRef<AbortController | null>(null);
  // Viewers and locked projects can see the people but not change the links.
  const canWrite = useCanWriteProject(projectId);
  const listUrl = withPage(`/api/v1/systems/${system.id}/people`, ALL, 0);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<LinkRow[]>(listUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setLinks(r); setErr(null); }
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [listUrl]);

  useEffect(() => {
    setLinks(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const sorted = useMemo(() => (links ?? []).slice().sort((a, b) =>
    roleRank(a.responsibility) - roleRank(b.responsibility) || a.full_name.localeCompare(b.full_name)), [links]);

  const summary = (
    <SummaryLinks title="People" limit={SUMMARY_LIMIT} emptyText="none yet"
      items={links == null ? null : sorted.map((l) => ({
        key: l.id,
        label: `${l.full_name} (${roleLabel(l.responsibility)})`,
        to: personUrl(projectId, l.person_id),
      }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="text-foreground">{summary}</span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage people" : "View people"}
      </Button>
      <Modal
        open={open}
        label={`People for ${system.name ?? system.stable_id ?? "system"}`}
        onClose={() => setOpen(false)}
        widthClass="max-w-3xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">People —</span>
            {system.stable_id && <Pill>{system.stable_id}</Pill>}
            <span>{system.name}</span>
          </div>
        }
      >
        <ManageBody systemId={system.id} projectId={projectId} links={sorted} loaded={links != null} onReload={load} canWrite={canWrite} />
      </Modal>
    </div>
  );
}

function ManageBody({ systemId, projectId, links, loaded, onReload, canWrite }: {
  systemId: number; projectId: string; links: LinkRow[]; loaded: boolean; onReload: () => Promise<void>; canWrite: boolean;
}): JSX.Element {
  const personSelectId = useId();
  const roleSelectId = useId();
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [pickPerson, setPickPerson] = useState("");
  const [pickRole, setPickRole] = useState<SystemPersonRole>("sme");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!canWrite) return; // the person picker is only shown to writers
    const ac = new AbortController();
    api.get<PersonRow[]>(withPage(`/api/v1/projects/${projectId}/people`, ALL, 0), { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        setPeople(r.filter((p) => p.archived_at_UTC == null).sort((a, b) => a.full_name.localeCompare(b.full_name)));
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, canWrite]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); await onReload(); }
  }

  const taken = new Set(links.map((l) => `${l.person_id}:${l.responsibility}`));
  const duplicate = pickPerson !== "" && taken.has(`${pickPerson}:${pickRole}`);

  function add() {
    const personId = Number(pickPerson);
    if (!personId || duplicate) return;
    void act(async () => {
      await api.post(`/api/v1/systems/${systemId}/people`, { personId, responsibility: pickRole });
      setPickPerson("");
    });
  }

  function changeRole(l: LinkRow, role: string) {
    if (role === l.responsibility) return;
    void act(() => api.patch(`/api/v1/systems/${systemId}/people/${l.id}`, { responsibility: role }));
  }

  function remove(l: LinkRow) {
    void act(() => api.post(`/api/v1/systems/${systemId}/people/${l.id}/archive`));
  }

  const roleOptions = SYSTEM_PERSON_ROLE.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>);

  return (
    <div className="space-y-3 text-sm text-foreground">
      {err && <ErrorBox>{err}</ErrorBox>}
      {!loaded ? <Loading /> : links.length === 0 ? (
        <Empty>No people linked to this system yet.</Empty>
      ) : (
        <ul className="space-y-1">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-elevated px-2 py-1">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  <Link className="underline" to={personUrl(projectId, l.person_id)}>{l.full_name}</Link>
                </div>
                <div className="text-xs text-foreground/70">
                  {l.phone
                    ? <a className="underline" href={`tel:${l.phone.replace(/[^\d+]/g, "")}`}>{l.phone}</a>
                    : <span>no contact number</span>}
                  {l.email && <> · {l.email}</>}
                </div>
              </div>
              {canWrite ? (
                <>
                  <label className="sr-only" htmlFor={`role-${l.id}`}>Role of {l.full_name}</label>
                  <Select id={`role-${l.id}`} value={l.responsibility} disabled={busy}
                    onChange={(e) => changeRole(l, e.target.value)}>
                    {!(SYSTEM_PERSON_ROLE as readonly string[]).includes(l.responsibility) &&
                      <option value={l.responsibility}>{l.responsibility}</option>}
                    {roleOptions}
                  </Select>
                  <Button variant="secondary" onClick={() => remove(l)} disabled={busy}
                    aria-label={`Remove ${l.full_name} (${roleLabel(l.responsibility)})`}>Remove</Button>
                </>
              ) : (
                <Pill>{roleLabel(l.responsibility)}</Pill>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <label htmlFor={personSelectId} className="sr-only">Person to add</label>
        <Select id={personSelectId} value={pickPerson} onChange={(e) => setPickPerson(e.target.value)}
          disabled={busy || people.length === 0}>
          <option value="">{people.length === 0 ? "No people in this project — add them on the People tab" : "Select a person…"}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
        </Select>
        <label htmlFor={roleSelectId} className="sr-only">Role</label>
        <Select id={roleSelectId} value={pickRole} onChange={(e) => setPickRole(e.target.value as SystemPersonRole)} disabled={busy}>
          {roleOptions}
        </Select>
        <Button onClick={add} disabled={busy || !pickPerson || duplicate}>Add</Button>
        {duplicate && <span className="text-xs text-foreground/70">Already has that role.</span>}
      </div>
      )}
    </div>
  );
}
