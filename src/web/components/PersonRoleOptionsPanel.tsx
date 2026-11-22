// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// "People roles": the list of roles a person can hold on a project (sponsor,
// tester, …). The effective list is the built-ins, plus the client's own
// options, plus the project's own options. Each scope edits only its own
// options; inherited entries are shown read-only. Codes never change once
// created; removing an option archives it.
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, errorMessage, isAbortError, statusOf } from "../api.ts";
import { PROJECT_PERSON_ROLE, PROJECT_PERSON_ROLE_LABEL } from "../../shared/enums.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill } from "./ui.tsx";

export interface PersonRoleOption {
  id: number;
  scope_type: "client" | "project";
  client_id: number | null;
  project_id: number | null;
  code: string;
  label: string;
  sort_order: number;
  created_at_UTC: string;
  updated_at_UTC: string;
  archived_at_UTC: string | null;
}

export type PersonRoleSource = "builtin" | "client" | "project";
export interface EffectivePersonRole { code: string; label: string; source: PersonRoleSource }

export const PERSON_ROLE_SOURCE_LABEL: Record<PersonRoleSource, string> = {
  builtin: "built-in", client: "client", project: "project",
};

const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** snake_case code derived from a label: "Change Manager" → "change_manager". */
export function codeFromLabel(label: string): string {
  const s = label.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9_]+/, "");
  return s.slice(0, 64).replace(/_+$/, "");
}

function optionError(e: unknown): string {
  const msg = (e as Error | null)?.message ?? "";
  if (msg === "role_code_inherited") return "That code is already in the inherited list (built-in or client). Pick another code.";
  if (statusOf(e) === 409) return "An option with that code already exists here (409).";
  if (statusOf(e) === 403) return "You don't have permission to change these roles (403).";
  return errorMessage(e);
}

const BUILTINS: EffectivePersonRole[] = PROJECT_PERSON_ROLE.map((c) => ({
  code: c, label: PROJECT_PERSON_ROLE_LABEL[c], source: "builtin" as const,
}));

