// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, statusOf } from "../api.ts";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Button, Card, CardBody, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { EntityTable, type ColumnDef } from "../components/EntityTable.tsx";
import { formatUTCToLocal } from "../components/DateTimeInput.tsx";

interface DeadLetterRow {
  id: number;
  flow_id: number;
  flow_run_id?: number;
  source_pk?: string | null;
  error?: string | null;
  retryable: boolean | number;
  reprocessed_run_id?: number | null;
  attempts?: number | null;
  attempt_count?: number | null;
  updated_at_UTC?: string | null;
  created_at_UTC: string;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

interface ReprocessResult { jobId?: number; queued?: boolean; reprocessedRunId?: number }

function reprocessError(e: unknown): string {
  const s = statusOf(e);
  if (s === 403) return `You need the project editor role to reprocess dead letters (403).`;
  if (s === 409) return `Already reprocessing or not retryable (409): ${(e as Error).message}`;
  return errorMessage(e);
}

// The list API returns only open (non-archived) dead letters; a row is
// archived by the engine once its reprocess run succeeds.
export function DeadLetter(): JSX.Element {
  const { projectId } = useParams();
  const list = usePagedList<DeadLetterRow>(projectId ? `/api/v1/projects/${projectId}/dead-letter` : null);
  const { rows, err, setErr } = list;
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  async function reprocess(id: number) {
    setBusyId(id); setErr(null); setNotice(null);
    try {
      const out = await api.post<ReprocessResult>(`/api/v1/dead-letter/${id}/reprocess`);
      setNotice(out?.jobId != null
        ? `Dead letter #${id} queued for reprocessing (job #${out.jobId}). It disappears from this list once the run succeeds.`
        : `Dead letter #${id} reprocessed.`);
      list.reload();
    }
    catch (e) { setErr(reprocessError(e)); }
    finally { setBusyId(null); }
  }

  async function reprocessAll() {
    if (!rows) return;
    setBulkBusy(true); setErr(null); setNotice(null);
    const failed: Array<{ id: number; error: string }> = [];
    let ok = 0;
    for (const r of rows) {
      if (r.archived_at_UTC != null || !r.retryable) continue;
      try { await api.post(`/api/v1/dead-letter/${r.id}/reprocess`); ok++; }
      catch (e) { failed.push({ id: r.id, error: reprocessError(e) }); }
    }
    setBulkBusy(false);
    if (ok > 0) setNotice(`${ok} dead letter(s) queued for reprocessing.`);
    if (failed.length > 0) {
      setErr(`Reprocess failed for ${failed.length} row(s): ${failed.slice(0, 5).map((f) => `#${f.id} (${f.error})`).join("; ")}${failed.length > 5 ? "…" : ""}`);
    }
    list.reload();
  }

  const hasAttempts = (rows ?? []).some((r) => r.attempts != null || r.attempt_count != null);
  const hasUpdated = (rows ?? []).some((r) => r.updated_at_UTC != null);
  const hasReprocessed = (rows ?? []).some((r) => r.reprocessed_run_id != null);

  const columns: ColumnDef<DeadLetterRow>[] = [
    { key: "id", label: "DL #", className: "tabnum" },
    { key: "flow_id", label: "Flow", className: "tabnum" },
    { key: "source_pk", label: "Source PK" },
    { key: "error", label: "Error" },
    { key: "retryable", label: "Retryable", render: (r) => r.retryable ? <Pill tone="warning">yes</Pill> : <Pill tone="danger">no</Pill> },
    ...(hasAttempts ? [{ key: "attempts", label: "Attempts", className: "tabnum", render: (r: DeadLetterRow) => String(r.attempts ?? r.attempt_count ?? "") }] : []),
    ...(hasReprocessed ? [{ key: "reprocessed_run_id", label: "Last reprocess run", className: "tabnum" }] : []),
    { key: "created_at_UTC", label: "When", className: "tabnum", render: (r) => formatUTCToLocal(r.created_at_UTC) },
    ...(hasUpdated ? [{ key: "updated_at_UTC", label: "Updated", className: "tabnum", render: (r: DeadLetterRow) => formatUTCToLocal(r.updated_at_UTC) }] : []),
    {
      key: "_actions", label: "",
      render: (r) => (
        <Button variant="secondary" disabled={busyId === r.id || bulkBusy || !r.retryable}
          title={r.retryable ? undefined : "Not retryable"}
          onClick={() => reprocess(r.id)}>
          {busyId === r.id ? "Working…" : "Reprocess"}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <ScreenHeader title="Dead-letter" subtitle="Records that failed in a run. Reprocessing reuses the original idempotency key; a record already loaded successfully is skipped via its record_sync_log claim."
        actions={<Button onClick={reprocessAll} disabled={!rows?.length || bulkBusy}>{bulkBusy ? "Working…" : "Reprocess all on this page"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {notice && <Notice>{notice}</Notice>}
      <Card>
        <CardBody className="space-y-3">
          {rows == null ? (
            err ? null : <Loading />
          ) : (
            <EntityTable rows={rows} showArchived={false} columns={columns} emptyText="No open dead letters." />
          )}
          <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
        </CardBody>
      </Card>
    </div>
  );
}
