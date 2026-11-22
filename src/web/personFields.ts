// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Fields of a person (contact). Shared by the project People tab
// (entitySchemas.ts) and the central directories (global and per client).
import type { FieldDef } from "./components/EntityForm.tsx";

export type PersonScope = "project" | "client" | "global";

export interface PersonRow {
  id: number;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  channel?: string | null;
  org?: string | null;
  department?: string | null;
  notes?: string | null;
  scope_type?: PersonScope;
  client_id?: number | null;
  project_id?: number | null;
  user_id?: number | null;
  membership_id?: number | null;
  archived_at_UTC?: string | null;
  created_at_UTC?: string;
  updated_at_UTC?: string;
  [k: string]: unknown;
}

export const personFields: FieldDef[] = [
  { key: "fullName", label: "Full name", kind: "text", required: true },
  { key: "email", label: "Email", kind: "text" },
  { key: "phone", label: "Phone", kind: "text" },
  { key: "channel", label: "Channel (slack/teams/…)", kind: "text" },
  { key: "org", label: "Organisation", kind: "text" },
  { key: "department", label: "Department", kind: "text" },
  { key: "notes", label: "Notes / area of ownership", kind: "textarea" },
];

export const SCOPE_LABEL: Record<PersonScope, string> = { project: "Project", client: "Client", global: "Global" };

/** A client or global contact, shared between projects (not owned by this project). */
export function isCentral(row: { scope_type?: string | null } | null | undefined): boolean {
  return row?.scope_type === "client" || row?.scope_type === "global";
}

/** Where a central contact is edited: the global directory or its client's People tab. */
export function directoryPath(row: PersonRow): string | null {
  if (row.scope_type === "global") return `/admin/people/${row.id}`;
  if (row.scope_type === "client" && row.client_id != null) return `/clients/${row.client_id}/people/${row.id}`;
  return null;
}
