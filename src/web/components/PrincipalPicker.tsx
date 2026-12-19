// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Search-and-pick a login user or a group from the lightweight directory
// endpoints (/directory/users, /directory/groups). The search runs as you
// type (debounced) and the matches show as a list right under the box;
// click one (or use the arrow keys and Enter) to pick it.
import React, { useEffect, useId, useState } from "react";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Button, Input } from "./ui.tsx";
import type { PrincipalType } from "../access.ts";

export interface DirUser { id: number; email: string; display_name?: string | null; has_login?: boolean }
export interface DirGroup { id: number; name: string }

export function userLabel(u: { email?: string | null; display_name?: string | null }): string {
  return u.display_name ? `${u.display_name} <${u.email ?? ""}>` : (u.email ?? "");
}

const SHOW = 10;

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
  const listId = useId();
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState<Array<{ id: number; label: string }> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState("");   // label of the picked entry
  const [hi, setHi] = useState(0);            // highlighted match

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    const t = window.setTimeout(() => {
      const url = `/api/v1/directory/${type === "user" ? "users" : "groups"}?q=${encodeURIComponent(q.trim())}`;
      api.get<Array<DirUser | DirGroup>>(url, { signal: ac.signal })
        .then((rows) => {
          if (ac.signal.aborted) return;
          setErr(null);
          setHi(0);
          setLoading(false);
          setOpts(rows
            .filter((r) => !exclude?.has(r.id))
            .map((r) => ({
              id: r.id,
              label: type === "user"
                ? `${userLabel(r as DirUser)}${(r as DirUser).has_login === false ? " (login off)" : ""}`
                : (r as DirGroup).name,
            })));
        })
        .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setErr(errorMessage(e)); setLoading(false); } });
    }, 250);
    return () => { window.clearTimeout(t); ac.abort(); };
  }, [q, type, exclude]);

  // The parent cleared the selection (e.g. after Add / Grant): back to search.
  useEffect(() => { if (!value) setPicked(""); }, [value]);

  const noun = type === "user" ? "user" : "group";
  const shown = (opts ?? []).slice(0, SHOW);
  // Keep the highlight on a real row even when the list shrinks or is empty.
  const hiAt = shown.length === 0 ? -1 : Math.min(Math.max(hi, 0), shown.length - 1);

  function choose(o: { id: number; label: string }) {
    setPicked(o.label);
    setQ("");
    onChange(String(o.id), o.label);
  }

  if (value && picked) {
    return (
      <div className="flex min-w-64 flex-1 flex-col gap-1">
        <span className="text-xs text-foreground">{type === "user" ? "User" : "Group"}</span>
        <div className="flex items-center gap-2 rounded-md border border-accent px-2 py-1 text-sm text-foreground">
          <span className="flex-1">{picked}</span>
          <Button type="button" disabled={disabled} onClick={() => { setPicked(""); onChange("", ""); }}>Change</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-64 flex-1 flex-col gap-1">
      <label htmlFor={searchId} className="text-xs text-foreground">Search {noun}s</label>
      <Input id={searchId} value={q} disabled={disabled} autoComplete="off"
        // The listbox below is always rendered, so the combobox is always expanded.
        role="combobox" aria-expanded={true} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={hiAt >= 0 ? `${listId}-${shown[hiAt]!.id}` : undefined}
        placeholder={type === "user" ? "Type a name or email" : "Type a group name"}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi(Math.max(0, Math.min(hiAt + 1, shown.length - 1))); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi(Math.max(hiAt - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); const o = hiAt >= 0 ? shown[hiAt] : undefined; if (o) choose(o); }
        }} />
      <ul id={listId} role="listbox" aria-label={`Matching ${noun}s`}
        className="max-h-56 overflow-y-auto rounded-md border border-border text-sm">
        {opts == null || (loading && shown.length === 0) ? (
          <li className="px-2 py-1 text-foreground">Searching…</li>
        ) : shown.length === 0 ? (
          <li className="px-2 py-1 text-foreground">No matching {noun}s{q.trim() ? ` for “${q.trim()}”` : ""}.</li>
        ) : shown.map((o, i) => (
          <li key={o.id} id={`${listId}-${o.id}`} role="option" aria-selected={i === hiAt}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setHi(i)}
            onClick={() => { if (!disabled) choose(o); }}
            className={`cursor-pointer px-2 py-1 text-foreground ${i === hiAt ? "bg-elevated" : ""}`}>
            {o.label}
          </li>
        ))}
        {opts != null && opts.length > SHOW && (
          <li className="px-2 py-1 text-xs text-foreground">{opts.length - SHOW} more — type more to narrow down.</li>
        )}
      </ul>
      {err && <span className="text-xs text-danger">{err}</span>}
    </div>
  );
}
