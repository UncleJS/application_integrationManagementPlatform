// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// One sub-line under a flow on the Flows list: a summary of the flow's linked
// mappings or connections, with a button that opens the same link editor the
// flow detail page uses (FlowLinksPanel's LinkList) in a modal.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Button, Pill } from "./ui.tsx";
import { Modal } from "./Modal.tsx";
import { KINDS, LinkList, linkedRecordUrl } from "./FlowLinksPanel.tsx";
import { SummaryLinks } from "./SummaryLinks.tsx";
import { useCanWriteProject } from "../access.ts";

const ALL = 1000; // API max page size.

interface FlowRow { id: number; stable_id?: string; name?: string }

export function FlowLinkRowPanel({ flow, projectId, kind: kindName }: {
  flow: FlowRow; projectId: string; kind: "mapping" | "connection";
}): JSX.Element {
  const kind = KINDS[kindName];
  const [links, setLinks] = useState<Record<string, unknown>[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const acRef = useRef<AbortController | null>(null);
  // Viewers and locked projects see the links but cannot change them.
  const canWrite = useCanWriteProject(projectId);
  const listUrl = withPage(kind.linksUrl(String(flow.id)), ALL, 0);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<Record<string, unknown>[]>(listUrl, { signal: ac.signal });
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

  const summary = (
    <SummaryLinks title={kind.title} emptyText="none yet — flow not ready"
      items={links == null ? null : links.map((l) => ({
        key: String(l.id),
        label: kind.label(l),
        to: linkedRecordUrl(kind, projectId, Number(l[kind.childKey])),
      }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className={`min-w-0 ${links?.length === 0 ? "text-warning" : "text-foreground"}`}>{summary}</span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? `Manage ${kind.noun}s` : `View ${kind.noun}s`}
      </Button>
      <Modal
        open={open}
        label={`${kind.title} for ${flow.name ?? flow.stable_id ?? "flow"}`}
        onClose={() => { setOpen(false); void load(); }}
        widthClass="max-w-3xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">{kind.title} —</span>
            {flow.stable_id && <Pill>{flow.stable_id}</Pill>}
            <span>{flow.name}</span>
          </div>
        }
      >
        <LinkList kind={kind} flowId={String(flow.id)} projectId={Number(projectId)} canWrite={canWrite} onChanged={() => void load()} />
      </Modal>
    </div>
  );
}
