import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";

interface DeadLetterRow {
  id: number;
  flow_id: number;
  source_pk?: string | null;
  error?: string | null;
  retryable: boolean;
  created_at_UTC: string;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

export function DeadLetter(): JSX.Element {
  const { projectId } = useParams();
  const [rows, setRows] = useState<DeadLetterRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  async function load() {
    setErr(null);
    try { setRows(await api.get<DeadLetterRow[]>(`/api/v1/projects/${projectId}/dead-letter`)); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { setRows(null); load(); }, [projectId]);

  async function reprocess(id: number) {
    setBusyId(id); setErr(null);
    try { await api.post(`/api/v1/dead-letter/${id}/reprocess`); await load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusyId(null); }
  }

  async function reprocessAll() {
    if (!rows) return;
    setBulkBusy(true); setErr(null);
    const failed: Array<{ id: number; error: string }> = [];
    for (const r of rows) {
      if (r.archived_at_UTC != null) continue;
      try { await api.post(`/api/v1/dead-letter/${r.id}/reprocess`); }
      catch (e) { failed.push({ id: r.id, error: (e as Error).message }); }
    }
    setBulkBusy(false);
    if (failed.length > 0) {
      setErr(`Reprocess failed for ${failed.length} row(s): ${failed.slice(0, 5).map((f) => `#${f.id} (${f.error})`).join("; ")}${failed.length > 5 ? "…" : ""}`);
    }
    await load();
  }

  return (
    <div className="space-y-3">
      <ScreenHeader title="Dead-letter" subtitle="Records that failed in the last run. Reprocessing reuses the original idempotency key; successful sinks short-circuit on the unique constraint."
        actions={<Button onClick={reprocessAll} disabled={!rows?.length || bulkBusy}>{bulkBusy ? "Working…" : "Reprocess all"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card>
        <CardBody>
          {rows == null ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center text-foreground">Loading…</div>
          ) : (
            <EntityTable
              rows={rows}
              columns={[
                { key: "id", label: "DL #", className: "tabnum" },
                { key: "flow_id", label: "Flow", className: "tabnum" },
                { key: "source_pk", label: "Source PK" },
                { key: "error", label: "Error" },
                { key: "retryable", label: "Retryable", render: (r) => r.retryable ? <Pill tone="warning">yes</Pill> : <Pill tone="danger">no</Pill> },
                { key: "created_at_UTC", label: "When" },
                {
                  key: "_actions", label: "",
                  render: (r) => (
                    <Button variant="secondary" disabled={busyId === r.id || r.archived_at_UTC != null} onClick={() => reprocess(r.id)}>
                      {busyId === r.id ? "Working…" : (r.archived_at_UTC ? "Done" : "Reprocess")}
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
