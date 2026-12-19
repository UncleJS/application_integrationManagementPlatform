// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React from "react";
import { Button } from "./ui.tsx";

// Prev/Next pager for limit/offset lists. The API returns plain arrays, so
// "Next" is offered whenever the current page came back full.
export function Pager({
  offset, limit, count, onChange, loading = false,
}: {
  offset: number;
  limit: number;
  count: number;          // rows returned for the current page (before any client-side filter)
  onChange: (offset: number) => void;
  loading?: boolean;
}) {
  if (offset === 0 && count < limit) return null;
  // An empty page past the end (rows were archived, or a stale ?offset= link):
  // say so instead of "Rows 51–50", and offer the way back.
  const empty = count === 0 && !loading;
  const from = count === 0 ? offset : offset + 1;
  const to = offset + count;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-end gap-2 text-sm text-foreground">
      <span className="tabnum" aria-live="polite">{empty ? "No rows on this page" : `Rows ${from}–${to}`}</span>
      {empty && offset > limit && (
        <Button type="button" variant="secondary" onClick={() => onChange(0)}>First page</Button>
      )}
      <Button type="button" variant="secondary" disabled={loading || offset === 0}
        onClick={() => onChange(Math.max(0, offset - limit))}>Prev</Button>
      <Button type="button" variant="secondary" disabled={loading || count < limit}
        onClick={() => onChange(offset + limit)}>Next</Button>
    </nav>
  );
}
