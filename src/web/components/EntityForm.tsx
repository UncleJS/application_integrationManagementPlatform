import React, { useState } from "react";
import { Button, Input, Select, Textarea } from "./ui.tsx";

export type FieldKind = "text" | "textarea" | "number" | "boolean" | "select" | "json";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
  help?: string;
}

export function EntityForm({
  fields, initial = {}, onSubmit, submitLabel = "Save",
}: {
  fields: FieldDef[];
  initial?: Record<string, unknown>;
  onSubmit: (values: Record<string, unknown>) => Promise<void> | void;
  submitLabel?: string;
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
        let v = values[f.key];
        if (f.kind === "number" && v !== "" && v != null) v = Number(v);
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
          {f.kind === "json" && (
            <Textarea value={typeof values[f.key] === "string" ? (values[f.key] as string) : JSON.stringify(values[f.key] ?? {}, null, 2)} onChange={(e) => set(f.key, e.target.value)} placeholder='{"key":"value"}' />
          )}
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
