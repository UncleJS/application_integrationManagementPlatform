// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Links a flow to the mappings it executes and the connections it uses.
// A flow is "complete" only when it has at least one of each (see
// src/validate/completeness.ts), so this panel is what completes a UI-built
// flow. Unlinking archives the link row; re-linking reactivates it.
import React, { useCallback, useEffect, useId, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Loading, Select } from "./ui.tsx";
import { useCanWriteProject } from "../access.ts";
import { Link } from "react-router-dom";

const ALL = 1000; // API max page size; a project never has more links than this in practice.

interface LinkRow { id: number; ordinal: number; stable_id: string; [k: string]: unknown }
interface Candidate { id: number; stable_id: string; archived_at_UTC?: string | null; [k: string]: unknown }

export interface KindConfig {
  title: string;
  noun: string;
  childKey: "mapping_id" | "connection_id";
  tab: "mappings" | "connections";       // project tab that opens one record at <tab>/<id>
  linksUrl: (flowId: string) => string;
  candidatesUrl: (projectId: number) => string;
  unlinkUrl: (flowId: string, childId: number) => string;
  label: (r: Record<string, unknown>) => string;
  hint: string;
}

export const KINDS: Record<"mapping" | "connection", KindConfig> = {
  mapping: {
    title: "Mappings",
    noun: "mapping",
    childKey: "mapping_id",
    tab: "mappings",
    linksUrl: (f) => `/api/v1/flows/${f}/mappings`,
    candidatesUrl: (p) => `/api/v1/projects/${p}/mappings`,
    unlinkUrl: (f, c) => `/api/v1/flows/${f}/mappings/${c}/archive`,
    label: (r) => `${r.stable_id} — ${r.entity ?? ""}`,
    hint: "The documented order in which the mappings apply.",
  },
  connection: {
    title: "Connections",
    noun: "connection",
    childKey: "connection_id",
    tab: "connections",
    linksUrl: (f) => `/api/v1/flows/${f}/connections`,
    candidatesUrl: (p) => `/api/v1/projects/${p}/connections`,
    unlinkUrl: (f, c) => `/api/v1/flows/${f}/connections/${c}/archive`,
    label: (r) => `${r.stable_id} — ${r.name ?? ""}`,
    hint: "Connections document the network path and credentials; the completeness check verifies them.",
  },
};

// Opens the linked mapping/connection record on its own tab.
export function linkedRecordUrl(kind: KindConfig, projectId: number | string, childId: number): string {
  return `/projects/${projectId}/${kind.tab}/${childId}`;
}

export function LinkList({ kind, flowId, projectId, onChanged, canWrite }: {
  kind: KindConfig; flowId: string; projectId: number; onChanged?: () => void; canWrite: boolean;
}): JSX.Element {
  const selectId = useId();
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([
      api.get<LinkRow[]>(withPage(kind.linksUrl(flowId), ALL, 0), { signal: ac.signal }),
      api.get<Candidate[]>(withPage(kind.candidatesUrl(projectId), ALL, 0), { signal: ac.signal }),
    ])
      .then(([l, c]) => {
        if (ac.signal.aborted) return;
        setLinks(l);
        setCandidates(c.filter((r) => r.archived_at_UTC == null));
        setErr(null);
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [kind, flowId, projectId, tick]);

  const linkedIds = new Set((links ?? []).map((l) => Number(l[kind.childKey])));
  const available = candidates.filter((c) => !linkedIds.has(c.id));

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); onChanged?.(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); reload(); }
  }

  function add() {
    const id = Number(pick);
    if (!id) return;
    const nextOrdinal = (links ?? []).reduce((m, l) => Math.max(m, Number(l.ordinal) || 0), -1) + 1;
    void act(async () => {
      await api.post(kind.linksUrl(flowId), { id, ordinal: nextOrdinal });
      setPick("");
    });
  }

  function unlink(childId: number) {
    void act(() => api.post(kind.unlinkUrl(flowId, childId)));
  }

  // Swap with the neighbour: renumber the whole list 0..n-1 in the new order so
  // duplicate/sparse ordinals from older data get normalised too.
  function move(index: number, delta: -1 | 1) {
    if (!links) return;
    const j = index + delta;
    if (j < 0 || j >= links.length) return;
    const order = links.slice();
    const a = order[index]!, b = order[j]!;
    order[index] = b; order[j] = a;
    void act(async () => {
      for (const [i, row] of order.entries()) {
        if (Number(row.ordinal) !== i) {
          await api.post(kind.linksUrl(flowId), { id: Number(row[kind.childKey]), ordinal: i });
        }
      }
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold text-foreground">{kind.title}</h3>
        <span className="text-xs text-foreground/70">{kind.hint}</span>
      </div>
      {err && <ErrorBox>{err}</ErrorBox>}
      {links == null ? (err ? null : <Loading />) : links.length === 0 ? (
        <Empty>No {kind.noun}s linked — the flow is incomplete until at least one is linked.</Empty>
      ) : (
        <ol className="zebra space-y-1">
          {links.map((l, i) => {
            const childId = Number(l[kind.childKey]);
            const label = kind.label(l);
            return (
              <li key={l.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm text-foreground">
                <span className="tabnum w-6 text-foreground/70">{i + 1}.</span>
                <span className="flex-1">
                  <Link className="underline" to={linkedRecordUrl(kind, projectId, childId)}>{label}</Link>
                </span>
                {canWrite && (
                  <>
                    <Button variant="secondary" onClick={() => move(i, -1)} disabled={busy || i === 0}
                      aria-label={`Move ${label} up`}>↑</Button>
                    <Button variant="secondary" onClick={() => move(i, 1)} disabled={busy || i === links.length - 1}
                      aria-label={`Move ${label} down`}>↓</Button>
                    <Button variant="secondary" onClick={() => unlink(childId)} disabled={busy}
                      aria-label={`Unlink ${label}`}>Unlink</Button>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {canWrite && (
      <div className="flex items-center gap-2">
        <label htmlFor={selectId} className="sr-only">Add {kind.noun}</label>
        <Select id={selectId} value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy || available.length === 0}>
          <option value="">{available.length === 0 ? `No unlinked ${kind.noun}s` : `Select a ${kind.noun}…`}</option>
          {available.map((c) => <option key={c.id} value={c.id}>{kind.label(c)}</option>)}
        </Select>
        <Button onClick={add} disabled={busy || !pick}>Link</Button>
      </div>
      )}
    </div>
  );
}

export function FlowLinksPanel({ flowId, projectId, onChanged }: {
  flowId: string; projectId: number; onChanged?: () => void;
}): JSX.Element {
  // Viewers and locked projects see the links but cannot change them.
  const canWrite = useCanWriteProject(String(projectId));
  return (
    <Card>
      <CardHeader>Mappings &amp; connections</CardHeader>
      <CardBody className="grid gap-4 md:grid-cols-2">
        <LinkList kind={KINDS.mapping} flowId={flowId} projectId={projectId} onChanged={onChanged} canWrite={canWrite} />
        <LinkList kind={KINDS.connection} flowId={flowId} projectId={projectId} onChanged={onChanged} canWrite={canWrite} />
      </CardBody>
    </Card>
  );
}
