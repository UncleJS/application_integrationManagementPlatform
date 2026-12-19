// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// People attached to a connection, each with a responsibility (Source SME,
// Firewall engineer, On-call, …) and the side of the connection they cover.
// One person can hold several responsibilities. Removing a person archives
// the link; adding them again creates a new link.
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import {
  CONNECTION_USER_RESPONSIBILITY, CONNECTION_USER_SIDE,
  type ConnectionUserResponsibility, type ConnectionUserSide,
} from "../../shared/enums.ts";
import { Button, Empty, ErrorBox, Input, Loading, Pill, Select } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";

// Opens the person's record on the People tab.
const personUrl = (projectId: string, userId: number) => `/projects/${projectId}/people/${userId}`;

const ALL = 1000; // API max page size.

export const CONNECTION_RESPONSIBILITY_LABEL: Record<ConnectionUserResponsibility, string> = {
  source_sme: "Source SME",
  dest_sme: "Destination SME",
  firewall_engineer: "Firewall engineer",
  security_approver: "Security approver",
  cert_owner: "Certificate owner",
  proxy_owner: "Proxy owner",
  vpn_owner: "VPN owner",
  dns_owner: "DNS owner",
  oncall: "On-call",
};

export const CONNECTION_SIDE_LABEL: Record<ConnectionUserSide, string> = {
  source: "Source",
  destination: "Destination",
  network: "Network",
  both: "Both sides",
};

// Unknown values (older data, API-only entries) are shown as stored.
const responsibilityLabel = (r: string) => (CONNECTION_RESPONSIBILITY_LABEL as Record<string, string>)[r] ?? r;
const sideLabel = (s: string) => (CONNECTION_SIDE_LABEL as Record<string, string>)[s] ?? s;

// Sensible side for a newly picked responsibility.
const DEFAULT_SIDE: Partial<Record<ConnectionUserResponsibility, ConnectionUserSide>> = {
  source_sme: "source", dest_sme: "destination", firewall_engineer: "network",
  proxy_owner: "network", vpn_owner: "network", dns_owner: "network",
};

function rank(r: string): number {
  const i = (CONNECTION_USER_RESPONSIBILITY as readonly string[]).indexOf(r);
  return i < 0 ? CONNECTION_USER_RESPONSIBILITY.length : i;
}

interface ConnectionRow { id: number; stable_id?: string; name?: string }

interface LinkRow {
  id: number;
  user_id: number;
  display_name: string;
  email?: string | null;
  responsibility: string;
  side: string;
  notes?: string | null;
  archived_at_UTC?: string | null;
}

interface PersonRow { id: number; display_name: string; archived_at_UTC?: string | null }


export function ConnectionPeoplePanel({ connection, projectId }: { connection: ConnectionRow; projectId: string }): JSX.Element {
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const acRef = useRef<AbortController | null>(null);
  // Viewers and locked projects can see the people but not change the links.
  const canWrite = useCanWriteProject(projectId);
  const listUrl = withPage(`/api/v1/connections/${connection.id}/people`, ALL, 0);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<LinkRow[]>(listUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setLinks(r.filter((l) => l.archived_at_UTC == null)); setErr(null); }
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
    rank(a.responsibility) - rank(b.responsibility) || a.display_name.localeCompare(b.display_name, "en")), [links]);

  const summary = (
    <SummaryLinks title="People" emptyText="none yet"
      items={links == null ? null : sorted.map((l) => ({
        key: l.id,
        label: `${l.display_name} (${responsibilityLabel(l.responsibility)}, ${sideLabel(l.side)})`,
        to: personUrl(projectId, l.user_id),
      }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">{summary}</span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage people" : "View people"}
      </Button>
      <Modal
        open={open}
        label={`People for ${connection.name ?? connection.stable_id ?? "connection"}`}
        onClose={() => setOpen(false)}
        widthClass="max-w-4xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">People —</span>
            {connection.stable_id && <Pill>{connection.stable_id}</Pill>}
            <span>{connection.name}</span>
          </div>
        }
      >
        <ManageBody connectionId={connection.id} projectId={projectId} links={sorted} loaded={links != null} onReload={load} canWrite={canWrite} />
      </Modal>
    </div>
  );
}

