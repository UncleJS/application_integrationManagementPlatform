// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useId, useState } from "react";
import { Button, Input, Select, Textarea } from "./ui.tsx";
import { DateTimeInput, localDateTimeError, localToUTCISO, type DateTimeValue } from "./DateTimeInput.tsx";
import { useFkOptions, type FkKind } from "../fk.ts";
import { ChannelsEditor, cleanChannels, type ChannelValue } from "./ChannelsEditor.tsx";
import { errorMessage } from "../api.ts";

// "datetime" fields hold {date,time} in the viewer's local zone while
// editing and are submitted as UTC ISO strings (see localToUTCISO).
// "channels" holds a list of {type, handle, primary} (ChannelsEditor) and is
// always submitted as the full list.
export type FieldKind = "text" | "textarea" | "number" | "boolean" | "select" | "json" | "fk" | "datetime" | "channels" | "custom";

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
  // Shown only when editing an existing row (e.g. server-issued IDs).
  editOnly?: boolean;
  // Starting value in create mode (e.g. a checkbox whose DB default is true).
  defaultValue?: unknown;
  // Called after the user changes this field. The returned values fill other
  // fields, but only fields that are still empty (user input is never
  // overwritten). Errors are ignored.
  onChange?: (value: unknown, ctx: EntityFormContext & { values: Record<string, unknown> }) =>
    Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
}

export interface EntityFormContext {
  projectId?: string;
  editingRow?: Record<string, any>;
}

