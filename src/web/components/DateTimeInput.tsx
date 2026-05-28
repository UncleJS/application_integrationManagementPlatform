import React, { useState } from "react";
import { Input, Button } from "./ui.tsx";

// Per the global ui-date-inputs rule: yyyy-MM-dd keyboard input for the date;
// hour 6×4 grid (00-23), minute 4×3 grid (5-min increments), second 4×3 grid
// (5-sec increments) all inside a single time-picker dropdown.

export interface DateTimeValue { date: string; time: string }   // 'yyyy-MM-dd', 'HH:mm:ss'

function pad(n: number, w = 2): string { return String(n).padStart(w, "0"); }
const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));
const MINS = Array.from({ length: 12 }, (_, i) => pad(i * 5));
const SECS = Array.from({ length: 12 }, (_, i) => pad(i * 5));

export function DateTimeInput({
  value,
  onChange,
  label,
}: {
  value: DateTimeValue;
  onChange: (next: DateTimeValue) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [h, m, s] = (value.time || "00:00:00").split(":");

  function setTime(h: string, m: string, s: string) {
    onChange({ ...value, time: `${h}:${m}:${s}` });
  }

  return (
    <div className="flex flex-col gap-1">
      {label && <label className="text-xs text-foreground">{label}</label>}
      <div className="flex items-center gap-2">
        <Input
          type="text"
          inputMode="numeric"
          placeholder="yyyy-MM-dd"
          pattern="\d{4}-\d{2}-\d{2}"
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
          className="w-36 tabnum"
        />
        <Button type="button" variant="secondary" onClick={() => setOpen((o) => !o)} className="tabnum">
          {value.time || "HH:mm:ss"}
        </Button>
      </div>
      {open && (
        <div className="mt-1 grid w-fit grid-cols-3 gap-3 rounded-md border border-border bg-elevated p-3">
          <div>
            <div className="mb-1 text-xs text-foreground">Hour</div>
            <div className="grid grid-cols-4 gap-1">
              {HOURS.map((hh) => (
                <button key={hh}
                  className={`tabnum rounded px-2 py-1 text-xs text-foreground hover:bg-surface ${hh === h ? "bg-accent text-accentFg" : ""}`}
                  onClick={() => setTime(hh, m || "00", s || "00")}>
                  {hh}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-foreground">Minute (·5)</div>
            <div className="grid grid-cols-3 gap-1">
              {MINS.map((mm) => (
                <button key={mm}
                  className={`tabnum rounded px-2 py-1 text-xs text-foreground hover:bg-surface ${mm === m ? "bg-accent text-accentFg" : ""}`}
                  onClick={() => setTime(h || "00", mm, s || "00")}>
                  {mm}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-foreground">Second (·5)</div>
            <div className="grid grid-cols-3 gap-1">
              {SECS.map((ss) => (
                <button key={ss}
                  className={`tabnum rounded px-2 py-1 text-xs text-foreground hover:bg-surface ${ss === s ? "bg-accent text-accentFg" : ""}`}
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

// Helpers for the rest of the UI: format a stored UTC ISO string into the
// viewer's local time as `yyyy-MM-dd HH:mm:ss`.
export function formatUTCToLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const Y = d.getFullYear(); const M = pad(d.getMonth() + 1); const D = pad(d.getDate());
  const h = pad(d.getHours()); const m = pad(d.getMinutes()); const s = pad(d.getSeconds());
  return `${Y}-${M}-${D} ${h}:${m}:${s}`;
}
