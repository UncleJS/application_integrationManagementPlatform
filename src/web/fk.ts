// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { useEffect, useState } from "react";
import { api } from "./api.ts";

// FK lookup registry. One entry per kind of referenced entity. Both the
// EntityForm dropdown and the EntityTable cell renderer read from the same
// per-(kind, projectId) in-memory cache so that opening a screen fetches each
// upstream list at most once.

export type FkKind = "endpoint" | "system" | "connection" | "person";

export interface FkOption {
  value: number;
  label: string;
  group?: string;
}

const cache = new Map<string, Promise<FkOption[]>>();
const key = (kind: FkKind, projectId: string) => `${kind}::${projectId}`;

// FK option lists are small reference lists; fetch up to the API max.
const FK_LIMIT = 1000;
const all = (url: string) => `${url}?limit=${FK_LIMIT}`;

// Subscribers re-load when a kind they use is invalidated.
const listeners = new Set<(k: string) => void>();

export function loadFk(kind: FkKind, projectId: string): Promise<FkOption[]> {
  const k = key(kind, projectId);
  let p = cache.get(k);
  if (!p) {
    p = fetchKind(kind, projectId).catch((e) => { cache.delete(k); throw e; });
    cache.set(k, p);
  }
  return p;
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

async function fetchKind(kind: FkKind, projectId: string): Promise<FkOption[]> {
  switch (kind) {
    case "system": {
      const rows = await api.get<any[]>(all(`/api/v1/projects/${projectId}/systems`));
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
    }
    case "endpoint": {
      const systems = await api.get<any[]>(all(`/api/v1/projects/${projectId}/systems`));
      const active = systems.filter((s) => s.archived_at_UTC == null);
      const lists = await Promise.all(
        active.map((s) =>
          api.get<any[]>(all(`/api/v1/systems/${s.id}/endpoints`)).then((rows) =>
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
      const rows = await api.get<any[]>(all(`/api/v1/projects/${projectId}/connections`));
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
    }
    case "person": {
      const rows = await api.get<any[]>(all(`/api/v1/projects/${projectId}/people`));
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({
          value: r.id,
          label: r.org ? `${r.display_name} (${r.org})` : r.display_name,
        }));
    }
  }
}

export function useFkOptions(kind: FkKind | undefined, projectId: string | undefined) {
  const [state, setState] = useState<{ options: FkOption[]; loading: boolean; error: string | null }>(
    { options: [], loading: true, error: null },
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
    if (!kind || !projectId) { setState({ options: [], loading: false, error: null }); return; }
    let alive = true;
    setState((s) => ({ options: version > 0 ? s.options : [], loading: true, error: null }));
    loadFk(kind, projectId)
      .then((options) => { if (alive) setState({ options, loading: false, error: null }); })
      .catch((e) => { if (alive) setState({ options: [], loading: false, error: (e as Error).message }); });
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