export function PersonRoleOptionsPanel({ scope, scopeId, canEdit, title = "People roles" }: {
  scope: "client" | "project";
  scopeId: number | string;
  canEdit: boolean;
  title?: string;
}): JSX.Element {
  const base = `/api/v1/${scope === "client" ? "clients" : "projects"}/${scopeId}/person-role-options`;
  const [rows, setRows] = useState<PersonRoleOption[] | null>(null);
  const [inherited, setInherited] = useState<EffectivePersonRole[] | null>(scope === "client" ? BUILTINS : null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | "add" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const acRef = useRef<AbortController | null>(null);

  const [label, setLabel] = useState("");
  const [code, setCode] = useState("");
  const [autoCode, setAutoCode] = useState(true);
  const [editId, setEditId] = useState<number | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const labelId = useId();
  const codeId = useId();

  const reload = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const [own, eff] = await Promise.all([
        api.get<PersonRoleOption[]>(base, { signal: ac.signal }),
        scope === "project"
          ? api.get<EffectivePersonRole[]>(`${base}/effective`, { signal: ac.signal })
          : Promise.resolve(BUILTINS),
      ]);
      if (ac.signal.aborted) return;
      setRows(own);
      setInherited(eff.filter((e) => e.source !== scope));
      setErr(null);
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [base, scope]);

  useEffect(() => {
    setRows(null);
    void reload();
    return () => { acRef.current?.abort(); };
  }, [reload]);

  async function act(key: number | "add", fn: () => Promise<unknown>, ok: string): Promise<boolean> {
    setBusy(key); setErr(null); setNotice(null);
    let done = false;
    try { await fn(); setNotice(ok); done = true; }
    catch (e) { setErr(optionError(e)); }
    finally { setBusy(null); await reload(); }
    return done;
  }

  const inheritedCodes = new Set((inherited ?? []).map((r) => r.code));
  const ownCodes = new Set((rows ?? []).map((r) => r.code));
  const codeOk = CODE_RE.test(code);
  const codeClash = inheritedCodes.has(code) ? "That code is inherited (built-in or client)."
    : ownCodes.has(code) ? "That code already exists here (restore it instead)." : null;
  const canAdd = label.trim() !== "" && codeOk && codeClash == null;

  function onLabel(v: string) {
    setLabel(v);
    if (autoCode) setCode(codeFromLabel(v));
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdd) return;
    const l = label.trim();
    void act("add", () => api.post(base, { code, label: l }), `Added ${l}.`).then((ok) => {
      if (ok) { setLabel(""); setCode(""); setAutoCode(true); }
    });
  }

  function saveLabel(r: PersonRoleOption) {
    const l = editLabel.trim();
    if (!l || l === r.label) { setEditId(null); return; }
    void act(r.id, () => api.patch(`${base}/${r.id}`, { label: l }), `Renamed to ${l}.`).then((ok) => {
      if (ok) setEditId(null);
    });
  }

  const visible = (rows ?? []).filter((r) => showArchived || r.archived_at_UTC == null)
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label));
  const ownWord = scope === "client" ? "this client" : "this project";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{title}</span>
          <label className="flex items-center gap-1 text-xs text-foreground">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Show archived
          </label>
        </div>
      </CardHeader>
      <CardBody className="space-y-3 text-sm">
        <p className="text-foreground/80">
          Roles a person can hold on {scope === "client" ? "every project in this client" : "this project"} (People tab).
          {scope === "client"
            ? " Built-ins apply everywhere; options added here are available in all of this client's projects."
            : " Built-ins and the client's options are inherited; options added here apply to this project only."}
        </p>
        {canEdit && (
          <form onSubmit={add} className="flex flex-wrap items-end gap-3 border-b border-border pb-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={labelId} className="text-xs text-foreground">Label</label>
              <Input id={labelId} value={label} onChange={(e) => onLabel(e.target.value)} className="w-56"
                placeholder="e.g. Change manager" disabled={busy === "add"} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={codeId} className="text-xs text-foreground">Code</label>
              <Input id={codeId} value={code} className="w-48 font-mono" disabled={busy === "add"}
                aria-invalid={code !== "" && (!codeOk || codeClash != null)}
                onChange={(e) => { setCode(e.target.value); setAutoCode(e.target.value === ""); }} />
            </div>
            <label className="flex items-center gap-1 pb-2 text-xs text-foreground">
              <input type="checkbox" checked={autoCode}
                onChange={(e) => { setAutoCode(e.target.checked); if (e.target.checked) setCode(codeFromLabel(label)); }} />
              Code from label
            </label>
            <Button type="submit" disabled={busy === "add" || !canAdd}>{busy === "add" ? "Adding…" : "Add"}</Button>
            <div className="w-full text-xs text-foreground/70">
              {code !== "" && !codeOk
                ? "Code: lower-case letters, digits and _, starting with a letter (max 64)."
                : codeClash ?? "The code is fixed once created; the label can be changed later."}
            </div>
          </form>
        )}
        {err && <ErrorBox>{err}</ErrorBox>}
        {notice && <Notice>{notice}</Notice>}
        {rows == null ? (err ? null : <Loading />) : (
          <>
            <div className="space-y-2">
              <div className="font-semibold text-foreground">Added for {ownWord}</div>
              {visible.length === 0 ? <Empty>No options added for {ownWord} yet.</Empty> : (
                <ul className="zebra space-y-1">
                  {visible.map((r) => {
                    const archived = r.archived_at_UTC != null;
                    return (
                      <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {editId === r.id ? (
                            <Input aria-label={`Label for ${r.code}`} value={editLabel} autoFocus className="w-56"
                              disabled={busy === r.id}
                              onChange={(e) => setEditLabel(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") { e.preventDefault(); saveLabel(r); }
                                if (e.key === "Escape") { e.stopPropagation(); setEditId(null); }
                              }} />
                          ) : (
                            <span className={archived ? "italic text-archived" : "font-medium text-foreground"}>{r.label}</span>
                          )}
                          <code className="text-xs text-foreground/70">{r.code}</code>
                          {archived && <Pill tone="archived">archived</Pill>}
                        </div>
                        {canEdit && (
                          <div className="flex items-center gap-2">
                            {editId === r.id ? (
                              <>
                                <Button onClick={() => saveLabel(r)} disabled={busy === r.id || editLabel.trim() === ""}>Save</Button>
                                <Button variant="ghost" onClick={() => setEditId(null)} disabled={busy === r.id}>Cancel</Button>
                              </>
                            ) : archived ? (
                              <Button variant="secondary" disabled={busy === r.id}
                                onClick={() => void act(r.id, () => api.post(`${base}/${r.id}/restore`), `Restored ${r.label}.`)}>
                                {busy === r.id ? "…" : "Restore"}
                              </Button>
                            ) : (
                              <>
                                <Button variant="secondary" disabled={busy != null}
                                  onClick={() => { setEditId(r.id); setEditLabel(r.label); }}>Rename</Button>
                                <Button variant="ghost" disabled={busy === r.id}
                                  aria-label={`Archive ${r.label}`}
                                  onClick={() => void act(r.id, () => api.post(`${base}/${r.id}/archive`), `Archived ${r.label}.`)}>
                                  {busy === r.id ? "…" : "Archive"}
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            {inherited && inherited.length > 0 && (
              <div className="space-y-2">
                <div className="font-semibold text-foreground">
                  {scope === "client" ? "Built-in (read-only)" : "Inherited: built-in and from the client (read-only)"}
                </div>
                <ul className="flex flex-wrap gap-2">
                  {inherited.map((r) => (
                    <li key={r.code} className="flex items-center gap-1 rounded-md border border-border px-2 py-1" title={r.code}>
                      <span className="text-foreground">{r.label}</span>
                      {scope === "project" && <Pill tone={r.source === "client" ? "orange" : "neutral"}>{PERSON_ROLE_SOURCE_LABEL[r.source]}</Pill>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
