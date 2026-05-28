import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";

export function DeadLetter(): JSX.Element {
  const { projectId } = useParams();
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>(`/api/v1/projects/${projectId}/dead-letter`)); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, [projectId]);

  async function reprocess(id: number) {
    setBusyId(id); setErr(null);
    try { await api.post(`/api/v1/dead-letter/${id}/reprocess`); await load(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusyId(null); }
  }

  async function reprocessAll() {
    if (!rows) return;
    for (const r of rows) {
      try { await api.post(`/api/v1/dead-letter/${r.id}/reprocess`); }
      catch { /* keep going */ }
    }
    await load();
  }

  return (
    <div className="space-y-3">
      <ScreenHeader title="Dead-letter" subtitle="Records that failed in the last run. Reprocessing reuses the original idempotency key; successful sinks short-circuit on the unique constraint."
        actions={<Button onClick={reprocessAll} disabled={!rows?.length}>Reprocess all</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card>
        <CardBody>
          <EntityTable
            rows={rows ?? []}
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
        </CardBody>
      </Card>
    </div>
  );
}
