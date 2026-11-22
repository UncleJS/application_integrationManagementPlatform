// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Summary lines under a People row: everything the person is linked to
// (project roles, systems, connections, RACI). Each named item opens its
// record. Read-only; links are managed where they live (Systems, RACI, …).
import React, { useEffect, useState } from "react";
import { api, errorMessage, isAbortError } from "../api.ts";
import { RACI_ROLE_LABEL, type RaciRole } from "../../shared/enums.ts";
import { ROLE_LABEL as SYSTEM_ROLE_LABEL } from "./SystemPeoplePanel.tsx";
import { SummaryLinks, type SummaryItem } from "./SummaryLinks.tsx";

interface Item { linkId: number; targetId: number; stableId: string | null; label: string; tab: string | null }
interface PersonLinks {
  projectRoles: { linkId: number; role: string; notes: string | null }[];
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

export function PersonLinksRowPanel({ person, projectId }: { person: { id: number }; projectId: string }): JSX.Element {
  const [data, setData] = useState<PersonLinks | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    setData(null);
    setErr(null);
    api.get<PersonLinks>(`/api/v1/projects/${projectId}/people/${person.id}/links`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setData(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, person.id]);

  if (err) return <Line><span className="text-danger">Links: {err}</span></Line>;
  if (!data) return <Line><SummaryLinks title="Linked to" items={null} emptyText="" /></Line>;

  const base = `/projects/${projectId}`;
  const href = (tab: string | null) => (tab == null ? undefined : tab ? `${base}/${tab}` : base);

  const roles: SummaryItem[] = data.projectRoles.map((r) => ({ key: r.linkId, label: words(r.role) }));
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
  if (shown.length === 0) return <Line>Not linked to anything yet</Line>;
  return (
    <div className="space-y-1" title={`RACI: ${RACI_ROLE_ORDER.map((r) => `${r} = ${RACI_ROLE_LABEL[r as RaciRole]}`).join(", ")}`}>
      {shown.map(([title, items]) => <Line key={title}><SummaryLinks title={title} items={items} emptyText="" /></Line>)}
    </div>
  );
}
