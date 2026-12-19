// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useEffect, useId, useRef, useState } from "react";
import { Input, Button } from "./ui.tsx";

// Per the global ui-date-inputs rule: yyyy-MM-dd keyboard input for the date;
// hour 6×4 grid (00-23), minute 4×3 grid (5-min increments), second 4×3 grid
// (5-sec increments) all inside a single time-picker dropdown. Values are the
// viewer's LOCAL date/time; convert with localToUTCISO before saving.

export interface DateTimeValue { date: string; time: string }   // 'yyyy-MM-dd', 'HH:mm:ss'

function pad(n: number, w = 2): string { return String(n).padStart(w, "0"); }
const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));
const MINS = Array.from({ length: 12 }, (_, i) => pad(i * 5));
const SECS = Array.from({ length: 12 }, (_, i) => pad(i * 5));

function cellClass(selected: boolean): string {
  return `tabnum rounded px-2 py-1 text-xs ${selected ? "bg-accent text-accentFg" : "text-foreground hover:bg-surface"}`;
}

export function DateTimeInput({
  value,
  onChange,
  label,
  id,
  required,
}: {
  value: DateTimeValue;
  onChange: (next: DateTimeValue) => void;
  label?: string;
  id?: string;
  required?: boolean;
}) {
  const autoId = useId();
  const dateId = id ?? `${autoId}-date`;
  const pickerId = `${autoId}-picker`;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [h, m, s] = (value.time || "00:00:00").split(":");

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); wrapRef.current?.querySelector<HTMLElement>("[data-dt-toggle]")?.focus(); }
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  function setTime(h: string, m: string, s: string) {
    onChange({ ...value, time: `${h}:${m}:${s}` });
  }

  return (
    <div ref={wrapRef} className="flex flex-col gap-1">
      {label && <label htmlFor={dateId} className="text-xs text-foreground">{label}</label>}
      <div className="flex items-center gap-2">
        <Input
          id={dateId}
          type="text"
          inputMode="numeric"
          placeholder="yyyy-MM-dd"
          pattern="\d{4}-\d{2}-\d{2}"
          value={value.date}
          required={required}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
          className="w-36 tabnum"
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => setOpen((o) => !o)}
          className="tabnum"
          aria-expanded={open}
          aria-controls={pickerId}
          aria-haspopup="true"
          aria-label={`Time ${value.time || "not set"} — open time picker`}
          data-dt-toggle=""
        >
          {value.time || "HH:mm:ss"}
        </Button>
      </div>
      {open && (
        <div id={pickerId} className="mt-1 grid w-fit grid-cols-3 gap-3 rounded-md border border-border bg-elevated p-3">
          <div role="group" aria-label="Hour">
            <div className="mb-1 text-xs text-foreground" aria-hidden="true">Hour</div>
            <div className="grid grid-cols-4 gap-1">
              {HOURS.map((hh) => (
                <button type="button" key={hh} aria-pressed={hh === h} className={cellClass(hh === h)}
                  onClick={() => setTime(hh, m || "00", s || "00")}>
                  {hh}
                </button>
              ))}
            </div>
          </div>
          <div role="group" aria-label="Minute">
            <div className="mb-1 text-xs text-foreground" aria-hidden="true">Minute (·5)</div>
            <div className="grid grid-cols-3 gap-1">
              {MINS.map((mm) => (
                <button type="button" key={mm} aria-pressed={mm === m} className={cellClass(mm === m)}
                  onClick={() => setTime(h || "00", mm, s || "00")}>
                  {mm}
                </button>
              ))}
            </div>
          </div>
          <div role="group" aria-label="Second">
            <div className="mb-1 text-xs text-foreground" aria-hidden="true">Second (·5)</div>
            <div className="grid grid-cols-3 gap-1">
              {SECS.map((ss) => (
                <button type="button" key={ss} aria-pressed={ss === s} className={cellClass(ss === s)}
                  onClick={() => setTime(h || "00", m || "00", ss)}>
                  {ss}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Format a stored UTC ISO string into the viewer's local time as
// `yyyy-MM-dd HH:mm:ss` (24h). SQL-style "yyyy-MM-dd HH:mm:ss[.ffffff]"
// without a zone is treated as UTC as well.
export function formatUTCToLocal(iso: string | Date | null | undefined): string {
  if (!iso) return "";
  const d = toDate(iso);
  if (!d) return String(iso);
  const Y = d.getFullYear(); const M = pad(d.getMonth() + 1); const D = pad(d.getDate());
  const h = pad(d.getHours()); const m = pad(d.getMinutes()); const s = pad(d.getSeconds());
  return `${Y}-${M}-${D} ${h}:${m}:${s}`;
}

function toDate(v: string | Date): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  let s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s = s.replace(" ", "T") + "Z";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Split a UTC ISO string into the viewer's local {date, time} for DateTimeInput.
export function utcISOToLocalParts(iso: string | null | undefined): DateTimeValue {
  const f = formatUTCToLocal(iso);
  if (!f || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(f)) return { date: "", time: "" };
  const [date, time] = f.split(" ");
  return { date: date!, time: time! };
}

// Inverse of formatUTCToLocal: local `yyyy-MM-dd` + `HH:mm:ss` → UTC ISO
// (`2026-11-08T14:05:09Z`). Returns null for empty or invalid input.
type LocalParse = { ok: true; iso: string } | { ok: false; reason: "format" | "range" | "dst_gap" };

function parseLocal(date: string, time: string): LocalParse {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const tm = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec((time || "00:00:00").trim());
  if (!dm || !tm) return { ok: false, reason: "format" };
  const [Y, M, D] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const [h, m, s] = [Number(tm[1]), Number(tm[2]), Number(tm[3] ?? 0)];
  if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || m > 59 || s > 59) return { ok: false, reason: "range" };
  const d = new Date(Y, M - 1, D, h, m, s);
  // The date part rolled over (e.g. 2026-02-30): not a real calendar day.
  if (d.getFullYear() !== Y || d.getMonth() !== M - 1 || d.getDate() !== D) return { ok: false, reason: "range" };
  // Valid fields but the clock reads differently: the time falls in the hour
  // skipped when the clocks go forward, so it never happens locally.
  if (d.getHours() !== h || d.getMinutes() !== m) return { ok: false, reason: "dst_gap" };
  return { ok: true, iso: d.toISOString().replace(/\.\d{3}Z$/, "Z") };
}

export function localToUTCISO(date: string, time: string): string | null {
  const r = parseLocal(date, time);
  return r.ok ? r.iso : null;
}

/** Why localToUTCISO rejected a value, worded for the user; null when it is valid. */
export function localDateTimeError(date: string, time: string): string | null {
  const r = parseLocal(date, time);
  if (r.ok) return null;
  const shown = `${date.trim()} ${(time || "00:00:00").trim()}`;
  if (r.reason === "dst_gap") {
    return `${shown} does not exist in your local time zone (the clocks skip it when daylight saving time starts). Pick a time outside that gap.`;
  }
  return "must be a valid yyyy-MM-dd HH:mm:ss date/time";
}
