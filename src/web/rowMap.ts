// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Form field keys are camelCase (matching the API body). DB rows come back
// snake_case. These helpers translate row → initial form values without each
// entity having to declare an explicit mapping.

import type { FieldDef } from "./components/EntityForm.tsx";
import { utcISOToLocalParts } from "./components/DateTimeInput.tsx";

export function camelToSnake(s: string): string {
  return s.replace(/[A-Z]/g, (m) => "_" + m.toLowerCase());
}

export function rowToFormValues(row: Record<string, any>, fields: FieldDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.kind === "custom") continue;
    const snake = camelToSnake(f.key);
    let v = row[snake];
    if (v === undefined) v = row[f.key];
    if (f.kind === "boolean") v = !!v;
    if (f.kind === "number" && v == null) v = "";
    if (f.kind === "fk") v = v == null ? "" : String(v);
    if (f.kind === "datetime") { out[f.key] = utcISOToLocalParts(v == null ? null : String(v)); continue; }
    if (f.kind === "json" && v != null && typeof v !== "string") v = JSON.stringify(v, null, 2);
    if (v == null) v = "";
    out[f.key] = v;
  }
  return out;
}
