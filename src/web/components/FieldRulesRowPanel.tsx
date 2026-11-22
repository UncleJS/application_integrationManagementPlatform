// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Field rules of a mapping: one line per target field, saying which source
// field feeds it and how the value is transformed. Shown as a sub-line under
// each mapping row, with a window to add, edit, archive and restore rules.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { rowToFormValues } from "../rowMap.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Notice, Pill, Textarea } from "./ui.tsx";
import { EntityTable, type ColumnDef } from "./EntityTable.tsx";
import { EntityForm, type FieldDef } from "./EntityForm.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";
import { KNOWN_TRANSFORMS } from "../../mapping/transform.ts";

const ALL = 1000; // API max page size.

// What each transform does, shown next to its name in the select.
const TRANSFORM_HINTS: Record<string, string> = {
  copy: "value as is",
  trim: "strip surrounding spaces",
  upper: "UPPER CASE",
  lower: "lower case",
  constant: "fixed value (args.value)",
  concat: "join fields (args.parts, args.sep)",
  coerce: "convert type (args.type)",
  enum_lookup: "map codes (args.table)",
  json_path: "read a nested value (args.path)",
};
const TRANSFORMS: { value: string; label: string }[] = KNOWN_TRANSFORMS.map((t) => ({
  value: t,
  label: TRANSFORM_HINTS[t] ? `${t} — ${TRANSFORM_HINTS[t]}` : t,
}));

const fieldRuleFields: FieldDef[] = [
  { key: "ordinal", label: "Order", kind: "number", placeholder: "0", help: "Rules are applied in ascending order." },
  { key: "sourceField", label: "Source field", kind: "text", required: true },
  { key: "sourceType", label: "Source type", kind: "text", placeholder: "string, number, boolean, date" },
  { key: "targetField", label: "Target field", kind: "text", required: true },
  { key: "targetType", label: "Target type", kind: "text", placeholder: "string, number, boolean, date" },
  { key: "transform", label: "Transform", kind: "select", options: TRANSFORMS, defaultValue: "copy" },
  { key: "transformArgs", label: "Transform args (JSON)", kind: "json",
    help: 'e.g. {"value":"X"} for constant, {"parts":["first","last"],"sep":" "} for concat, {"type":"number"} for coerce, {"path":"a.b"} for json_path.' },
  { key: "required", label: "Required", kind: "boolean", placeholder: "Fail the record when the value is empty" },
  { key: "defaultIfEmpty", label: "Default if empty", kind: "text" },
  { key: "notes", label: "Notes", kind: "textarea" },
];

interface MappingRow { id: number; stable_id?: string; entity?: string }

interface FieldRuleRow {
  id: number;
  ordinal: number;
  source_field: string;
  source_type?: string | null;
  target_field: string;
  target_type?: string | null;
  transform: string;
  transform_args?: unknown;
  required?: boolean | number;
  default_if_empty?: string | null;
  notes?: string | null;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

const byOrdinal = (a: FieldRuleRow, b: FieldRuleRow) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0) || a.id - b.id;

