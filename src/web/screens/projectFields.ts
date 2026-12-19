// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Project form fields and helpers shared by the project list, the New project
// page and the project overview's Edit mode.
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage, isAbortError } from "../api.ts";
import type { FieldDef } from "../components/EntityForm.tsx";
import { isAdmin, type Me } from "../access.ts";

export interface ClientOpt { id: number; code: string; name: string; archived_at_UTC?: string | null; my_role?: string | null }

/** Client filter value meaning "projects without a client". */
export const UNASSIGNED = "none";

export const baseFields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true, help: "Must be unique among active projects" },
  { key: "status", label: "Status", kind: "select", options: [
    { value: "draft", label: "Draft" }, { value: "in_review", label: "In review" }, { value: "approved", label: "Approved" },
  ] },
  { key: "problemStatement", label: "Problem statement", kind: "textarea" },
  { key: "desiredOutcome", label: "Desired outcome", kind: "textarea" },
  { key: "scope", label: "Scope", kind: "textarea" },
  { key: "outOfScope", label: "Out of scope", kind: "textarea" },
];

// The select gives a string; the API wants a number or null (= Unassigned).
export function withClientId(vals: Record<string, unknown>): Record<string, unknown> {
  if (!("clientId" in vals)) return vals;
  const v = vals.clientId;
  return { ...vals, clientId: v == null || v === "" ? null : Number(v) };
}

/** Active clients, sorted by name. Errors go to `onError`. */
export function useClientOptions(onError: (msg: string) => void): ClientOpt[] {
  const [clients, setClients] = useState<ClientOpt[]>([]);
  useEffect(() => {
    const ac = new AbortController();
    api.get<ClientOpt[]>("/api/v1/clients?limit=1000&offset=0", { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setClients(r.filter((c) => c.archived_at_UTC == null).sort((a, b) => a.name.localeCompare(b.name, "en"))); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) onError(errorMessage(e)); });
    return () => ac.abort();
  }, [onError]);
  return clients;
}

/** Admins may put a project in any client; others only where they may create. */
export function creatableClientsFor(clients: ClientOpt[], me: Me | null | undefined): ClientOpt[] {
  return isAdmin(me) ? clients
    : clients.filter((c) => c.my_role === "client_admin" || c.my_role === "editor");
}

/** Project fields with a Client / System picker after the name. */
export function projectFieldsFor(creatable: ClientOpt[], me: Me | null | undefined): FieldDef[] {
  return [
    baseFields[0]!,
    { key: "clientId", label: "Client / System", kind: "select",
      help: isAdmin(me) ? "Leave empty for Unassigned" : "A client where you are client admin or editor",
      options: creatable.map((c) => ({ value: String(c.id), label: `${c.code} — ${c.name}` })) },
    ...baseFields.slice(1),
  ];
}

/** Fields for editing a project: the client picker only for those who may move it somewhere. */
export function editFieldsFor(creatable: ClientOpt[], me: Me | null | undefined): FieldDef[] {
  return isAdmin(me) || creatable.length > 0 ? projectFieldsFor(creatable, me) : baseFields;
}

/** Hook form of the above for a screen: clients, creatable clients, create and edit fields. */
export function useProjectFields(onError: (msg: string) => void, me: Me | null | undefined) {
  const clients = useClientOptions(onError);
  const creatableClients = useMemo(() => creatableClientsFor(clients, me), [clients, me]);
  const fields = useMemo(() => projectFieldsFor(creatableClients, me), [creatableClients, me]);
  const editFields = useMemo(() => editFieldsFor(creatableClients, me), [creatableClients, me]);
  return { clients, creatableClients, fields, editFields };
}
