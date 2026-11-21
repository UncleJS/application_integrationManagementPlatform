// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Search-and-pick a login user or a group from the lightweight directory
// endpoints (/directory/users, /directory/groups). The search runs as you
// type (debounced) and the result is a plain <select>.
import React, { useEffect, useId, useState } from "react";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Input, Select } from "./ui.tsx";
import type { PrincipalType } from "../access.ts";

export interface DirUser { id: number; email: string; display_name?: string | null }
export interface DirGroup { id: number; name: string }

export function userLabel(u: { email?: string | null; display_name?: string | null }): string {
  return u.display_name ? `${u.display_name} <${u.email ?? ""}>` : (u.email ?? "");
}

export function PrincipalPicker({
  type, value, onChange, disabled, exclude,
}: {
  type: PrincipalType;
  value: string;                         // selected id as string, "" = none
  onChange: (id: string, label: string) => void;
  disabled?: boolean;
  exclude?: Set<number>;                 // ids to leave out (already members etc.)
}): JSX.Element {
  const searchId = useId();
  const selectId = useId();
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<Array<{ id: number; label: string }> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    const t = window.setTimeout(() => {
      const url = `/api/v1/directory/${type === "user" ? "users" : "groups"}?q=${encodeURIComponent(q.trim())}`;
      api.get<Array<DirUser | DirGroup>>(url, { signal: ac.signal })
        .then((rows) => {
          if (ac.signal.aborted) return;
          setErr(null);
          setOpts(rows
            .filter((r) => !exclude?.has(r.id))
            .map((r) => ({ id: r.id, label: type === "user" ? userLabel(r as DirUser) : (r as DirGroup).name })));
        })
        .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    }, 250);
    return () => { window.clearTimeout(t); ac.abort(); };
  }, [q, type, exclude]);

  // Drop a selection that a new search no longer shows.
  useEffect(() => {
    if (value && opts && !opts.some((o) => String(o.id) === value)) onChange("", "");
  }, [opts, value, onChange]);

  const noun = type === "user" ? "user" : "group";
  return (
    <div className="flex min-w-64 flex-1 flex-wrap items-end gap-2">
      <div className="flex min-w-40 flex-1 flex-col gap-1">
        <label htmlFor={searchId} className="text-xs text-foreground">Search {noun}s</label>
        <Input id={searchId} value={q} onChange={(e) => setQ(e.target.value)} disabled={disabled}
          placeholder={type === "user" ? "Name or email" : "Group name"} autoComplete="off" />
      </div>
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <label htmlFor={selectId} className="text-xs text-foreground">{type === "user" ? "User" : "Group"}</label>
        <Select id={selectId} value={value} disabled={disabled || opts == null}
          onChange={(e) => {
            const o = opts?.find((x) => String(x.id) === e.target.value);
            onChange(e.target.value, o?.label ?? "");
          }}>
          <option value="">{opts == null ? "Loading…" : opts.length === 0 ? `No matching ${noun}s` : `Select a ${noun}…`}</option>
          {opts?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      </div>
      {err && <span className="w-full text-xs text-danger">{err}</span>}
    </div>
  );
}
