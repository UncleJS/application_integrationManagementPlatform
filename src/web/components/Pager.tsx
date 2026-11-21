// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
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
  const from = count === 0 ? offset : offset + 1;
  const to = offset + count;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-end gap-2 text-sm text-foreground">
      <span className="tabnum" aria-live="polite">Rows {from}–{to}</span>
      <Button type="button" variant="secondary" disabled={loading || offset === 0}
        onClick={() => onChange(Math.max(0, offset - limit))}>Prev</Button>
      <Button type="button" variant="secondary" disabled={loading || count < limit}
        onClick={() => onChange(offset + limit)}>Next</Button>
    </nav>
  );
}
