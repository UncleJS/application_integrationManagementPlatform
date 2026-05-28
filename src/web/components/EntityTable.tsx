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
  rows, columns, onRow, emptyText = "No rows yet.",
  showArchived = true,
}: {
  rows: T[];
  columns: ColumnDef<T>[];
  onRow?: (row: T) => void;
  emptyText?: string;
  showArchived?: boolean;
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
            return (
              <tr key={r.id ?? i}
                onClick={() => onRow?.(r)}
                className={`border-t border-border ${onRow ? "cursor-pointer hover:bg-elevated" : ""} ${archived ? "italic" : ""}`}>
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
