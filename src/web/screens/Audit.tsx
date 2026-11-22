// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Card, CardBody, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";

type Snapshot = Record<string, unknown> | null;

interface AuditRow {
  id: number;
  occurred_at_UTC: string;
  actor_label: string;
  entity_type: string;
  entity_id: number;
  action: string;
  before_json: Snapshot | string;
  after_json: Snapshot | string;
  [k: string]: unknown;
}

export function Audit(): JSX.Element {
  const { projectId } = useParams();
  const list = usePagedList<AuditRow>(projectId ? `/api/v1/projects/${projectId}/audit` : null);
  const { rows, err } = list;
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [showUnchanged, setShowUnchanged] = useState(false);

  const toggle = (id: number) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="space-y-3">
      <ScreenHeader
        title="Audit"
        subtitle="Every write through the API; written atomically with the mutation it records. Select a row to see the values before and after the change. Times are shown in your local time zone."
        actions={
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)} />
            Show unchanged fields
          </label>
        }
      />
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card><CardBody className="space-y-3">
        {rows == null ? (
          err ? null : <Loading />
        ) : (
          <EntityTable
            rows={rows}
            showArchived={false}
            onRow={(r) => toggle(r.id)}
            rowLabel={(r) => (open.has(r.id) ? "Hide the change" : "Show before and after")}
            rowExtras={(r) => (open.has(r.id) ? <AuditDiff row={r} showUnchanged={showUnchanged} /> : null)}
            columns={[
              { key: "id", label: "#", className: "tabnum" },
              { key: "occurred_at_UTC", label: "When", className: "tabnum" },
              { key: "actor_label", label: "Actor" },
              { key: "entity_type", label: "Entity" },
              { key: "entity_id", label: "Id", className: "tabnum" },
              { key: "action", label: "Action" },
              {
                key: "changes", label: "Changes",
                render: (r) => {
                  const d = diffRow(r);
                  const n = d.filter((f) => f.changed).length;
                  return (
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true">{open.has(r.id) ? "▾" : "▸"}</span>
                      {d.length === 0 ? <span className="italic">no snapshot</span> : `${n} field${n === 1 ? "" : "s"}`}
                    </span>
                  );
                },
              },
            ]}
          />
        )}
        <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
      </CardBody></Card>
    </div>
  );
}

interface FieldDiff { key: string; before: unknown; after: unknown; inBefore: boolean; inAfter: boolean; changed: boolean }

function asSnapshot(v: unknown): Snapshot {
  if (v == null) return null;
  if (typeof v === "string") {
    try { const p = JSON.parse(v); return p && typeof p === "object" ? p : null; } catch { return null; }
  }
  return typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function diffRow(r: AuditRow): FieldDiff[] {
  const before = asSnapshot(r.before_json);
  const after = asSnapshot(r.after_json);
  if (!before && !after) return [];
  const keys = Array.from(new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]));
  return keys.map((key) => {
    const inBefore = !!before && key in before;
    const inAfter = !!after && key in after;
    const b = before?.[key];
    const a = after?.[key];
    return { key, before: b, after: a, inBefore, inAfter, changed: inBefore !== inAfter || JSON.stringify(b) !== JSON.stringify(a) };
  });
}

function AuditDiff({ row, showUnchanged }: { row: AuditRow; showUnchanged: boolean }): JSX.Element {
  const fields = diffRow(row);
  const before = asSnapshot(row.before_json);
  const after = asSnapshot(row.after_json);
  if (fields.length === 0) {
    return <p className="text-sm italic text-foreground">No before or after snapshot was recorded for this action.</p>;
  }
  const shown = showUnchanged ? fields : fields.filter((f) => f.changed);
  const hidden = fields.length - shown.length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground">
        {!before && <Pill tone="success">created: no before state</Pill>}
        {!after && <Pill tone="danger">no after state</Pill>}
        {hidden > 0 && <span>{hidden} unchanged field{hidden === 1 ? "" : "s"} hidden</span>}
      </div>
      {shown.length === 0 ? (
        <p className="text-sm italic text-foreground">No field values changed.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm text-foreground">
            <thead>
              <tr className="bg-elevated">
                <th className="px-3 py-1.5 text-left font-semibold">Field</th>
                <th className="px-3 py-1.5 text-left font-semibold">Before</th>
                <th className="px-3 py-1.5 text-left font-semibold">After</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f, i) => (
                <tr key={f.key} className={`border-t border-border align-top ${i % 2 ? "bg-stripe" : "bg-surface"}`}>
                  <td className="px-3 py-1.5 font-mono text-xs">{f.key}</td>
                  <td className={`px-3 py-1.5 ${f.changed ? "bg-danger/10" : ""}`}>
                    {f.inBefore ? <Value k={f.key} v={f.before} /> : <Absent />}
                  </td>
                  <td className={`px-3 py-1.5 ${f.changed ? "bg-success/10" : ""}`}>
                    {f.inAfter ? <Value k={f.key} v={f.after} /> : <Absent />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Absent(): JSX.Element {
  return <span className="italic text-archived">—</span>;
}

function Value({ k, v }: { k: string; v: unknown }): JSX.Element {
  if (v === null || v === undefined) return <span className="italic text-archived">null</span>;
  if (k.endsWith("_UTC") && typeof v === "string") return <span className="tabnum">{formatUTCToLocal(v)}</span>;
  if (typeof v === "object") {
    return <pre className="whitespace-pre-wrap break-all font-mono text-xs">{JSON.stringify(v, null, 2)}</pre>;
  }
  return <span className="whitespace-pre-wrap break-all">{String(v)}</span>;
}
