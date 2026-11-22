// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";
import { Pill } from "./ui.tsx";
import { formatUTCToLocal } from "./DateTimeInput.tsx";

export interface ColumnDef<T = any> {
  key: string;                  // dot path or column name
  label: string;
  render?: (row: T) => React.ReactNode;
  className?: string;
}

export function EntityTable<T extends Record<string, any>>({
  rows, columns, onRow, canOpen, rowLabel, emptyText = "No rows yet.",
  showArchived = true, rowExtras,
}: {
  rows: T[];
  columns: ColumnDef<T>[];
  onRow?: (row: T) => void;
  canOpen?: (row: T) => boolean;          // default: every row is openable when onRow is set
  rowLabel?: (row: T) => string;          // tooltip hint for an openable row
  emptyText?: string;
  showArchived?: boolean;
  rowExtras?: (row: T) => React.ReactNode;
}) {
  if (!rows || rows.length === 0) {
    return <div className="rounded-md border border-dashed border-border p-6 text-center text-foreground">{emptyText}</div>;
  }
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-sm text-foreground">
        <thead>
          <tr className="bg-elevated">
            {columns.map((c) => (
              <th key={c.key} className={`px-3 py-2 text-left font-semibold text-foreground ${c.className ?? ""}`}>{c.label}</th>
            ))}
            {showArchived && <th className="px-3 py-2 text-left font-semibold text-foreground">Status</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const archived = r.archived_at_UTC != null;
            const totalCols = columns.length + (showArchived ? 1 : 0);
            const extras = rowExtras && !archived ? rowExtras(r) : null;
            const openable = !!onRow && (canOpen ? canOpen(r) : true);
            const stripe = i % 2 ? "bg-stripe" : "bg-surface";
            return (
              <React.Fragment key={r.id ?? i}>
                <tr
                  onClick={openable ? () => onRow!(r) : undefined}
                  onKeyDown={openable ? (e) => {
                    // Only when the row itself has focus — never hijack keys from inner buttons/inputs.
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onRow!(r); }
                  } : undefined}
                  tabIndex={openable ? 0 : undefined}
                  title={openable && rowLabel ? rowLabel(r) : undefined}
                  className={`border-t border-border ${stripe} ${openable ? "cursor-pointer hover:bg-rowHover" : ""} ${archived ? "italic" : ""}`}>
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3 py-2 text-foreground ${c.className ?? ""}`}>
                      {c.render ? c.render(r) : pathAt(r, c.key)}
                    </td>
                  ))}
                  {showArchived && (
                    <td className="px-3 py-2">
                      {archived
                        ? <Pill tone="archived">archived</Pill>
                        : <Pill tone="success">active</Pill>}
                    </td>
                  )}
                </tr>
                {extras != null && (
                  <tr className={`border-t border-border/50 ${stripe}`}>
                    <td colSpan={totalCols} className="px-3 py-2 text-foreground">{extras}</td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function pathAt(obj: any, k: string): React.ReactNode {
  const parts = k.split(".");
  let v: any = obj;
  for (const p of parts) { if (v == null) return ""; v = v[p]; }
  if (v == null) return "";
  if (k.endsWith("_UTC")) return formatUTCToLocal(String(v));
  if (typeof v === "object") return <code className="text-xs">{JSON.stringify(v)}</code>;
  return String(v);
}
