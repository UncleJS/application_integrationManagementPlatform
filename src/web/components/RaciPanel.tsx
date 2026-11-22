// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// RACI assignments (Responsible, Accountable, Consulted, Informed) on any work
// item. At most one active Accountable per work item (the DB enforces it; the
// form disables "A" while one exists). There is no PATCH API, so a role is
// changed by removing (archiving) the assignment and adding a new one.
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { RACI_ROLE, RACI_ROLE_LABEL, type RaciRole } from "../../shared/enums.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Pill, Select } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";
import type { PersonScope } from "../personFields.ts";

// Opens the person's record on the People tab.
const personUrl = (projectId: string, personId: number) => `/projects/${projectId}/people/${personId}`;

const ALL = 1000; // API max page size.
const NO_ACCOUNTABLE = "No Accountable";

function roleLabel(r: string): string {
  return (RACI_ROLE_LABEL as Record<string, string>)[r] ?? r;
}

function roleRank(r: string): number {
  const i = (RACI_ROLE as readonly string[]).indexOf(r);
  return i < 0 ? RACI_ROLE.length : i;
}

interface RaciRow {
  id: number;
  person_id: number;
  role: string;
  full_name: string;
  email?: string | null;
  notes?: string | null;
  archived_at_UTC?: string | null;
}

interface PersonRow { id: number; full_name: string; scope_type?: PersonScope; archived_at_UTC?: string | null }

// The person picker groups people by where they come from, like the roles picker.
const PEOPLE_GROUP_ORDER: PersonScope[] = ["project", "client", "global"];
const PEOPLE_GROUP: Record<PersonScope, string> = {
  project: "This project", client: "From the client", global: "Global",
};
const byName = (a: PersonRow, b: PersonRow) =>
  a.full_name.localeCompare(b.full_name, undefined, { sensitivity: "base" });

export interface RaciPanelProps {
  projectId: string;
  workItemType: string;
  workItemId: number;
  label?: string;
  variant: "card" | "row";
  onChanged?: () => void;
}

