// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Field rules of a mapping: one line per target field, saying which source
// field feeds it and how the value is transformed. Shown as a sub-line under
// each mapping row, with a window to add, edit, archive and restore rules.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { rowToFormValues } from "../rowMap.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Pill } from "./ui.tsx";
import { EntityTable, type ColumnDef } from "./EntityTable.tsx";
import { EntityForm, type FieldDef } from "./EntityForm.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";

const ALL = 1000; // API max page size.

// Mirrors KNOWN_TRANSFORMS in src/engine/transform.ts (not imported: the
// engine module pulls in the database client).
const TRANSFORMS: { value: string; label: string }[] = [
  { value: "copy", label: "copy — value as is" },
  { value: "trim", label: "trim — strip surrounding spaces" },
  { value: "upper", label: "upper — UPPER CASE" },
  { value: "lower", label: "lower — lower case" },
  { value: "constant", label: "constant — fixed value (args.value)" },
  { value: "concat", label: "concat — join fields (args.parts, args.sep)" },
  { value: "coerce", label: "coerce — convert type (args.type)" },
  { value: "enum_lookup", label: "enum_lookup — map codes (args.table)" },
  { value: "json_path", label: "json_path — read a nested value (args.path)" },
];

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
        {canWrite && (
          <Button onClick={() => { setCreating((c) => !c); setEditing(null); }}>
            {creating ? "Cancel" : "New field rule"}
          </Button>
        )}
      </div>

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
