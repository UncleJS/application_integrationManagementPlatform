// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "./api.ts";

export const PAGE_LIMIT = 100;

// Loads one page of a list endpoint. Every fetch is abortable, so a stale
// response (older project, older page, unmounted screen) can never overwrite
// the current one. `url` null means "not ready yet". Changing `url` resets
// the page to the first one.
export function usePagedList<T>(url: string | null, limit = PAGE_LIMIT) {
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);
  const [rows, setRows] = useState<T[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [prevUrl, setPrevUrl] = useState(url);

  if (prevUrl !== url) {
    setPrevUrl(url);
    setOffset(0);
    setRows(null);
    setErr(null);
  }

  useEffect(() => {
    if (!url) return;
    const ac = new AbortController();
    setErr(null);
    setLoading(true);
    api.get<T[]>(withPage(url, limit, offset), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) { setRows(r); setErr(null); setLoading(false); } })
      .catch((e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        setErr(errorMessage(e));
        setLoading(false);
      });
    return () => ac.abort();
  }, [url, limit, offset, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  return { rows, setRows, err, setErr, loading, offset, setOffset, limit, reload };
}