export function RaciPanel(props: RaciPanelProps): JSX.Element {
  const { projectId, workItemType, workItemId, label, variant, onChanged } = props;
  const [rows, setRows] = useState<RaciRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const acRef = useRef<AbortController | null>(null);
  // Viewers and locked projects can see the assignments but not change them.
  const canWrite = useCanWriteProject(projectId);
  const listUrl = withPage(
    `/api/v1/projects/${projectId}/raci?workItemType=${encodeURIComponent(workItemType)}&workItemId=${workItemId}`,
    ALL, 0,
  );

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<RaciRow[]>(listUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setRows(r.filter((x) => x.archived_at_UTC == null)); setErr(null); }
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [listUrl]);

  useEffect(() => {
    setRows(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const sorted = useMemo(() => (rows ?? []).slice().sort((a, b) =>
    roleRank(a.role) - roleRank(b.role) || a.full_name.localeCompare(b.full_name)), [rows]);
  const hasAccountable = sorted.some((r) => r.role === "A");
  const missingA = rows != null && !hasAccountable;

  const reload = useCallback(async () => { await load(); onChanged?.(); }, [load, onChanged]);

  const body = (
    <RaciBody projectId={projectId} workItemType={workItemType} workItemId={workItemId}
      rows={sorted} loaded={rows != null} loadErr={err} hasAccountable={hasAccountable}
      onReload={reload} canWrite={canWrite} />
  );

  if (variant === "card") {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <span className="font-semibold">RACI</span>
            {label && <span className="text-foreground/70">— {label}</span>}
            {missingA && <Pill tone="warning">{NO_ACCOUNTABLE}</Pill>}
          </div>
        </CardHeader>
        <CardBody>{body}</CardBody>
      </Card>
    );
  }

  const summary = (
    <SummaryLinks title="RACI" emptyText="none yet"
      items={rows == null ? null : sorted.map((r) => ({
        key: r.id,
        label: `${r.full_name} (${roleLabel(r.role)})`,
        to: personUrl(projectId, r.person_id),
      }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">{summary}</span>
        {missingA && <Pill tone="warning">{NO_ACCOUNTABLE}</Pill>}
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage RACI" : "View RACI"}
      </Button>
      <Modal
        open={open}
        label={`RACI for ${label ?? workItemType}`}
        onClose={() => setOpen(false)}
        widthClass="max-w-3xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">RACI —</span>
            <span>{label ?? workItemType}</span>
            {missingA && <Pill tone="warning">{NO_ACCOUNTABLE}</Pill>}
          </div>
        }
      >
        {body}
      </Modal>
    </div>
  );
}

function RaciBody({ projectId, workItemType, workItemId, rows, loaded, loadErr, hasAccountable, onReload, canWrite }: {
  projectId: string; workItemType: string; workItemId: number; rows: RaciRow[]; loaded: boolean;
  loadErr: string | null; hasAccountable: boolean; onReload: () => Promise<void>; canWrite: boolean;
}): JSX.Element {
  const personSelectId = useId();
  const roleSelectId = useId();
  const notesId = useId();
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [pickPerson, setPickPerson] = useState("");
  const [pickRole, setPickRole] = useState<RaciRole>("R");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!canWrite) return; // the person picker is only shown to writers
    const ac = new AbortController();
    api.get<PersonRow[]>(withPage(`/api/v1/projects/${projectId}/people`, ALL, 0), { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        setPeople(r.filter((p) => p.archived_at_UTC == null).sort(byName));
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, canWrite]);

  // Don't leave "A" selected once an Accountable exists.
  useEffect(() => { if (hasAccountable && pickRole === "A") setPickRole("R"); }, [hasAccountable, pickRole]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); await onReload(); }
  }

  const taken = new Set(rows.map((r) => `${r.person_id}:${r.role}`));
  const duplicate = pickPerson !== "" && taken.has(`${pickPerson}:${pickRole}`);
  const blockedA = pickRole === "A" && hasAccountable;

  function add() {
    const personId = Number(pickPerson);
    if (!personId || duplicate || blockedA) return;
    const n = notes.trim();
    void act(async () => {
      await api.post(`/api/v1/projects/${projectId}/raci`, {
        workItemType, workItemId, role: pickRole, personId, ...(n ? { notes: n } : {}),
      });
      setPickPerson("");
      setNotes("");
    });
  }

  function remove(r: RaciRow) {
    void act(() => api.post(`/api/v1/raci/${r.id}/archive`));
  }

  return (
    <div className="space-y-3 text-sm text-foreground">
      {err && <ErrorBox>{err}</ErrorBox>}
      {loadErr && <ErrorBox>{loadErr}</ErrorBox>}
      {!loaded ? (loadErr ? null : <Loading />) : rows.length === 0 ? (
        <Empty>No RACI assignments yet.</Empty>
      ) : (
        <ul className="zebra space-y-1">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  <Link className="underline" to={personUrl(projectId, r.person_id)}>{r.full_name}</Link>
                </div>
                <div className="text-xs text-foreground/70">
                  {r.email ? <span>{r.email}</span> : <span>no email</span>}
                  {r.notes && <> · {r.notes}</>}
                </div>
              </div>
              <Pill>{roleLabel(r.role)}</Pill>
              {canWrite && (
                <Button variant="secondary" onClick={() => remove(r)} disabled={busy}
                  aria-label={`Remove ${r.full_name} (${roleLabel(r.role)})`}>Remove</Button>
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
            {PEOPLE_GROUP_ORDER.map((scope) => {
              const group = people.filter((p) => (p.scope_type ?? "project") === scope);
              return group.length === 0 ? null : (
                <optgroup key={scope} label={PEOPLE_GROUP[scope]}>
                  {group.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                </optgroup>
              );
            })}
          </Select>
          <label htmlFor={roleSelectId} className="sr-only">RACI role</label>
          <Select id={roleSelectId} value={pickRole} onChange={(e) => setPickRole(e.target.value as RaciRole)} disabled={busy}>
            {RACI_ROLE.map((r) => (
              <option key={r} value={r} disabled={r === "A" && hasAccountable}>{RACI_ROLE_LABEL[r]}</option>
            ))}
          </Select>
          <label htmlFor={notesId} className="sr-only">Notes (optional)</label>
          <Input id={notesId} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy}
            placeholder="Notes (optional)" className="min-w-[12rem] flex-1" />
          <Button onClick={add} disabled={busy || !pickPerson || duplicate || blockedA}>Add</Button>
          {duplicate && <span className="text-xs text-foreground/70">Already has that role.</span>}
          {hasAccountable && <span className="text-xs text-foreground/70">Remove the current Accountable first.</span>}
        </div>
      )}
    </div>
  );
}
