// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Summary lines under a People row: everything the person is linked to
// (project roles, systems, connections, RACI). Each named item opens its
// record. Project roles are managed here ("Manage roles"); the other links
// are managed where they live (Systems, RACI, …).
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, errorMessage, isAbortError } from "../api.ts";
import { PROJECT_PERSON_ROLE_LABEL, RACI_ROLE_LABEL, type RaciRole } from "../../shared/enums.ts";
import { ROLE_LABEL as SYSTEM_ROLE_LABEL } from "./SystemPeoplePanel.tsx";
import { SummaryLinks, type SummaryItem } from "./SummaryLinks.tsx";
import { Button, Empty, ErrorBox, Input, Loading, Pill, Select } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { PERSON_ROLE_SOURCE_LABEL, type EffectivePersonRole, type PersonRoleSource } from "./PersonRoleOptionsPanel.tsx";

interface Item { linkId: number; targetId: number; stableId: string | null; label: string; tab: string | null }
interface ProjectRoleLink { linkId: number; role: string; notes: string | null }
interface PersonLinks {
  projectRoles: ProjectRoleLink[];
  systems: (Item & { responsibility: string })[];
  connections: (Item & { responsibility: string; side: string })[];
  raci: (Item & { role: string; workItemType: string })[];
}

// RACI groups in the order of the project RACI tab.
const RACI_TYPE_LABEL: Record<string, string> = {
  project: "Project", system: "System", endpoint: "Endpoint", connection: "Connection", flow: "Flow",
  mapping: "Mapping", firewall_rule: "Firewall rule", credential_location: "Credential",
  functional_req: "Functional req", non_functional_req: "Non-functional req", business_rule: "Business rule",
  open_question: "Open question", assumption: "Assumption", risk: "Risk",
};
const RACI_TYPE_ORDER = Object.keys(RACI_TYPE_LABEL);
const RACI_ROLE_ORDER = ["A", "R", "C", "I"];

const words = (s: string) => s.replace(/_/g, " ");
const named = (it: Item) => (it.stableId && it.stableId !== it.label ? `${it.stableId} ${it.label}` : it.label);

