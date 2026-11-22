// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// The text of a "└─ Title (n): a, b, c, … (+k more)" sub-line under a table
// row, where each named item links to the record it names. Clicks on a link
// don't reach the row, so following one never also opens the row itself.
import React from "react";
import { Link } from "react-router-dom";

export interface SummaryItem { key: React.Key; label: string; to: string }

export function SummaryLinks({ title, items, limit, emptyText }: {
  title: string;
  items: SummaryItem[] | null;  // null: still loading
  limit: number;
  emptyText: string;            // shown after "Title (0): "
}): JSX.Element {
  if (items == null) return <>{title}: loading…</>;
  if (items.length === 0) return <>{title} (0): {emptyText}</>;
  const shown = items.slice(0, limit);
  const more = items.length - shown.length;
  return (
    <>
      {title} ({items.length}):{" "}
      {shown.map((it, i) => (
        <React.Fragment key={it.key}>
          {i > 0 && ", "}
          <Link to={it.to} className="underline" onClick={(e) => e.stopPropagation()}>{it.label}</Link>
        </React.Fragment>
      ))}
      {more > 0 && `, … (+${more} more)`}
    </>
  );
}
