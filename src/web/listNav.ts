// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// List ↔ detail navigation. Lists and records live on separate pages:
// `<list>`, `<list>/new` and `<list>/:id`. Opening a record remembers the list
// URL (with its ?archived / ?offset view) so Close returns to the same view.
import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

interface FromState { from?: string }

/** Navigate to a record page (relative or absolute), remembering this list view. */
export function useOpenRecord(): (to: string, opts?: { replace?: boolean }) => void {
  const nav = useNavigate();
  const loc = useLocation();
  return useCallback((to: string, opts?: { replace?: boolean }) => {
    nav(to, { state: { from: loc.pathname + loc.search } satisfies FromState, replace: opts?.replace });
  }, [nav, loc.pathname, loc.search]);
}

/** Leave a record page: back to the list view it was opened from, else `fallback`. */
export function useBackToList(fallback: string): () => void {
  const nav = useNavigate();
  const loc = useLocation();
  const from = (loc.state as FromState | null)?.from;
  return useCallback(() => nav(from ?? fallback), [nav, from, fallback]);
}

/**
 * Go from one record page to another (e.g. Create → the new record) while
 * keeping the remembered list view, replacing the current history entry.
 */
export function useReplaceRecord(): (to: string) => void {
  const nav = useNavigate();
  const loc = useLocation();
  return useCallback((to: string) => nav(to, { state: loc.state, replace: true }), [nav, loc.state]);
}

/** A list's view state kept in the URL: ?archived=1 and ?offset=N. */
export function useListView(): {
  showArchived: boolean; setShowArchived: (v: boolean) => void;
  offset: number; setOffset: (n: number) => void;
} {
  const [params, setParams] = useSearchParams();
  const showArchived = params.get("archived") === "1";
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const patch = useCallback((key: string, value: string | null, resetOffset = false) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value == null) next.delete(key); else next.set(key, value);
      if (resetOffset) next.delete("offset");
      return next;
    }, { replace: true });
  }, [setParams]);
  // A different filter is a different list: start again on its first page.
  const setShowArchived = useCallback((v: boolean) => patch("archived", v ? "1" : null, true), [patch]);
  const setOffset = useCallback((n: number) => patch("offset", n > 0 ? String(n) : null), [patch]);
  return { showArchived, setShowArchived, offset, setOffset };
}
