// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// RACI tab: a read-only, project-wide matrix of who is Responsible,
// Accountable, Consulted and Informed for each work item. Rows are work items
// grouped by type, columns are every active person on the project's People
// list (even with no assignments) plus anyone holding an active assignment.
// The project row and every active flow are always listed so a missing
// Accountable stands out (validation requires one on the project; preflight
// warns per flow). Assignments are edited on Overview, Flow detail, Systems
// and Connections.
import React, { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { Card, CardBody, Empty, ErrorBox, Loading, Pill, ScreenHeader, Select, type PillTone } from "../components/ui.tsx";

type Role = "R" | "A" | "C" | "I";
const ROLES: Role[] = ["R", "A", "C", "I"];
const ROLE_NAME: Record<Role, string> = { R: "Responsible", A: "Accountable", C: "Consulted", I: "Informed" };
const ROLE_HELP: Record<Role, string> = {
  R: "does the work",
  A: "owns the outcome and signs off (one per item)",
  C: "gives input before decisions",
  I: "kept up to date",
};
const ROLE_TONE: Record<Role, PillTone> = { R: "blue", A: "violet", C: "teal", I: "lime" };

interface RaciRow {
  id: number;
  work_item_type: string;
  work_item_id: number;
  role: Role;
  person_id: number;
  full_name?: string | null;
  email?: string | null;
  archived_at_UTC?: string | null;
}
type AnyRow = Record<string, any> & { id: number; archived_at_UTC?: string | null };

// Work item types with a project-wide list endpoint, plus the tab that edits
// them (record pages live at <tab>/<id>). Types without an entry show "type #id".
const TYPE_INFO: Record<string, { label: string; list?: string; tab?: string }> = {
  project: { label: "Project" },
  system: { label: "Systems", list: "systems", tab: "systems" },
  connection: { label: "Connections", list: "connections", tab: "connections" },
  flow: { label: "Flows", list: "flows" },
  endpoint: { label: "Endpoints" },
  mapping: { label: "Mappings", list: "mappings", tab: "mappings" },
  data_mapping: { label: "Mappings", list: "mappings", tab: "mappings" },
  firewall_rule: { label: "Firewall rules", list: "firewall-rules", tab: "firewall-rules" },
  credential_location: { label: "Credential locations", list: "credential-locations", tab: "credential-locations" },
  functional_req: { label: "Functional requirements", list: "functional-reqs", tab: "functional-reqs" },
  non_functional_req: { label: "Non-functional requirements", list: "non-functional-reqs", tab: "non-functional-reqs" },
  business_rule: { label: "Business rules", list: "business-rules", tab: "business-rules" },
  open_question: { label: "Open questions", list: "open-questions" },
  assumption: { label: "Assumptions", list: "assumptions" },
  risk: { label: "Risks", list: "risks" },
};
const TYPE_ORDER = Object.keys(TYPE_INFO);
// "mapping" and "data_mapping" both point at data_mapping; show them as one group.
const groupKey = (t: string) => (t === "data_mapping" ? "mapping" : t);
const groupLabel = (t: string) => TYPE_INFO[t]?.label ?? t;
const CORE_LISTS = ["systems", "connections", "flows", "people"];

function clip(s: string, n = 70): string { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

// A short human label for any list row.
function rowName(r: AnyRow): string {
  for (const k of ["name", "entity", "statement", "rule", "description", "question", "term", "component"]) {
    const v = r[k];
    if (typeof v === "string" && v.trim()) return clip(v.trim());
  }
  if (r.source_host || r.dest_host) return `${r.source_host ?? "?"} → ${r.dest_host ?? "?"}`;
  return "";
}

interface MatrixRow {
  key: string;
  type: string;           // group key
  id: number;
  stableId: string | null;
  name: string;
  link: string | null;
  roles: Map<number, Role[]>;  // person_id -> roles
  hasA: boolean;
  mustHaveA: boolean;
}

export function Raci(): JSX.Element {
  const { projectId } = useParams();
  const [raci, setRaci] = useState<RaciRow[] | null>(null);
  const [project, setProject] = useState<AnyRow | null>(null);
  const [lists, setLists] = useState<Record<string, AnyRow[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState("all");
  const [missingOnly, setMissingOnly] = useState(false);

  useEffect(() => {
    if (!projectId) return;
    const ac = new AbortController();
    const signal = ac.signal;
    setRaci(null); setProject(null); setLists({}); setErr(null);
    const base = `/api/v1/projects/${projectId}`;
    const list = (path: string) => api.get<AnyRow[]>(withPage(`${base}/${path}`, 1000, 0), { signal });
    (async () => {
      try {
        const [r, p, ...core] = await Promise.all([
          api.get<RaciRow[]>(withPage(`${base}/raci`, 1000, 0), { signal }),
          api.get<AnyRow>(base, { signal }),
          ...CORE_LISTS.map((k) => (k === "people" ? list(k).catch(() => [] as AnyRow[]) : list(k))),
        ]);
        if (signal.aborted) return;
        const active = r.filter((x) => x.archived_at_UTC == null);
        const loaded: Record<string, AnyRow[]> = {};
        CORE_LISTS.forEach((k, i) => { loaded[k] = core[i] ?? []; });
        // Resolve names for the other types that actually have assignments.
        const extra = [...new Set(active.map((x) => TYPE_INFO[x.work_item_type]?.list)
          .filter((l): l is string => !!l && !(l in loaded)))];
        const extraRows = await Promise.all(extra.map((l) => list(l).catch(() => [] as AnyRow[])));
        if (signal.aborted) return;
        extra.forEach((l, i) => { loaded[l] = extraRows[i] ?? []; });
        setRaci(active); setProject(p); setLists(loaded);
      } catch (e) {
        if (signal.aborted || isAbortError(e)) return;
        setErr(errorMessage(e));
      }
    })();
    return () => ac.abort();
  }, [projectId]);

  const model = useMemo(() => {
    if (!raci || !project) return null;
    const people = new Map<number, string>();
    for (const p of lists.people ?? []) people.set(Number(p.id), String(p.full_name ?? `Person #${p.id}`));
    for (const r of raci) if (r.full_name) people.set(Number(r.person_id), r.full_name);

    const byId = (path: string | undefined) => new Map((path ? lists[path] ?? [] : []).map((x) => [Number(x.id), x]));
    const lookups = new Map<string, Map<number, AnyRow>>();
    const lookup = (t: string) => {
      if (!lookups.has(t)) lookups.set(t, byId(TYPE_INFO[t]?.list));
      return lookups.get(t)!;
    };

    const rows = new Map<string, MatrixRow>();
    const ensure = (type: string, id: number): MatrixRow => {
      const g = groupKey(type);
      const key = `${g}:${id}`;
      let row = rows.get(key);
      if (row) return row;
      let stableId: string | null = null; let name = ""; let link: string | null = null;
      if (g === "project") {
        stableId = project.stable_id ?? null; name = String(project.name ?? "");
        link = `/projects/${projectId}`;
      } else {
        const rec = lookup(g).get(id);
        if (rec) { stableId = rec.stable_id ?? null; name = rowName(rec); }
        if (g === "flow") link = `/projects/${projectId}/flows/${id}`;
        else if (TYPE_INFO[g]?.tab) link = `/projects/${projectId}/${TYPE_INFO[g]!.tab}/${id}`;
      }
      if (!stableId && !name) name = `${type} #${id}`;
      row = { key, type: g, id, stableId, name, link, roles: new Map(), hasA: false, mustHaveA: g === "project" || g === "flow" };
      rows.set(key, row);
      return row;
    };

    ensure("project", Number(project.id ?? projectId));
    for (const f of [...(lists.flows ?? [])].reverse()) if (f.archived_at_UTC == null) ensure("flow", Number(f.id));
    for (const r of raci) {
      const row = ensure(r.work_item_type, Number(r.work_item_id));
      const pid = Number(r.person_id);
      if (!people.has(pid)) people.set(pid, `Person #${pid}`);
      const list = row.roles.get(pid) ?? [];
      if (!list.includes(r.role)) list.push(r.role);
      row.roles.set(pid, list);
      if (r.role === "A") row.hasA = true;
    }
    for (const row of rows.values()) for (const l of row.roles.values()) l.sort((a, b) => ROLES.indexOf(a) - ROLES.indexOf(b));

    // Columns: every active person on the project's People list (own rows
    // plus active central members), even without assignments, plus anyone
    // (e.g. an archived person) who still holds an active assignment.
    const columnIds = new Set<number>();
    for (const p of lists.people ?? []) if (p.archived_at_UTC == null) columnIds.add(Number(p.id));
    for (const r of raci) columnIds.add(Number(r.person_id));
    const columns = [...columnIds]
      .map((id) => ({ id, name: people.get(id) ?? `Person #${id}` }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id);

    const order = (t: string) => { const i = TYPE_ORDER.indexOf(t); return i < 0 ? TYPE_ORDER.length : i; };
    const groups = new Map<string, MatrixRow[]>();
    for (const row of rows.values()) {
      if (!groups.has(row.type)) groups.set(row.type, []);
      groups.get(row.type)!.push(row);
    }
    const sorted = [...groups.entries()]
      .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
      .map(([type, items]) => ({
        type,
        items: items.sort((a, b) => (a.stableId ?? a.name).localeCompare(b.stableId ?? b.name, undefined, { numeric: true })),
      }));
    return { columns, groups: sorted };
  }, [raci, project, lists, projectId]);

  const visible = useMemo(() => {
    if (!model) return [];
    return model.groups
      .filter((g) => typeFilter === "all" || g.type === typeFilter)
      .map((g) => ({ ...g, items: g.items.filter((r) => !missingOnly || !r.hasA) }))
      .filter((g) => g.items.length > 0);
  }, [model, typeFilter, missingOnly]);

  const missingCount = model ? model.groups.reduce((n, g) => n + g.items.filter((r) => r.mustHaveA && !r.hasA).length, 0) : 0;
  const colCount = (model?.columns.length ?? 0) + 1;

  return (
    <div className="space-y-3">
      <ScreenHeader title="RACI"
        description="Read-only view of who is Responsible, Accountable, Consulted and Informed for each work item." />
      {err && <ErrorBox>Could not load RACI: {err}</ErrorBox>}
      {!err && !model && <Loading />}
      {model && (
        <>
          <Card>
            <CardBody className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="font-semibold">Legend:</span>
              {ROLES.map((r) => (
                <span key={r} className="inline-flex items-center gap-1" title={ROLE_NAME[r]}>
                  <Pill tone={ROLE_TONE[r]}>{r}</Pill>
                  <span><span className="font-semibold">{ROLE_NAME[r]}</span> — {ROLE_HELP[r]}</span>
                </span>
              ))}
            </CardBody>
          </Card>

          <div className="flex flex-wrap items-center gap-3 text-sm text-foreground">
            <label className="flex items-center gap-2">
              <span>Type</span>
              <Select aria-label="Work item type" className="w-auto" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="all">All types</option>
                {model.groups.map((g) => <option key={g.type} value={g.type}>{groupLabel(g.type)}</option>)}
              </Select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} />
              <span>Missing Accountable only</span>
            </label>
            {missingCount > 0 && <Pill tone="warning">{missingCount} without an Accountable</Pill>}
          </div>

          {raci?.length === 0 && (
            <Empty>No RACI assignments yet. Add them on the Overview, Flow detail, Systems or Connections screens.</Empty>
          )}

          {visible.length === 0 ? (
            missingOnly ? <Empty>Every listed work item has an Accountable.</Empty> : null
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full text-sm text-foreground">
                <thead>
                  <tr className="text-left">
                    <th className="sticky left-0 z-10 bg-surface p-2 font-semibold">Work item</th>
                    {model.columns.map((c) => (
                      <th key={c.id} className="whitespace-nowrap p-2 text-center font-semibold">
                        <Link className="underline" to={`/projects/${projectId}/people/${c.id}`}>{c.name}</Link>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((g) => (
                    <React.Fragment key={g.type}>
                      <tr className="border-t border-border bg-elevated">
                        <th colSpan={colCount} className="p-2 text-left font-semibold">
                          {groupLabel(g.type)} <span className="font-normal tabnum">({g.items.length})</span>
                        </th>
                      </tr>
                      {g.items.map((row, i) => {
                        const stripe = i % 2 ? "bg-stripe" : "bg-surface";
                        return (
                          <tr key={row.key} className={`border-t border-border ${stripe}`}>
                            <td className={`sticky left-0 z-10 p-2 align-top ${stripe}`}>
                              <div className="flex flex-wrap items-center gap-2">
                                {row.stableId && <Pill>{row.stableId}</Pill>}
                                {row.link
                                  ? <Link className="underline" to={row.link}>{row.name || row.stableId}</Link>
                                  : <span>{row.name}</span>}
                                {!row.hasA && (row.mustHaveA || row.roles.size > 0) && <Pill tone="warning">No Accountable</Pill>}
                              </div>
                            </td>
                            {model.columns.map((c) => {
                              const roles = row.roles.get(c.id) ?? [];
                              return (
                                <td key={c.id} className="p-2 text-center align-top">
                                  <span className="inline-flex flex-wrap justify-center gap-1">
                                    {roles.map((r) => (
                                      <span key={r} title={`${ROLE_NAME[r]} — ${c.name}`}><Pill tone={ROLE_TONE[r]}>{r}</Pill></span>
                                    ))}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