// Normalise one raw form value into what the API expects; `undefined` means
// "empty". Throws for invalid JSON / datetime.
function normalize(f: FieldDef, raw: unknown): unknown {
  let v = raw;
  if ((f.kind === "number" || f.kind === "fk") && v !== "" && v != null) v = Number(v);
  if (f.kind === "boolean") return !!v;
  if (f.kind === "channels") return cleanChannels(v);
  if (f.kind === "json" && typeof v === "string") {
    try { v = v.trim() ? JSON.parse(v) : undefined; } catch { throw new Error(`${f.label} is not valid JSON`); }
  }
  if (f.kind === "datetime") {
    const dt = (v ?? { date: "", time: "" }) as DateTimeValue;
    if (!dt.date && !dt.time) return undefined;
    const iso = localToUTCISO(dt.date, dt.time || "00:00:00");
    if (!iso) {
      const why = localDateTimeError(dt.date, dt.time || "00:00:00") ?? "must be a valid yyyy-MM-dd HH:mm:ss date/time";
      throw new Error(why.startsWith("must ") ? `${f.label} ${why}` : `${f.label}: ${why}`);
    }
    return iso;
  }
  if (v === "" || v === undefined || v === null) return undefined;
  return v;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// Create mode (no `initial`): empty fields are omitted. Edit mode (`initial`
// given): unchanged fields are omitted, fields the user cleared are sent as
// null (PATCH semantics: null clears, omitted = unchanged).
// Callers must give each edited row its own `key` so state re-seeds per row.
export function EntityForm({
  fields, initial, onSubmit, submitLabel = "Save", context,
}: {
  fields: FieldDef[];
  initial?: Record<string, unknown>;
  onSubmit: (values: Record<string, unknown>) => Promise<void> | void;
  submitLabel?: string;
  context?: EntityFormContext;
}) {
  const formId = useId();
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const v: Record<string, unknown> = { ...(initial ?? {}) };
    if (initial == null) for (const f of fields) if (f.defaultValue !== undefined) v[f.key] = f.defaultValue;
    return v;
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const editing = initial != null;

  function set(k: string, v: unknown) { setValues((s) => ({ ...s, [k]: v })); }

  function change(f: FieldDef, v: unknown) {
    set(f.key, v);
    if (!f.onChange) return;
    Promise.resolve(f.onChange(v, { ...(context ?? {}), values: { ...values, [f.key]: v } }))
      .then((fill) => {
        if (!fill) return;
        setValues((s) => {
          const next = { ...s };
          for (const [k, fv] of Object.entries(fill)) {
            const cur = next[k];
            if ((cur === undefined || cur === null || cur === "") && fv != null && fv !== "") next[k] = fv;
          }
          return next;
        });
      })
      .catch(() => { /* prefill is best effort */ });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const out: Record<string, unknown> = {};
      for (const f of fields) {
        if (f.kind === "custom") continue;
        const v = normalize(f, values[f.key]);
        if (!editing) {
          if (v !== undefined) out[f.key] = v;
          continue;
        }
        const init = initial ?? {};
        let before: unknown;
        try { before = normalize(f, init[f.key]); } catch { before = init[f.key]; }
        if (same(v, before)) continue;
        out[f.key] = v === undefined ? null : v;
      }
      await onSubmit(out);
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {fields.filter((f) => editing || !f.editOnly).map((f) => {
        const id = `${formId}-${f.key}`;
        const helpId = f.help ? `${id}-help` : undefined;
        const common = { id, "aria-describedby": helpId, required: f.required };
        return (
          <div key={f.key} className={`flex flex-col gap-1${f.kind === "channels" ? " md:col-span-2" : ""}`}>
            {f.kind === "boolean" || f.kind === "custom" || f.kind === "datetime" || f.kind === "channels" ? (
              <span className="text-xs text-foreground" id={`${id}-label`}>{f.label}{f.required && <span aria-hidden="true" className="ml-1 text-danger">*</span>}</span>
            ) : (
              <label htmlFor={id} className="text-xs text-foreground">{f.label}{f.required && <span aria-hidden="true" className="ml-1 text-danger">*</span>}</label>
            )}
            {f.kind === "text" && (
              <Input {...common} value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} />
            )}
            {f.kind === "number" && (
              <Input {...common} type="number" value={(values[f.key] as number) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} />
            )}
            {f.kind === "boolean" && (
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input id={id} type="checkbox" aria-describedby={helpId} aria-labelledby={`${id}-label ${id}-text`} checked={!!values[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
                <span id={`${id}-text`}>{f.placeholder ?? "Yes"}</span>
              </label>
            )}
            {f.kind === "textarea" && (
              <Textarea {...common} value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} />
            )}
            {f.kind === "select" && (
              <Select {...common} value={(values[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">— select —</option>
                {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            )}
            {f.kind === "fk" && (
              <FkSelect
                id={id}
                describedBy={helpId}
                fkKind={f.fkKind}
                projectId={context?.projectId}
                value={values[f.key]}
                onChange={(v) => change(f, v)}
                required={f.required}
              />
            )}
            {f.kind === "json" && (
              <Textarea {...common} value={typeof values[f.key] === "string" ? (values[f.key] as string) : JSON.stringify(values[f.key] ?? {}, null, 2)} onChange={(e) => set(f.key, e.target.value)} placeholder='{"key":"value"}' />
            )}
            {f.kind === "datetime" && (
              <div role="group" aria-labelledby={`${id}-label`} aria-describedby={helpId}>
                <DateTimeInput
                  id={id}
                  required={f.required}
                  value={(values[f.key] as DateTimeValue | undefined) ?? { date: "", time: "" }}
                  onChange={(v) => set(f.key, v)}
                />
              </div>
            )}
            {f.kind === "channels" && (
              <ChannelsEditor labelledBy={`${id}-label`}
                value={Array.isArray(values[f.key]) ? (values[f.key] as ChannelValue[]) : []}
                onChange={(v) => set(f.key, v)} />
            )}
            {f.kind === "custom" && (f.render?.(context ?? {}) ?? null)}
            {f.help && <span id={helpId} className="text-[11px] text-secondary">{f.help}</span>}
          </div>
        );
      })}
      <div className="md:col-span-2 flex items-center justify-end gap-2">
        {err && <span role="alert" className="text-sm text-danger">{err}</span>}
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : submitLabel}</Button>
      </div>
    </form>
  );
}

function FkSelect({
  id, describedBy, fkKind, projectId, value, onChange, required,
}: {
  id: string;
  describedBy?: string;
  fkKind: FkKind | undefined;
  projectId: string | undefined;
  value: unknown;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  const { options, truncated, loading, error } = useFkOptions(fkKind, projectId);
  const v = value == null || value === "" ? "" : String(value);

  if (!fkKind) return <Input id={id} aria-describedby={describedBy} value={v} onChange={(e) => onChange(e.target.value)} placeholder="(no fkKind)" disabled />;
  if (error)   return <Input id={id} aria-describedby={describedBy} value={v} onChange={(e) => onChange(e.target.value)} placeholder={`failed: ${error}`} />;

  const groups = new Map<string, typeof options>();
  const flat: typeof options = [];
  for (const o of options) {
    if (o.group) {
      const g = groups.get(o.group) ?? [];
      g.push(o); groups.set(o.group, g);
    } else { flat.push(o); }
  }

  // Keep the stored value selectable even when it is not in the (possibly
  // truncated) option list, so saving the form never clears it silently.
  const missing = !loading && v !== "" && !options.some((o) => String(o.value) === v);

  return (
    <>
      <Select id={id} aria-describedby={describedBy} value={v} onChange={(e) => onChange(e.target.value)} required={required}
        // Only the first load disables the list: a background refresh (window
        // focus, TTL) keeps the current options usable and the focus in place.
        disabled={loading && options.length === 0}>
        <option value="">{loading && options.length === 0 ? "Loading…" : options.length === 0 ? `— no ${fkKind}s yet —` : "— select —"}</option>
        {missing && <option value={v}>#{v}</option>}
        {flat.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        {[...groups.entries()].map(([g, list]) => (
          <optgroup key={g} label={g}>
            {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </optgroup>
        ))}
      </Select>
      {truncated && !loading && (
        <p className="mt-1 text-xs text-warning" role="note">
          List truncated: only the first 1000 {fkKind}s are offered here.
        </p>
      )}
    </>
  );
}