export function FieldRulesRowPanel({ mapping, projectId }: { mapping: MappingRow; projectId: string }): JSX.Element {
  const [rows, setRows] = useState<FieldRuleRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Viewers and locked projects can browse the rules but not change them.
  const canWrite = useCanWriteProject(projectId);
  const listUrl = withPage(`/api/v1/mappings/${mapping.id}/field-rules`, ALL, 0);
  const acRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const r = await api.get<FieldRuleRow[]>(listUrl, { signal: ac.signal });
      if (!ac.signal.aborted) { setRows(r.slice().sort(byOrdinal)); setErr(null); }
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [listUrl]);

  useEffect(() => {
    setRows(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const active = useMemo(() => (rows ?? []).filter((r) => r.archived_at_UTC == null), [rows]);

  const summary = (
    <SummaryLinks title="Field rules" emptyText="none yet"
      items={rows == null ? null : active.map((r) => ({ key: r.id, label: `${r.source_field} → ${r.target_field}` }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">{summary}</span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage field rules" : "View field rules"}
      </Button>
      <Modal
        open={open}
        label={`Field rules for ${mapping.entity ?? mapping.stable_id ?? "mapping"}`}
        onClose={() => setOpen(false)}
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">Field rules —</span>
            {mapping.stable_id && <Pill>{mapping.stable_id}</Pill>}
            <span>{mapping.entity}</span>
          </div>
        }
      >
        <ManageBody mappingId={mapping.id} rows={rows} onReload={load} canWrite={canWrite} />
      </Modal>
    </div>
  );
}

function ManageBody({ mappingId, rows, onReload, canWrite }: {
  mappingId: number;
  rows: FieldRuleRow[] | null;
  onReload: () => Promise<void>;
  canWrite: boolean;   // false: read-only list, no create/edit/archive/restore
}): JSX.Element {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<FieldRuleRow | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  async function setArchived(id: number, archive: boolean) {
    setBusy(id); setErr(null);
    try {
      await api.post(`/api/v1/field-rules/${id}/${archive ? "archive" : "restore"}`);
      if (archive && editing?.id === id) setEditing(null);
      await onReload();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const visibleRows = useMemo(() => {
    if (!rows) return [];
    return showArchived ? rows : rows.filter((r) => r.archived_at_UTC == null);
  }, [rows, showArchived]);
  const archivedCount = rows?.filter((r) => r.archived_at_UTC != null).length ?? 0;
  // New rules go after the last one unless the user picks an order.
  const nextOrdinal = (rows ?? []).reduce((m, r) => Math.max(m, Number(r.ordinal) || 0), -1) + 1;

  const columns: ColumnDef<FieldRuleRow>[] = [
    { key: "ordinal", label: "Order", className: "tabnum" },
    { key: "source_field", label: "Source field" },
    { key: "source_type", label: "Source type" },
    { key: "transform", label: "Transform" },
    { key: "target_field", label: "Target field" },
    { key: "target_type", label: "Target type" },
    { key: "required", label: "Required", render: (r) => (r.required ? "Yes" : "No") },
    { key: "default_if_empty", label: "Default" },
    { key: "created_at_UTC", label: "Created" },
  ];

  const actionColumn: ColumnDef<FieldRuleRow> = {
    key: "_actions", label: "",
    render: (r) => {
      const archived = r.archived_at_UTC != null;
      const working = busy === r.id;
      return (
        <div className="flex items-center justify-end gap-1">
          {!archived && (
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); setEditing(r); setCreating(false); }}>
              Edit
            </Button>
          )}
          {archived ? (
            <Button variant="secondary" disabled={working} onClick={(e) => { e.stopPropagation(); void setArchived(r.id, false); }}>
              {working ? "…" : "Restore"}
            </Button>
          ) : (
            <Button variant="ghost" disabled={working} onClick={(e) => { e.stopPropagation(); void setArchived(r.id, true); }}>
              {working ? "…" : "Archive"}
            </Button>
          )}
        </div>
      );
    },
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-1 text-xs text-foreground">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived
          {archivedCount > 0 && <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-foreground tabnum">{archivedCount}</span>}
        </label>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => setPreviewing((v) => !v)}>
            {previewing ? "Hide preview" : "Preview"}
          </Button>
          {canWrite && (
            <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>
              {creating ? "Cancel" : "New field rule"}
            </Button>
          )}
        </div>
      </div>

      {previewing && <PreviewCard mappingId={mappingId} rows={rows} />}

      {err && <ErrorBox>{err}</ErrorBox>}

      {canWrite && creating && (
        <Card>
          <CardHeader>New field rule</CardHeader>
          <CardBody>
            <EntityForm
              key={`new-${nextOrdinal}`}
              fields={fieldRuleFields.map((f) => (f.key === "ordinal" ? { ...f, defaultValue: String(nextOrdinal) } : f))}
              submitLabel="Create"
              onSubmit={async (vals) => {
                await api.post(`/api/v1/mappings/${mappingId}/field-rules`, vals as any);
                setCreating(false);
                await onReload();
              }}
            />
          </CardBody>
        </Card>
      )}

      {canWrite && editing && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Edit field rule</span>
              <Pill>{editing.source_field} → {editing.target_field}</Pill>
              <span className="text-secondary tabnum">#{editing.id}</span>
              <Button variant="primary" className="ml-auto" onClick={() => setEditing(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              key={editing.id}
              fields={fieldRuleFields}
              initial={rowToFormValues(editing, fieldRuleFields)}
              submitLabel="Save changes"
              onSubmit={async (vals) => {
                await api.patch(`/api/v1/field-rules/${editing.id}`, vals as any);
                setEditing(null);
                await onReload();
              }}
            />
          </CardBody>
        </Card>
      )}

      <EntityTable
        rows={visibleRows}
        columns={canWrite ? [...columns, actionColumn] : columns}
        onRow={canWrite ? (r) => { setEditing(r); setCreating(false); } : undefined}
        canOpen={(r) => r.archived_at_UTC == null}
        rowLabel={() => "Open to edit"}
        emptyText={showArchived ? "No field rules." : canWrite ? "No active field rules. Click 'New field rule' to add one." : "No active field rules."}
      />
    </div>
  );
}

interface PreviewResult { ok: boolean; out?: Record<string, unknown>; errors?: string[]; warnings?: string[] }

// A sample source record with one empty value per source field the active
// rules read, as a starting point for the preview.
function sampleSkeleton(rows: FieldRuleRow[] | null): string {
  const keys = new Set<string>();
  for (const r of rows ?? []) {
    if (r.archived_at_UTC != null) continue;
    if (r.source_field && r.source_field !== "*") keys.add(r.source_field);
    const args = r.transform_args;
    const parsed = typeof args === "string" ? (() => { try { return JSON.parse(args); } catch { return null; } })() : args;
    if (r.transform === "concat" && parsed && Array.isArray((parsed as { parts?: unknown }).parts)) {
      for (const part of (parsed as { parts: unknown[] }).parts) keys.add(String(part));
    }
  }
  const o: Record<string, string> = {};
  for (const k of keys) o[k] = "";
  return JSON.stringify(o, null, 2);
}

// Runs a sample record through the mapping's active rules on the server.
// Read-only, so viewers and locked projects can use it too.
function PreviewCard({ mappingId, rows }: { mappingId: number; rows: FieldRuleRow[] | null }): JSX.Element {
  const skeleton = useMemo(() => sampleSkeleton(rows), [rows]);
  const [sample, setSample] = useState<string | null>(null); // null: show the skeleton
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const text = sample ?? skeleton;

  async function run() {
    setErr(null); setResult(null);
    let record: unknown;
    try { record = JSON.parse(text); } catch (e) {
      setErr(`Invalid JSON: ${(e as Error).message}`);
      return;
    }
    if (record == null || typeof record !== "object" || Array.isArray(record)) {
      setErr("The sample record must be a JSON object.");
      return;
    }
    setRunning(true);
    try {
      setResult(await api.post<PreviewResult>(`/api/v1/mappings/${mappingId}/preview`, { record: record as Record<string, unknown> }));
    } catch (e) { setErr(errorMessage(e)); }
    finally { setRunning(false); }
  }

  return (
    <Card>
      <CardHeader>Preview</CardHeader>
      <CardBody className="space-y-2">
        <label className="block text-xs text-foreground" htmlFor={`preview-${mappingId}`}>
          Sample source record (JSON). Nothing is saved.
        </label>
        <Textarea id={`preview-${mappingId}`} rows={8} className="font-mono text-xs" spellCheck={false}
          value={text} onChange={(e) => setSample(e.target.value)} />
        <div className="flex justify-end">
          <Button disabled={running} onClick={() => void run()}>{running ? "Running…" : "Run preview"}</Button>
        </div>
        {err && <ErrorBox>{err}</ErrorBox>}
        {result && !result.ok && (
          <ErrorBox>
            <div className="font-semibold">The record does not pass the rules:</div>
            <ul className="ml-4 list-disc">{(result.errors ?? []).map((m, i) => <li key={i}>{m}</li>)}</ul>
          </ErrorBox>
        )}
        {result?.ok && (
          <pre className="whitespace-pre-wrap break-all rounded-md border border-border bg-elevated p-2 font-mono text-xs text-foreground">
            {JSON.stringify(result.out ?? {}, null, 2)}
          </pre>
        )}
        {result && (result.warnings?.length ?? 0) > 0 && (
          <Notice>
            <div className="font-semibold">Warnings</div>
            <ul className="ml-4 list-disc">{result.warnings!.map((m, i) => <li key={i}>{m}</li>)}</ul>
          </Notice>
        )}
      </CardBody>
    </Card>
  );
}
