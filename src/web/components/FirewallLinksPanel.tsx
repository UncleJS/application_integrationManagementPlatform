// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// The connections and flows a firewall rule is needed for. Shown as a
// sub-line under each firewall rule row, with a window to link and unlink.
// Unlinking archives the link row; linking again reactivates it.
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, Empty, ErrorBox, Loading, Pill, Select } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";

const ALL = 1000; // API max page size.

interface RuleRow { id: number; stable_id?: string; source_host?: string | null; dest_host?: string | null; ports?: string | null }
interface LinkRow { id: number; stable_id: string; name?: string | null; connection_id?: number; flow_id?: number; [k: string]: unknown }
interface Candidate { id: number; stable_id: string; name?: string | null; archived_at_UTC?: string | null }

interface LinkKind {
  title: string;
  noun: string;
  childKey: "connection_id" | "flow_id";
  bodyKey: "connectionId" | "flowId";
  tab: "connections" | "flows";   // project tab that opens one record at <tab>/<id>
  path: "connections" | "flows";  // /firewall-rules/:id/<path>
}

const KINDS: LinkKind[] = [
  { title: "Connections", noun: "connection", childKey: "connection_id", bodyKey: "connectionId", tab: "connections", path: "connections" },
  { title: "Flows", noun: "flow", childKey: "flow_id", bodyKey: "flowId", tab: "flows", path: "flows" },
];

const itemLabel = (r: { stable_id: string; name?: string | null }) => `${r.stable_id} — ${r.name ?? ""}`;
const recordUrl = (projectId: string, kind: LinkKind, id: number) => `/projects/${projectId}/${kind.tab}/${id}`;

function ruleTitle(rule: RuleRow): string {
  const route = [rule.source_host, rule.dest_host].filter(Boolean).join(" → ");
  return route || rule.stable_id || `#${rule.id}`;
}

export function FirewallLinksPanel({ rule, projectId }: { rule: RuleRow; projectId: string }): JSX.Element {
  const [links, setLinks] = useState<Record<string, LinkRow[]> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Viewers and locked projects can see the links but not change them.
  const canWrite = useCanWriteProject(projectId);
  const acRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const lists = await Promise.all(KINDS.map((k) =>
        api.get<LinkRow[]>(withPage(`/api/v1/firewall-rules/${rule.id}/${k.path}`, ALL, 0), { signal: ac.signal })));
      if (ac.signal.aborted) return;
      const next: Record<string, LinkRow[]> = {};
      KINDS.forEach((k, i) => { next[k.path] = lists[i]!.filter((l) => l.archived_at_UTC == null); });
      setLinks(next);
      setErr(null);
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [rule.id]);

  useEffect(() => {
    setLinks(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">
          {KINDS.map((k, i) => (
            <React.Fragment key={k.path}>
              {i > 0 && "; "}
              <SummaryLinks title={k.title} emptyText="none linked"
                items={links == null ? null : (links[k.path] ?? []).map((l) => {
                  const childId = Number(l[k.childKey]);
                  return { key: l.id, label: itemLabel(l), to: recordUrl(projectId, k, childId) };
                })} />
            </React.Fragment>
          ))}
        </span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage links" : "View links"}
      </Button>
      <Modal
        open={open}
        label={`Links for firewall rule ${ruleTitle(rule)}`}
        onClose={() => setOpen(false)}
        widthClass="max-w-4xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">Linked connections &amp; flows —</span>
            {rule.stable_id && <Pill>{rule.stable_id}</Pill>}
            <span>{ruleTitle(rule)}</span>
          </div>
        }
      >
        <div className="grid gap-4 md:grid-cols-2">
          {KINDS.map((k) => (
            <LinkSection key={k.path} kind={k} ruleId={rule.id} projectId={projectId}
              links={links?.[k.path] ?? null} onReload={load} canWrite={canWrite} />
          ))}
        </div>
      </Modal>
    </div>
  );
}

function LinkSection({ kind, ruleId, projectId, links, onReload, canWrite }: {
  kind: LinkKind; ruleId: number; projectId: string; links: LinkRow[] | null; onReload: () => Promise<void>; canWrite: boolean;
}): JSX.Element {
  const selectId = useId();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!canWrite) return; // the picker is only shown to writers
    const ac = new AbortController();
    api.get<Candidate[]>(withPage(`/api/v1/projects/${projectId}/${kind.path}`, ALL, 0), { signal: ac.signal })
      .then((r) => {
        if (ac.signal.aborted) return;
        setCandidates(r.filter((c) => c.archived_at_UTC == null)
          .sort((a, b) => String(a.stable_id).localeCompare(String(b.stable_id), undefined, { numeric: true })));
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [kind, projectId, canWrite]);

  const linkedIds = new Set((links ?? []).map((l) => Number(l[kind.childKey])));
  const available = candidates.filter((c) => !linkedIds.has(c.id));

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); }
    catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); await onReload(); }
  }

  function add() {
    const id = Number(pick);
    if (!id) return;
    void act(async () => {
      await api.post(`/api/v1/firewall-rules/${ruleId}/${kind.path}`, { [kind.bodyKey]: id });
      setPick("");
    });
  }

  function unlink(childId: number) {
    void act(() => api.post(`/api/v1/firewall-rules/${ruleId}/${kind.path}/${childId}/archive`));
  }

  return (
    <div className="space-y-2 text-sm text-foreground">
      <h3 className="font-semibold text-foreground">{kind.title}</h3>
      {err && <ErrorBox>{err}</ErrorBox>}
      {links == null ? <Loading /> : links.length === 0 ? (
        <Empty>No {kind.noun}s linked to this rule.</Empty>
      ) : (
        <ul className="zebra space-y-1">
          {links.map((l) => {
            const childId = Number(l[kind.childKey]);
            const label = itemLabel(l);
            return (
              <li key={l.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-foreground">
                <span className="flex-1">
                  <Link className="underline" to={recordUrl(projectId, kind, childId)}>{label}</Link>
                </span>
                {canWrite && (
                  <Button variant="secondary" onClick={() => unlink(childId)} disabled={busy}
                    aria-label={`Unlink ${label}`}>Unlink</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canWrite && (
        <div className="flex items-center gap-2">
          <label htmlFor={selectId} className="sr-only">Link a {kind.noun}</label>
          <Select id={selectId} value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy || available.length === 0}>
            <option value="">{available.length === 0 ? `No unlinked ${kind.noun}s` : `Select a ${kind.noun}…`}</option>
            {available.map((c) => <option key={c.id} value={c.id}>{itemLabel(c)}</option>)}
          </Select>
          <Button onClick={add} disabled={busy || !pick}>Link</Button>
        </div>
      )}
    </div>
  );
}
