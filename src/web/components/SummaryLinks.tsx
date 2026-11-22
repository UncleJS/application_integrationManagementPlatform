// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// The text of a "└─ Title (n): a, b, c" sub-line under a table
// row, where each named item links to the record it names. Every item is
// listed in full; the line wraps on narrow screens. Clicks on a link
// don't reach the row, so following one never also opens the row itself.
import React from "react";
import { Link } from "react-router-dom";

// `to` is optional: an item without one is shown as plain text.
export interface SummaryItem { key: React.Key; label: string; to?: string }

export function SummaryLinks({ title, items, emptyText }: {
  title: string;
  items: SummaryItem[] | null;  // null: still loading
  emptyText: string;            // shown after "Title (0): "
}): JSX.Element {
  if (items == null) return <>{title}: loading…</>;
  if (items.length === 0) return <>{title} (0): {emptyText}</>;
  return (
    <>
      {title} ({items.length}):{" "}
      {items.map((it, i) => (
        <React.Fragment key={it.key}>
          {i > 0 && ", "}
          {it.to
            ? <Link to={it.to} className="underline" onClick={(e) => e.stopPropagation()}>{it.label}</Link>
            : <span>{it.label}</span>}
        </React.Fragment>
      ))}
    </>
  );
}
