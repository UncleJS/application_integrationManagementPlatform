import React, { useState } from "react";
import { Button, Input, Select, Textarea } from "./ui.tsx";
import { useFkOptions, type FkKind } from "../fk.ts";

export type FieldKind = "text" | "textarea" | "number" | "boolean" | "select" | "json" | "fk" | "custom";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  fkKind?: FkKind;
  placeholder?: string;
  help?: string;
  // For kind="custom": fully replaces the input with this rendered node.
  // The returned value is never submitted (custom fields are derived/display-only).
  render?: (ctx: EntityFormContext) => React.ReactNode;
}

export interface EntityFormContext {
  projectId?: string;
  editingRow?: Record<string, any>;
}

export function EntityForm({
  fields, initial = {}, onSubmit, submitLabel = "Save", context,
}: {
  fields: FieldDef[];
  initial?: Record<string, unknown>;
  onSubmit: (values: Record<string, unknown>) => Promise<void> | void;
  submitLabel?: string;
  context?: EntityFormContext;
}) {
  const [values, setValues] = useState<Record<string, unknown>>({ ...initial });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function set(k: string, v: unknown) { setValues((s) => ({ ...s, [k]: v })); }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const out: Record<string, unknown> = {};
      for (const f of fields) {
        if (f.kind === "custom") continue;
        let v = values[f.key];
        if ((f.kind === "number" || f.kind === "fk") && v !== "" && v != null) v = Number(v);
        if (f.kind === "boolean") v = !!v;
        if (f.kind === "json" && typeof v === "string") {
          try { v = v ? JSON.parse(v) : null; } catch { throw new Error(`${f.label} is not valid JSON`); }
        }
        if (v === "" || v === undefined) v = undefined;
        if (v !== undefined) out[f.key] = v;
      }
      await onSubmit(out);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {fields.map((f) => (
        <div key={f.key} className="flex flex-col gap-1">
          <label className="text-xs text-foreground">{f.label}{f.required && <span className="ml-1 text-danger">*</span>}</label>
          {f.kind === "text" && (
            <Input value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} required={f.required} />
          )}
          {f.kind === "number" && (
            <Input type="number" value={(values[f.key] as number) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} required={f.required} />
          )}
          {f.kind === "boolean" && (
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={!!values[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
              {f.placeholder ?? "Yes"}
            </label>
          )}
          {f.kind === "textarea" && (
            <Textarea value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} required={f.required} />
          )}
          {f.kind === "select" && (
            <Select value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} required={f.required}>
              <option value="">— select —</option>
              {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          )}
          {f.kind === "fk" && (
            <FkSelect
              fkKind={f.fkKind}
              projectId={context?.projectId}
              value={values[f.key]}
              onChange={(v) => set(f.key, v)}
              required={f.required}
            />
          )}
          {f.kind === "json" && (
            <Textarea value={typeof values[f.key] === "string" ? (values[f.key] as string) : JSON.stringify(values[f.key] ?? {}, null, 2)} onChange={(e) => set(f.key, e.target.value)} placeholder='{"key":"value"}' />
          )}
          {f.kind === "custom" && (f.render?.(context ?? {}) ?? null)}
          {f.help && <span className="text-[11px] text-foreground/70">{f.help}</span>}
        </div>
      ))}
      <div className="md:col-span-2 flex items-center justify-end gap-2">
        {err && <span className="text-sm text-danger">{err}</span>}
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : submitLabel}</Button>
      </div>
    </form>
  );
}

function FkSelect({
  fkKind, projectId, value, onChange, required,
}: {
  fkKind: FkKind | undefined;
  projectId: string | undefined;
  value: unknown;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  const { options, loading, error } = useFkOptions(fkKind, projectId);
  const v = value == null || value === "" ? "" : String(value);

  if (!fkKind) return <Input value={v} onChange={(e) => onChange(e.target.value)} placeholder="(no fkKind)" disabled />;
  if (error)   return <Input value={v} onChange={(e) => onChange(e.target.value)} placeholder={`failed: ${error}`} />;

  const groups = new Map<string, typeof options>();
  const flat: typeof options = [];
  for (const o of options) {
    if (o.group) {
      const g = groups.get(o.group) ?? [];
      g.push(o); groups.set(o.group, g);
    } else { flat.push(o); }
  }

  return (
    <Select value={v} onChange={(e) => onChange(e.target.value)} required={required} disabled={loading}>
      <option value="">{loading ? "Loading…" : options.length === 0 ? `— no ${fkKind}s yet —` : "— select —"}</option>
      {flat.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      {[...groups.entries()].map(([g, list]) => (
        <optgroup key={g} label={g}>
          {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </optgroup>
      ))}
    </Select>
  );
}
