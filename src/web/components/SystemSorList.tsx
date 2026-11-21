// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Pill } from "./ui.tsx";

interface SorRow {
  id: number;
  entity: string;
  system_id: number;
  conflict_policy?: string | null;
  archived_at_UTC?: string | null;
}

// Read-only derived view of the system_of_record rows that point at this
// system. Replaces the legacy free-text `sor_for` field on the System form.
export function SystemSorList({
  projectId, systemId,
}: { projectId?: string; systemId?: number | null }) {
  const [rows, setRows] = useState<SorRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setRows(null); setErr(null);
    if (!projectId || systemId == null) return;
    const ac = new AbortController();
    api.get<SorRow[]>(`/api/v1/projects/${projectId}/sor-entries?limit=1000`, { signal: ac.signal })
      .then((all) => {
        if (ac.signal.aborted) return;
        setRows(all.filter((r) => r.system_id === systemId && r.archived_at_UTC == null));
        setErr(null);
      })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId, systemId]);

  if (systemId == null) {
    return (
      <div className="rounded-md border border-border bg-elevated p-2 text-sm text-foreground/80">
        Save the system first to link SoR entries.
      </div>
    );
  }
  if (err) {
    return (
      <div className="rounded-md border border-danger/40 bg-danger/10 p-2 text-sm text-foreground">
        Failed to load SoR entries: {err}
      </div>
    );
  }
  if (rows == null) {
    return (
      <div className="rounded-md border border-border bg-elevated p-2 text-sm text-foreground/80">
        Loading…
      </div>
    );
  }

  return (
    <div className="rounded-md border border-border bg-elevated p-2">
      {rows.length === 0 ? (
        <div className="text-sm text-foreground/80">
          No SoR entries point at this system yet.
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          {rows.map((r) => (
            <Pill key={r.id}>
              <span className="text-foreground">{r.entity}</span>
              <span className="ml-1 text-secondary tabnum">#{r.id}</span>
              {r.conflict_policy && (
                <span className="ml-1 text-secondary">· {r.conflict_policy}</span>
              )}
            </Pill>
          ))}
        </div>
      )}
      {projectId && (
        <div className="mt-2 text-xs text-foreground">
          <Link
            to={`/projects/${projectId}/sor-entries`}
            className="text-foreground underline"
          >Manage SoR entries →</Link>
        </div>
      )}
    </div>
  );
}