function ManageBody({ connectionId, projectId, links, loaded, onReload, canWrite }: {
  connectionId: number; projectId: string; links: LinkRow[]; loaded: boolean; onReload: () => Promise<void>; canWrite: boolean;
}): JSX.Element {
  const personSelectId = useId();
  const respSelectId = useId();
  const sideSelectId = useId();
  const notesId = useId();
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [pickPerson, setPickPerson] = useState("");
  const [pickResp, setPickResp] = useState<ConnectionUserResponsibility>("source_sme");
  const [pickSide, setPickSide] = useState<ConnectionUserSide>("source");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!canWrite) return; // the person picker is only shown to writers
    const ac = new AbortController();
    api.get<PersonRow[]>(withPage(`/api/v1/projects/${projectId}/people`, ALL, 0), { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        setPeople(r.filter((p) => p.archived_at_UTC == null)
          .sort((a, b) => a.display_name.localeCompare(b.display_name, "en", { sensitivity: "base" })));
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

  const taken = new Set(links.map((l) => `${l.user_id}:${l.responsibility}:${l.side}`));
  const duplicate = pickPerson !== "" && taken.has(`${pickPerson}:${pickResp}:${pickSide}`);

  function pickResponsibility(r: ConnectionUserResponsibility) {
    setPickResp(r);
    const side = DEFAULT_SIDE[r];
    if (side) setPickSide(side);
  }

  function add() {
    const userId = Number(pickPerson);
    if (!userId || duplicate) return;
    const n = notes.trim();
    void act(async () => {
      await api.post(`/api/v1/connections/${connectionId}/people`,
        { userId, responsibility: pickResp, side: pickSide, ...(n ? { notes: n } : {}) });
      setPickPerson(""); setNotes("");
    });
  }

  function patch(l: LinkRow, body: Record<string, string | null>) {
    void act(() => api.patch(`/api/v1/connections/${connectionId}/people/${l.id}`, body));
  }

  function remove(l: LinkRow) {
    void act(() => api.post(`/api/v1/connections/${connectionId}/people/${l.id}/archive`));
  }

  const respOptions = CONNECTION_USER_RESPONSIBILITY.map((r) => <option key={r} value={r}>{CONNECTION_RESPONSIBILITY_LABEL[r]}</option>);
  const sideOptions = CONNECTION_USER_SIDE.map((s) => <option key={s} value={s}>{CONNECTION_SIDE_LABEL[s]}</option>);

  return (
    <div className="space-y-3 text-sm text-foreground">
      {err && <ErrorBox>{err}</ErrorBox>}
      {!loaded ? <Loading /> : links.length === 0 ? (
        <Empty>No people linked to this connection yet.</Empty>
      ) : (
        <ul className="zebra space-y-1">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  <Link className="underline" to={personUrl(projectId, l.user_id)}>{l.display_name}</Link>
                </div>
                <div className="text-xs text-foreground/70">
                  {l.email ?? "no email"}
                  {!canWrite && l.notes && <> · {l.notes}</>}
                </div>
              </div>
              {canWrite ? (
                <>
                  <label className="sr-only" htmlFor={`resp-${l.id}`}>Responsibility of {l.display_name}</label>
                  <Select id={`resp-${l.id}`} value={l.responsibility} disabled={busy}
                    onChange={(e) => { if (e.target.value !== l.responsibility) patch(l, { responsibility: e.target.value }); }}>
                    {!(CONNECTION_USER_RESPONSIBILITY as readonly string[]).includes(l.responsibility) &&
                      <option value={l.responsibility}>{l.responsibility}</option>}
                    {respOptions}
                  </Select>
                  <label className="sr-only" htmlFor={`side-${l.id}`}>Side covered by {l.display_name}</label>
                  <Select id={`side-${l.id}`} value={l.side} disabled={busy}
                    onChange={(e) => { if (e.target.value !== l.side) patch(l, { side: e.target.value }); }}>
                    {!(CONNECTION_USER_SIDE as readonly string[]).includes(l.side) &&
                      <option value={l.side}>{l.side}</option>}
                    {sideOptions}
                  </Select>
                  <label className="sr-only" htmlFor={`notes-${l.id}`}>Notes for {l.display_name}</label>
                  <Input id={`notes-${l.id}`} className="max-w-[14rem]" placeholder="Notes" defaultValue={l.notes ?? ""} disabled={busy}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== (l.notes ?? "")) patch(l, { notes: v === "" ? null : v });
                    }} />
                  <Button variant="secondary" onClick={() => remove(l)} disabled={busy}
                    aria-label={`Remove ${l.display_name} (${responsibilityLabel(l.responsibility)})`}>Remove</Button>
                </>
              ) : (
                <>
                  <Pill>{responsibilityLabel(l.responsibility)}</Pill>
                  <Pill tone="neutral">{sideLabel(l.side)}</Pill>
                </>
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
            {people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
          </Select>
          <label htmlFor={respSelectId} className="sr-only">Responsibility</label>
          <Select id={respSelectId} value={pickResp} disabled={busy}
            onChange={(e) => pickResponsibility(e.target.value as ConnectionUserResponsibility)}>
            {respOptions}
          </Select>
          <label htmlFor={sideSelectId} className="sr-only">Side</label>
          <Select id={sideSelectId} value={pickSide} disabled={busy}
            onChange={(e) => setPickSide(e.target.value as ConnectionUserSide)}>
            {sideOptions}
          </Select>
          <label htmlFor={notesId} className="sr-only">Notes</label>
          <Input id={notesId} className="max-w-[14rem]" placeholder="Notes (optional)" value={notes}
            onChange={(e) => setNotes(e.target.value)} disabled={busy} />
          <Button onClick={add} disabled={busy || !pickPerson || duplicate}>Add</Button>
          {duplicate && <span className="text-xs text-foreground/70">Already has that responsibility on that side.</span>}
        </div>
      )}
    </div>
  );
}
