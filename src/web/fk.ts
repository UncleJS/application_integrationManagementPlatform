// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { useEffect, useState } from "react";
import { api } from "./api.ts";

// FK lookup registry. One entry per kind of referenced entity. Both the
// EntityForm dropdown and the EntityTable cell renderer read from the same
// per-(kind, projectId) in-memory cache so that opening a screen fetches each
// upstream list at most once (per FK_TTL_MS).

export type FkKind = "endpoint" | "system" | "connection" | "person";

export interface FkOption {
  value: number;
  label: string;
  group?: string;
}

export interface FkList {
  options: FkOption[];
  /** True when an upstream list hit FK_LIMIT, so some rows are missing. */
  truncated: boolean;
}

// Entries expire after FK_TTL_MS, and on window focus once they are a few
// seconds old, so lists edited in another tab (or by someone else) show up
// without a full reload.
const FK_TTL_MS = 60_000;
const FOCUS_REFRESH_MIN_AGE_MS = 5_000;
const cache = new Map<string, { at: number; promise: Promise<FkList> }>();
const key = (kind: FkKind, projectId: string) => `${kind}::${projectId}`;

// FK option lists are small reference lists; fetch up to the API max.
const FK_LIMIT = 1000;
const all = (url: string) => `${url}${url.includes("?") ? "&" : "?"}limit=${FK_LIMIT}`;

// Subscribers re-load when a kind they use is invalidated.
const listeners = new Set<(k: string) => void>();

export function loadFk(kind: FkKind, projectId: string): Promise<FkList> {
  const k = key(kind, projectId);
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < FK_TTL_MS) return hit.promise;
  const entry = { at: Date.now(), promise: fetchKind(kind, projectId) };
  entry.promise.catch(() => { if (cache.get(k) === entry) cache.delete(k); });
  cache.set(k, entry);
  return entry.promise;
}

if (typeof window !== "undefined") {
  window.addEventListener("focus", () => {
    const now = Date.now();
    for (const [k, e] of [...cache.entries()]) {
      if (now - e.at < FOCUS_REFRESH_MIN_AGE_MS) continue;
      cache.delete(k);
      for (const l of listeners) l(k);
    }
  });
}

export function invalidateFk(kind: FkKind, projectId: string) {
  const k = key(kind, projectId);
  cache.delete(k);
  for (const l of listeners) l(k);
}

// Which FK kinds depend on the rows of an entity screen (by route path).
// Endpoint labels include the system, so systems invalidate both.
const KINDS_BY_PATH: Record<string, FkKind[]> = {
  systems: ["system", "endpoint"],
  endpoints: ["endpoint"],
  connections: ["connection"],
  people: ["person"],
};

export function invalidateFkForPath(path: string, projectId: string) {
  for (const k of KINDS_BY_PATH[path] ?? []) invalidateFk(k, projectId);
}

async function fetchKind(kind: FkKind, projectId: string): Promise<FkList> {
  let truncated = false;
  const getAll = async (url: string): Promise<any[]> => {
    const rows = await api.get<any[]>(all(url));
    if (rows.length >= FK_LIMIT) truncated = true;
    return rows;
  };
  const options = await (async (): Promise<FkOption[]> => {
    switch (kind) {
      case "system": {
        const rows = await getAll(`/api/v1/projects/${projectId}/systems`);
        return rows
          .filter((r) => r.archived_at_UTC == null)
          .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
      }
      case "endpoint": {
        const systems = await getAll(`/api/v1/projects/${projectId}/systems`);
        const active = systems.filter((s) => s.archived_at_UTC == null);
        const lists = await Promise.all(
          active.map((s) =>
            getAll(`/api/v1/systems/${s.id}/endpoints`).then((rows) =>
              rows
                .filter((r) => r.archived_at_UTC == null)
                .map((r) => ({
                  value: r.id,
                  label: `${r.stable_id_dotted ?? `${r.system_stable_id}.E${r.local_seq}`} — ${r.name}`,
                  group: `${s.stable_id} — ${s.name}`,
                })),
            ),
          ),
        );
        return lists.flat();
      }
      case "connection": {
        const rows = await getAll(`/api/v1/projects/${projectId}/connections`);
        return rows
          .filter((r) => r.archived_at_UTC == null)
          .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
      }
      case "person": {
        const rows = await getAll(`/api/v1/projects/${projectId}/people`);
        return rows
          .filter((r) => r.archived_at_UTC == null)
          .map((r) => ({
            value: r.id,
            label: r.org ? `${r.display_name} (${r.org})` : r.display_name,
          }));
      }
    }
  })();
  return { options, truncated };
}

export function useFkOptions(kind: FkKind | undefined, projectId: string | undefined) {
  const [state, setState] = useState<{ options: FkOption[]; truncated: boolean; loading: boolean; error: string | null }>(
    { options: [], truncated: false, loading: true, error: null },
  );
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!kind || !projectId) return;
    const mine = key(kind, projectId);
    const l = (k: string) => { if (k === mine) setVersion((v) => v + 1); };
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [kind, projectId]);
  useEffect(() => {
    if (!kind || !projectId) { setState({ options: [], truncated: false, loading: false, error: null }); return; }
    let alive = true;
    setState((s) => ({ options: version > 0 ? s.options : [], truncated: version > 0 ? s.truncated : false, loading: true, error: null }));
    loadFk(kind, projectId)
      .then((r) => { if (alive) setState({ options: r.options, truncated: r.truncated, loading: false, error: null }); })
      .catch((e) => { if (alive) setState({ options: [], truncated: false, loading: false, error: (e as Error).message }); });
    return () => { alive = false; };
  }, [kind, projectId, version]);
  return state;
}

export function useFkLabel(
  kind: FkKind | undefined,
  projectId: string | undefined,
  id: number | string | null | undefined,
): string | null {
  const { options } = useFkOptions(kind, projectId);
  if (id == null || id === "") return null;
  const n = Number(id);
  const found = options.find((o) => o.value === n)?.label;
  if (found) return found;
  return `#${n}`;
}