function Line({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-sm text-foreground">
      <span aria-hidden="true" className="text-foreground/80">└─</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}

// Built-in labels are known locally; client/project options come from
// /person-role-options/effective, fetched only when the roles modal opens.
function personRoleLabel(role: string, effective: EffectivePersonRole[] | null): string {
  return effective?.find((r) => r.code === role)?.label
    ?? (PROJECT_PERSON_ROLE_LABEL as Record<string, string>)[role]
    ?? words(role);
}

export function PersonLinksRowPanel({ person, projectId }: { person: { id: number; full_name?: string }; projectId: string }): JSX.Element {
  const [data, setData] = useState<PersonLinks | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [effective, setEffective] = useState<EffectivePersonRole[] | null>(null);
  const acRef = useRef<AbortController | null>(null);
  // Viewers and locked projects can see the roles but not change them.
  const canWrite = useCanWriteProject(projectId);
  const linksUrl = `/api/v1/projects/${projectId}/people/${person.id}/links`;

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<PersonLinks>(linksUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setData(r); setErr(null); }
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [linksUrl]);

  useEffect(() => {
    setData(null);
    setErr(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const manage = (
    <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
      {canWrite ? "Manage roles" : "View roles"}
    </Button>
  );
  const modal = (
    <Modal
      open={open}
      label={`Project roles for ${person.full_name ?? "person"}`}
      onClose={() => setOpen(false)}
      widthClass="max-w-2xl"
      title={
        <div className="flex items-center gap-2">
          <span className="font-semibold">Project roles —</span>
          <span>{person.full_name}</span>
        </div>
      }
    >
      <RolesBody projectId={projectId} personId={person.id} roles={data?.projectRoles ?? []} loaded={data != null}
        onReload={load} canWrite={canWrite} effective={effective} onEffective={setEffective} />
    </Modal>
  );
  const wrap = (body: React.ReactNode) => (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">{body}</div>
      {manage}
      {modal}
    </div>
  );

  if (err && !data) return wrap(<Line><span className="text-danger">Links: {err}</span></Line>);
  if (!data) return wrap(<Line><SummaryLinks title="Linked to" items={null} emptyText="" /></Line>);

  const base = `/projects/${projectId}`;
  const href = (tab: string | null) => (tab == null ? undefined : tab ? `${base}/${tab}` : base);

  const roles: SummaryItem[] = data.projectRoles.map((r) => ({ key: r.linkId, label: personRoleLabel(r.role, effective) }));
  const systems: SummaryItem[] = data.systems.map((s) => ({
    key: s.linkId, to: href(s.tab),
    label: `${named(s)} (${(SYSTEM_ROLE_LABEL as Record<string, string>)[s.responsibility] ?? words(s.responsibility)})`,
  }));
  const connections: SummaryItem[] = data.connections.map((c) => ({
    key: c.linkId, to: href(c.tab), label: `${named(c)} (${words(c.responsibility)}, ${c.side})`,
  }));
  const raci: SummaryItem[] = data.raci.slice()
    .sort((a, b) =>
      RACI_ROLE_ORDER.indexOf(a.role) - RACI_ROLE_ORDER.indexOf(b.role)
      || RACI_TYPE_ORDER.indexOf(a.workItemType) - RACI_TYPE_ORDER.indexOf(b.workItemType)
      || named(a).localeCompare(named(b)))
    .map((r) => ({
      key: r.linkId, to: href(r.tab),
      label: `${r.role} · ${RACI_TYPE_LABEL[r.workItemType] ?? words(r.workItemType)}: ${named(r)}`,
    }));

  const lines: [string, SummaryItem[]][] = [
    ["Project roles", roles], ["Systems", systems], ["Connections", connections], ["RACI", raci],
  ];
  const shown = lines.filter(([, items]) => items.length > 0);
  if (shown.length === 0) return wrap(<Line>Not linked to anything yet</Line>);
  return wrap(
    <div className="space-y-1" title={`RACI: ${RACI_ROLE_ORDER.map((r) => `${r} = ${RACI_ROLE_LABEL[r as RaciRole]}`).join(", ")}`}>
      {shown.map(([title, items]) => <Line key={title}><SummaryLinks title={title} items={items} emptyText="" /></Line>)}
      {err && !open && <div className="text-sm text-danger">Links: {err}</div>}
    </div>,
  );
}

const SOURCE_ORDER: PersonRoleSource[] = ["builtin", "client", "project"];
const SOURCE_GROUP: Record<PersonRoleSource, string> = {
  builtin: "Built-in", client: "From the client", project: "This project",
};

function RolesBody({ projectId, personId, roles, loaded, onReload, canWrite, effective, onEffective }: {
  projectId: string; personId: number; roles: ProjectRoleLink[]; loaded: boolean; onReload: () => Promise<void>; canWrite: boolean;
  effective: EffectivePersonRole[] | null; onEffective: (r: EffectivePersonRole[]) => void;
}): JSX.Element {
  const roleSelectId = useId();
  const notesId = useId();
  const [pickRole, setPickRole] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Fetched each time the modal opens, so options added elsewhere show up.
  useEffect(() => {
    const ac = new AbortController();
    api.get<EffectivePersonRole[]>(`/api/v1/projects/${projectId}/person-role-options/effective`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) onEffective(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, onEffective]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); }
    catch (e) {
      setErr((e as Error | null)?.message === "unknown_person_role"
        ? "That role is no longer in the People roles list (it may have been archived)."
        : errorMessage(e));
    }
    finally { setBusy(false); await onReload(); }
  }

  const held = new Set(roles.map((r) => r.role));
  const duplicate = pickRole !== "" && held.has(pickRole);

  function add() {
    if (!pickRole || duplicate) return;
    const n = notes.trim();
    void act(async () => {
      await api.post(`/api/v1/projects/${projectId}/project-people`,
        n ? { personId, role: pickRole, notes: n } : { personId, role: pickRole });
      setPickRole(""); setNotes("");
    });
  }

  function remove(r: ProjectRoleLink) {
    void act(() => api.post(`/api/v1/projects/${projectId}/project-people/${r.linkId}/archive`));
  }

  const sorted = roles.slice().sort((a, b) =>
    personRoleLabel(a.role, effective).localeCompare(personRoleLabel(b.role, effective)));

  return (
    <div className="space-y-3 text-sm text-foreground">
      {err && <ErrorBox>{err}</ErrorBox>}
      {!loaded ? <Loading /> : sorted.length === 0 ? (
        <Empty>No project roles for this person yet.</Empty>
      ) : (
        <ul className="zebra space-y-1">
          {sorted.map((r) => (
            <li key={r.linkId} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">{personRoleLabel(r.role, effective)}</div>
                {r.notes && <div className="text-xs text-foreground/70">{r.notes}</div>}
              </div>
              {canWrite && (
                <Button variant="secondary" onClick={() => remove(r)} disabled={busy}
                  aria-label={`Remove ${personRoleLabel(r.role, effective)}`}>Remove</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <label htmlFor={roleSelectId} className="sr-only">Role to add</label>
          <Select id={roleSelectId} value={pickRole} onChange={(e) => setPickRole(e.target.value)}
            disabled={busy || effective == null} className="w-auto min-w-[14rem] flex-1">
            <option value="">{effective == null ? "Loading roles…" : "Select a role…"}</option>
            {SOURCE_ORDER.map((src) => {
              const opts = (effective ?? []).filter((r) => r.source === src);
              if (opts.length === 0) return null;
              return (
                <optgroup key={src} label={SOURCE_GROUP[src]}>
                  {opts.map((r) => (
                    <option key={r.code} value={r.code} disabled={held.has(r.code)}>
                      {r.label}{held.has(r.code) ? " (held)" : ""}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </Select>
          <label htmlFor={notesId} className="sr-only">Notes (optional)</label>
          <Input id={notesId} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)"
            disabled={busy} className="w-auto min-w-[12rem] flex-1" />
          <Button onClick={add} disabled={busy || !pickRole || duplicate}>Add</Button>
          {duplicate && <span className="text-xs text-foreground/70">Already has that role.</span>}
        </div>
      )}
      <p className="text-xs text-foreground/70">
        Roles come from the People roles list (Overview → People roles): {SOURCE_ORDER.map((s) => PERSON_ROLE_SOURCE_LABEL[s]).join(", ")}.
      </p>
    </div>
  );
}
