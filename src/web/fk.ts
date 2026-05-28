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
  cache.delete(key(kind, projectId));
}

async function fetchKind(kind: FkKind, projectId: string): Promise<FkOption[]> {
  switch (kind) {
    case "system": {
      const rows = await api.get<any[]>(`/api/v1/projects/${projectId}/systems`);
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
    }
    case "endpoint": {
      const systems = await api.get<any[]>(`/api/v1/projects/${projectId}/systems`);
      const active = systems.filter((s) => s.archived_at_UTC == null);
      const lists = await Promise.all(
        active.map((s) =>
          api.get<any[]>(`/api/v1/systems/${s.id}/endpoints`).then((rows) =>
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
      const rows = await api.get<any[]>(`/api/v1/projects/${projectId}/connections`);
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({ value: r.id, label: `${r.stable_id} — ${r.name}` }));
    }
    case "person": {
      const rows = await api.get<any[]>(`/api/v1/projects/${projectId}/people`);
      return rows
        .filter((r) => r.archived_at_UTC == null)
        .map((r) => ({
          value: r.id,
          label: r.org ? `${r.full_name} (${r.org})` : r.full_name,
        }));
    }
  }
}

export function useFkOptions(kind: FkKind | undefined, projectId: string | undefined) {
  const [state, setState] = useState<{ options: FkOption[]; loading: boolean; error: string | null }>(
    { options: [], loading: true, error: null },
  );
  useEffect(() => {
    if (!kind || !projectId) { setState({ options: [], loading: false, error: null }); return; }
    let alive = true;
    setState({ options: [], loading: true, error: null });
    loadFk(kind, projectId)
      .then((options) => { if (alive) setState({ options, loading: false, error: null }); })
      .catch((e) => { if (alive) setState({ options: [], loading: false, error: (e as Error).message }); });
    return () => { alive = false; };
  }, [kind, projectId]);
  return state;
}

export function useFkLabel(
  kind: FkKind | undefined,
  projectId: string | undefined,
  id: number | string | null | undefined,
): string | null {
  const { options, loading } = useFkOptions(kind, projectId);
  if (id == null || id === "") return null;
  const n = Number(id);
  if (loading) return `#${n}`;
  return options.find((o) => o.value === n)?.label ?? `#${n}`;
}
