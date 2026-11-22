// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Role grants for one client or one project, to users or groups. Used by the
// client detail page and the project Overview (Project roles tab). Grants inherited from the
// project's client are shown read-only; the integration manager is appointed
// on the project Overview, so that row is read-only here too.
import React, { useCallback, useEffect, useId, useState } from "react";
import { api, errorMessage, isAbortError, statusOf, withPage } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, Select } from "./ui.tsx";
import { EntityTable, type ColumnDef } from "./EntityTable.tsx";
import { PrincipalPicker, userLabel } from "./PrincipalPicker.tsx";
import { roleLabel, type PrincipalType } from "../access.ts";

export interface RoleRow {
  id: number;
  principal_type: PrincipalType;
  user_id?: number | null;
  email?: string | null;
  display_name?: string | null;
  group_id?: number | null;
  group_name?: string | null;
  scope_type: "client" | "project";
  client_id?: number | null;
  project_id?: number | null;
  role: string;
  inherited?: boolean;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

const ALL = 1000;

function principalLabel(r: RoleRow): string {
  return r.principal_type === "group" ? (r.group_name ?? `group #${r.group_id}`) : userLabel(r);
}

function grantError(e: unknown): string {
  if (statusOf(e) === 403) return `You don't have permission to change these roles (403).`;
  if (statusOf(e) === 409) return `That user or group already has a role here (409).`;
  return errorMessage(e);
}

export function RoleAssignmentsPanel({
  scope, scopeId, canManage, grantableRoles, title = "Role assignments", onChanged,
}: {
  scope: "client" | "project";
  scopeId: number | string;
  canManage: boolean;
  grantableRoles: readonly string[];        // roles this panel may grant / switch between
  title?: string;
  onChanged?: () => void;
}): JSX.Element {
  const base = `/api/v1/${scope === "client" ? "clients" : "projects"}/${scopeId}/roles`;
  const [rows, setRows] = useState<RoleRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | "add" | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  const [ptype, setPtype] = useState<PrincipalType>("user");
  const [pid, setPid] = useState("");
  const [plabel, setPlabel] = useState("");
  const [role, setRole] = useState<string>(grantableRoles[grantableRoles.length - 1] ?? "viewer");
  const typeId = useId();
  const roleId = useId();

  useEffect(() => {
    const ac = new AbortController();
    api.get<RoleRow[]>(withPage(base, ALL, 0), { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) { setRows(r); setErr(null); } })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [base, tick]);

  const editable = (r: RoleRow) =>
    canManage && !r.inherited && r.archived_at_UTC == null && grantableRoles.includes(r.role);

  async function run(key: number | "add", fn: () => Promise<unknown>, ok: string) {
    setBusy(key); setErr(null); setNotice(null);
    try { await fn(); setNotice(ok); reload(); onChanged?.(); }
    catch (e) { setErr(grantError(e)); }
    finally { setBusy(null); }
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!pid) return;
    const body = ptype === "user"
      ? { principalType: "user", userId: Number(pid), role }
      : { principalType: "group", groupId: Number(pid), role };
    void run("add", async () => { await api.post(base, body); setPid(""); setPlabel(""); },
      `Granted ${roleLabel(role)} to ${plabel || "the selection"}.`);
  }

  const visible = (rows ?? []).filter((r) => showRemoved || r.archived_at_UTC == null);
  const own = visible.filter((r) => !r.inherited);
  const inherited = visible.filter((r) => r.inherited);

  const columns: ColumnDef<RoleRow>[] = [
    {
      key: "principal", label: "Who",
      render: (r) => (
        <span className="flex items-center gap-2">
          <Pill>{r.principal_type === "group" ? "group" : "user"}</Pill>
          <span>{principalLabel(r)}</span>
        </span>
      ),
    },
    {
      key: "role", label: "Role",
      render: (r) => editable(r) ? (
        <Select aria-label={`Role for ${principalLabel(r)}`} value={r.role} disabled={busy === r.id} className="w-44"
          onChange={(e) => {
            const v = e.target.value;
            if (v !== r.role) void run(r.id, () => api.patch(`/api/v1/roles/${r.id}`, { role: v }), `${principalLabel(r)} is now ${roleLabel(v)}.`);
          }}>
          {grantableRoles.map((x) => <option key={x} value={x}>{roleLabel(x)}</option>)}
        </Select>
      ) : (
        <span className="flex items-center gap-2">
          {roleLabel(r.role)}
          {r.role === "integration_manager" && scope === "project" && <span className="text-xs">(set on Overview)</span>}
        </span>
      ),
    },
    {
      key: "_actions", label: "",
      render: (r) => {
        if (!canManage || r.inherited) return null;
        if (r.archived_at_UTC != null) {
          return (
            <div className="flex justify-end">
              <Button variant="secondary" disabled={busy === r.id}
                onClick={() => run(r.id, () => api.post(`/api/v1/roles/${r.id}/restore`), `Restored ${principalLabel(r)}.`)}>
                {busy === r.id ? "…" : "Restore"}
              </Button>
            </div>
          );
        }
        if (!grantableRoles.includes(r.role)) return null;
        return (
          <div className="flex justify-end">
            <Button variant="ghost" disabled={busy === r.id}
              onClick={() => run(r.id, () => api.post(`/api/v1/roles/${r.id}/archive`), `Removed ${principalLabel(r)}.`)}>
              {busy === r.id ? "…" : "Remove"}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{title}</span>
          <label className="flex items-center gap-1 text-xs text-foreground">
            <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
            Show removed
          </label>
        </div>
      </CardHeader>
      <CardBody className="space-y-3">
        {canManage && (
          <form onSubmit={add} className="flex flex-wrap items-start gap-3 border-b border-border pb-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={typeId} className="text-xs text-foreground">Grant to</label>
              <Select id={typeId} value={ptype} className="w-28"
                onChange={(e) => { setPtype(e.target.value as PrincipalType); setPid(""); setPlabel(""); }}>
                <option value="user">User</option>
                <option value="group">Group</option>
              </Select>
            </div>
            <PrincipalPicker type={ptype} value={pid} onChange={(id, label) => { setPid(id); setPlabel(label); }}
              disabled={busy === "add"} />
            <div className="flex flex-col gap-1">
              <label htmlFor={roleId} className="text-xs text-foreground">Role</label>
              <Select id={roleId} value={role} onChange={(e) => setRole(e.target.value)} className="w-44">
                {grantableRoles.map((x) => <option key={x} value={x}>{roleLabel(x)}</option>)}
              </Select>
            </div>
            <Button className="mt-5" type="submit" disabled={busy === "add" || !pid}>{busy === "add" ? "Granting…" : "Grant"}</Button>
          </form>
        )}
        {err && <ErrorBox>{err}</ErrorBox>}
        {notice && <Notice>{notice}</Notice>}
        {rows == null ? (err ? null : <Loading />) : (
          <>
            <EntityTable rows={own} columns={columns} showArchived={showRemoved}
              emptyText={scope === "project" ? "No direct or group grants on this project." : "No one has a role on this client yet."} />
            {inherited.length > 0 && (
              <div className="space-y-2">
                <div className="text-sm font-semibold text-foreground">Inherited from the client (read-only)</div>
                <EntityTable rows={inherited} columns={columns.filter((c) => c.key !== "_actions")} showArchived={false} />
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
