// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React from "react";
import type { ColumnDef } from "./components/EntityTable.tsx";
import type { FieldDef } from "./components/EntityForm.tsx";
import { useParams } from "react-router-dom";
import { useFkLabel, type FkKind } from "./fk.ts";
import { api } from "./api.ts";
import { EndpointsRowPanel } from "./components/EndpointsRowPanel.tsx";
import { SystemSorList } from "./components/SystemSorList.tsx";
import { SystemPeoplePanel } from "./components/SystemPeoplePanel.tsx";
import { RaciPanel } from "./components/RaciPanel.tsx";
import { FieldRulesRowPanel } from "./components/FieldRulesRowPanel.tsx";
import { FirewallLinksPanel } from "./components/FirewallLinksPanel.tsx";
import { ConnectionPeoplePanel } from "./components/ConnectionPeoplePanel.tsx";
import { EnvOverlaysPanel } from "./components/EnvOverlaysPanel.tsx";
import { PersonLinksRowPanel } from "./components/PersonLinksRowPanel.tsx";
import { scopeColumn } from "./components/PeopleDirectory.tsx";
import { AddFromDirectory, CentralRowActions, PersonDetailExtras } from "./components/ProjectPeopleExtras.tsx";
import { isCentral, personFields } from "./personFields.ts";
import {
  SYSTEM_ROLE, SYSTEM_HOSTING, SYSTEM_AUTH_METHOD,
  CONNECTION_PROTOCOL, CONNECTION_DIRECTION,
  MAPPING_DIRECTION, UNIQUE_KEY_STRATEGY, UNMAPPED_POLICY,
  FW_PROTOCOL, FW_STATUS,
  CONFLICT_POLICY, FUNCTIONAL_REQ_PRIORITY, OPEN_QUESTION_STATUS, RISK_LEVEL,
  ERROR_RETRY_BACKOFF, ERROR_PARTIAL_FAILURE,
} from "../shared/enums.ts";

const opts = (values: readonly string[]) => values.map((v) => ({ value: v, label: v }));

// Hostname + IP of the system that owns an endpoint, keyed for the source or
// dest side of a connection form (used to prefill empty fields).
async function endpointSystemAddress(endpointId: unknown, side: "source" | "dest"): Promise<Record<string, unknown> | void> {
  const id = Number(endpointId);
  if (!Number.isInteger(id) || id < 1) return;
  const ep = await api.get<{ system_id: number }>(`/api/v1/endpoints/${id}`);
  const sys = await api.get<{ hostname: string | null; ip_address: string | null }>(`/api/v1/systems/${ep.system_id}`);
  return { [`${side}Host`]: sys.hostname, [`${side}Ip`]: sys.ip_address };
}

// One schema descriptor per entity. The EntityScreen component reads from this
// list — adding a new project-scoped entity means appending one item here.

export interface EntityScreenSchema {
  path: string;                                   // route path under /projects/:projectId
  /** Record name for "New …" / "Edit …" titles when stripping a trailing "s" from label is wrong. */
  singularLabel?: string;
  label: string;                                  // nav label
  description: string;                            // one-line page description
  listUrl: (projectId: string) => string;         // GET list
  createUrl: (projectId: string) => string;       // POST create
  itemUrl?: (projectId: string, id: number) => string;
  //   PATCH / archive / restore base. Defaults to `${createUrl(p)}/${id}`.
  //   Override for entities whose item routes live at /api/v1/<entity>/:id
  //   instead of under /projects/:projectId/<entity>/:id.
  columns: ColumnDef[];
  fields: FieldDef[];
  rowExtras?: (row: any, ctx: { projectId?: string }) => React.ReactNode;
  /** Extra buttons in the list header, shown to project writers next to New. */
  headerActions?: (ctx: { projectId: string; reload: () => void }) => React.ReactNode;
  /** Replaces the default Edit / Archive row actions for this row when it returns something. */
  rowActions?: (row: any, ctx: RowActionCtx) => React.ReactNode | undefined;
  /** Rows that are not edited here (e.g. shared people): the record page shows no form. */
  readOnlyRow?: (row: any) => boolean;
  /** Extra content on the record page, after the form (or instead of it for read-only rows). */
  detailExtras?: (row: any, ctx: DetailCtx) => React.ReactNode;
}

export interface RowActionCtx { projectId: string; open: () => void; reload: () => void; setErr: (msg: string | null) => void }
export interface DetailCtx { projectId: string; canWrite: boolean; back: () => void; reload: () => void }

const projScopedItem = (path: string) =>
  (p: string, id: number) => `/api/v1/${path}/${id}`;

/** First line of a long text, cut to 60 characters, as a RACI panel label. */
const shortLabel = (v: unknown): string => {
  const line = String(v ?? "").split("\n")[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};
/** The RACI panel under a row; every open question, assumption and risk needs an Accountable. */
const raciRow = (workItemType: string, labelKey: string) =>
  (row: any, { projectId }: { projectId?: string }) =>
    projectId
      ? React.createElement(RaciPanel, { projectId, workItemType, workItemId: row.id, label: shortLabel(row[labelKey]), variant: "row" })
      : null;

const idCol = { key: "stable_id", label: "ID", className: "tabnum" };
const createdCol = { key: "created_at_UTC", label: "Created" };
/** A boolean DB column (0/1 or true/false) shown as Yes / No. */
const yesNoCol = (key: string, label: string): ColumnDef => ({
  key, label, render: (r: any) => (r[key] == null ? "" : r[key] ? "Yes" : "No"),
});

// Stable IDs (FR-01, NFR-01, BR-01, …) are issued by the server on create and
// cannot be changed: display-only on edit, absent on create.
const stableIdField = (example: string): FieldDef => ({
  key: "_stableId", label: "Stable ID", kind: "custom", editOnly: true,
  help: `Issued by the server (e.g. ${example}); not editable.`,
  render: (ctx) => React.createElement("span", { className: "text-sm text-foreground tabnum" }, ctx.editingRow?.stable_id ?? "—"),
});

function FkCell({ kind, id }: { kind: FkKind; id: number | null | undefined }) {
  const { projectId } = useParams();
  const label = useFkLabel(kind, projectId, id);
  if (label == null) return React.createElement(React.Fragment, null, "");
  return React.createElement(React.Fragment, null, label);
}

export const fkCol = (key: string, label: string, kind: FkKind): ColumnDef => ({
  key, label,
  render: (r: any) => React.createElement(FkCell, { kind, id: r[key] }),
});

export const entityScreens: EntityScreenSchema[] = [
  {
    path: "people", label: "People",
    description: "Contacts and owners involved in this project: its own, and shared client / global contacts.",
    listUrl: (p) => `/api/v1/projects/${p}/people`,
    createUrl: (p) => `/api/v1/projects/${p}/people`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "full_name", label: "Name" },
      scopeColumn,
      { key: "email", label: "Email" },
      { key: "org", label: "Org" },
      { key: "notes", label: "Notes" },
      createdCol,
    ],
    fields: personFields,
    // Everything the person is linked to: project roles, systems, connections, RACI.
    rowExtras: (row, { projectId }) =>
      projectId ? React.createElement(PersonLinksRowPanel, { person: row, projectId }) : null,
    // Shared (client / global) contacts are picked from the directory and
    // edited there; on the project they can only be removed.
    headerActions: ({ projectId, reload }) => React.createElement(AddFromDirectory, { projectId, onAdded: reload }),
    rowActions: (row, { projectId, open, reload, setErr }) => isCentral(row)
      ? React.createElement(CentralRowActions, { row, projectId, onOpen: open, onDone: reload, onError: setErr })
      : undefined,
    readOnlyRow: isCentral,
    detailExtras: (row, ctx) => React.createElement(PersonDetailExtras, { row, ...ctx }),
  },
  {
    path: "systems", label: "Systems",
    description: "Applications and platforms that take part in this project's integrations.",
    listUrl: (p) => `/api/v1/projects/${p}/systems`,
    createUrl: (p) => `/api/v1/projects/${p}/systems`,
    itemUrl: projScopedItem("systems"),
    columns: [
      idCol,
      { key: "name", label: "Name" },
      { key: "role", label: "Role" },
      { key: "vendor", label: "Vendor" },
      { key: "auth_method", label: "Auth" },
      { key: "base_url", label: "Base URL" },
      { key: "hostname", label: "Hostname" },
      createdCol,
    ],
    fields: [
      { key: "name", label: "Name", kind: "text", required: true },
      { key: "role", label: "Role", kind: "select", options: opts(SYSTEM_ROLE) },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "product", label: "Product", kind: "text" },
      { key: "version", label: "Version", kind: "text" },
      { key: "hosting", label: "Hosting", kind: "select", options: opts(SYSTEM_HOSTING) },
      { key: "authMethod", label: "Auth method", kind: "select", options: opts(SYSTEM_AUTH_METHOD) },
      { key: "baseUrl", label: "Base URL", kind: "text" },
      { key: "hostname", label: "Hostname", kind: "text", placeholder: "crm.example.internal" },
      { key: "ipAddress", label: "IP address", kind: "text", placeholder: "10.0.0.10 or IPv6" },
      { key: "apiDocUrl", label: "API doc URL", kind: "text" },
      { key: "sandboxAvailable", label: "Sandbox available", kind: "boolean" },
      {
        key: "_sorFor", label: "System-of-record for", kind: "custom",
        help: "Derived from SoR entries that point at this system.",
        render: (ctx) => React.createElement(SystemSorList, {
          projectId: ctx.projectId,
          systemId: ctx.editingRow?.id ?? null,
        }),
      },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
    rowExtras: (row, { projectId }) =>
      projectId
        ? React.createElement("div", { className: "space-y-1" },
            React.createElement(EndpointsRowPanel, { system: row, projectId }),
            React.createElement(SystemPeoplePanel, { system: row, projectId }),
            React.createElement(RaciPanel, { projectId, workItemType: "system", workItemId: row.id, label: row.name ?? row.stable_id, variant: "row" }))
        : null,
  },
  {
    path: "connections", label: "Connections",
    description: "Network links between system hosts: ports, protocol and direction.",
    listUrl: (p) => `/api/v1/projects/${p}/connections`,
    createUrl: (p) => `/api/v1/projects/${p}/connections`,
    itemUrl: projScopedItem("connections"),
    columns: [
      idCol,
      { key: "name", label: "Name" },
      fkCol("source_endpoint_id", "Source endpoint", "endpoint"),
      fkCol("dest_endpoint_id", "Dest endpoint", "endpoint"),
      { key: "source_host", label: "Source host" },
      { key: "dest_host", label: "Dest host" },
      { key: "ports", label: "Ports" },
      { key: "protocol", label: "Proto" },
      { key: "direction", label: "Direction" },
      createdCol,
    ],
    fields: [
      { key: "name", label: "Name", kind: "text", required: true },
      { key: "sourceEndpointId", label: "Source endpoint", kind: "fk", fkKind: "endpoint", required: true,
        onChange: (v) => endpointSystemAddress(v, "source") },
      { key: "destEndpointId", label: "Dest endpoint", kind: "fk", fkKind: "endpoint", required: true,
        onChange: (v) => endpointSystemAddress(v, "dest") },
      { key: "ports", label: "Ports", kind: "text" },
      { key: "protocol", label: "Protocol", kind: "select", options: opts(CONNECTION_PROTOCOL) },
      { key: "direction", label: "Direction", kind: "select", required: true, options: opts(CONNECTION_DIRECTION) },
      { key: "sourceHost", label: "Source host", kind: "text", help: "Filled from the source endpoint's system when empty." },
      { key: "sourceIp", label: "Source IP", kind: "text" },
      { key: "sourceCidr", label: "Source CIDR", kind: "text" },
      { key: "destHost", label: "Dest host", kind: "text", help: "Filled from the dest endpoint's system when empty." },
      { key: "destIp", label: "Dest IP", kind: "text" },
      { key: "destCidr", label: "Dest CIDR", kind: "text" },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
    rowExtras: (row, { projectId }) =>
      projectId
        ? React.createElement("div", { className: "space-y-1" },
            React.createElement(RaciPanel, { projectId, workItemType: "connection", workItemId: row.id, label: row.name ?? row.stable_id, variant: "row" }),
            React.createElement(ConnectionPeoplePanel, { connection: row, projectId }),
            React.createElement(EnvOverlaysPanel, { kind: "connection", owner: row, projectId }))
        : null,
  },
  {
    path: "mappings", label: "Mappings",
    description: "How entities map between source and target endpoints, and how records are matched.",
    listUrl: (p) => `/api/v1/projects/${p}/mappings`,
    createUrl: (p) => `/api/v1/projects/${p}/mappings`,
    itemUrl: projScopedItem("mappings"),
    columns: [
      idCol,
      { key: "entity", label: "Entity" },
      fkCol("source_endpoint_id", "Source endpoint", "endpoint"),
      fkCol("target_endpoint_id", "Target endpoint", "endpoint"),
      { key: "direction", label: "Dir" },
      { key: "unique_key_strategy", label: "Match by" },
      createdCol,
    ],
    fields: [
      { key: "entity", label: "Entity", kind: "text", required: true },
      { key: "sourceEndpointId", label: "Source endpoint", kind: "fk", fkKind: "endpoint", required: true },
      { key: "targetEndpointId", label: "Target endpoint", kind: "fk", fkKind: "endpoint", required: true },
      { key: "direction", label: "Direction", kind: "select", options: opts(MAPPING_DIRECTION) },
      { key: "uniqueKeyStrategy", label: "Match strategy", kind: "select", options: opts(UNIQUE_KEY_STRATEGY) },
      { key: "sourceUniqueField", label: "Source unique field", kind: "text" },
      { key: "targetUniqueField", label: "Target unique field", kind: "text" },
      { key: "unmappedFieldPolicy", label: "Unmapped policy", kind: "select", options: opts(UNMAPPED_POLICY) },
      { key: "enumLookupsJson", label: "Enum lookups (JSON)", kind: "json", help: 'e.g. {"status":{"A":"active","I":"inactive"}}' },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
    rowExtras: (row, { projectId }) =>
      projectId ? React.createElement(FieldRulesRowPanel, { mapping: row, projectId }) : null,
  },
  {
    path: "firewall-rules", label: "Firewall",
    description: "Firewall rules needed between source and destination hosts, with their status.",
    listUrl: (p) => `/api/v1/projects/${p}/firewall-rules`,
    createUrl: (p) => `/api/v1/projects/${p}/firewall-rules`,
    itemUrl: projScopedItem("firewall-rules"),
    columns: [
      idCol,
      { key: "source_host", label: "Source" },
      { key: "dest_host", label: "Dest" },
      { key: "ports", label: "Ports" },
      { key: "protocol", label: "Proto" },
      { key: "status", label: "Status" },
      createdCol,
    ],
    fields: [
      { key: "sourceHost", label: "Source host", kind: "text" },
      { key: "sourceCidr", label: "Source CIDR", kind: "text" },
      { key: "destHost", label: "Dest host", kind: "text" },
      { key: "destCidr", label: "Dest CIDR", kind: "text" },
      { key: "ports", label: "Ports", kind: "text" },
      { key: "protocol", label: "Protocol", kind: "select", options: opts(FW_PROTOCOL) },
      { key: "device", label: "Device / firewall / SG", kind: "text" },
      { key: "changeRef", label: "Change ticket ref", kind: "text" },
      { key: "status", label: "Status", kind: "select", options: opts(FW_STATUS) },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
    rowExtras: (row, { projectId }) =>
      projectId ? React.createElement(FirewallLinksPanel, { rule: row, projectId }) : null,
  },
  {
    path: "credential-locations", label: "Credentials",
    description: "Where each secret is stored and how often it rotates (never the secret itself).",
    listUrl: (p) => `/api/v1/projects/${p}/credential-locations`,
    createUrl: (p) => `/api/v1/projects/${p}/credential-locations`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      fkCol("connection_id", "Connection", "connection"),
      fkCol("endpoint_id", "Endpoint", "endpoint"),
      { key: "secret_type", label: "Type" },
      { key: "store_location", label: "Location" },
      { key: "env_var_name", label: "Env var" },
      createdCol,
    ],
    fields: [
      { key: "connectionId", label: "Connection (optional)", kind: "fk", fkKind: "connection" },
      { key: "endpointId", label: "Endpoint (optional)", kind: "fk", fkKind: "endpoint" },
      { key: "secretType", label: "Secret type", kind: "text", required: true },
      { key: "storeLocation", label: "Store location (e.g. env:NAME)", kind: "text", required: true },
      { key: "envVarName", label: "Env var name", kind: "text" },
      { key: "rotationCadence", label: "Rotation cadence", kind: "text" },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "sor-entries", label: "SoR",
    description: "Which system is the system of record for each entity, and how conflicts are resolved.",
    listUrl: (p) => `/api/v1/projects/${p}/sor-entries`,
    createUrl: (p) => `/api/v1/projects/${p}/sor-entries`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "entity", label: "Entity" },
      fkCol("system_id", "SoR system", "system"),
      { key: "conflict_policy", label: "Conflict policy" },
      createdCol,
    ],
    fields: [
      { key: "entity", label: "Entity", kind: "text", required: true },
      { key: "systemId", label: "System (SoR)", kind: "fk", fkKind: "system", required: true },
      { key: "conflictPolicy", label: "Conflict policy", kind: "select", options: opts(CONFLICT_POLICY) },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "path-intermediaries", label: "Path",
    description: "Components on the network path between systems, such as proxies and gateways.",
    listUrl: (p) => `/api/v1/projects/${p}/path-intermediaries`,
    createUrl: (p) => `/api/v1/projects/${p}/path-intermediaries`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "component", label: "Component" },
      { key: "role", label: "Role" },
      { key: "host", label: "Host" },
      createdCol,
    ],
    fields: [
      { key: "component", label: "Component", kind: "text", required: true },
      { key: "role", label: "Role", kind: "text" },
      { key: "host", label: "Host / address", kind: "text" },
      { key: "notes", label: "Notes (timeouts, IP allow-list, TLS termination…)", kind: "textarea" },
    ],
  },
  {
    path: "functional-reqs", label: "Functional reqs",
    description: "What the integration must do, as numbered functional requirements.",
    listUrl: (p) => `/api/v1/projects/${p}/functional-reqs`,
    createUrl: (p) => `/api/v1/projects/${p}/functional-reqs`,
    columns: [
      idCol,
      { key: "statement", label: "Statement" },
      { key: "priority", label: "Priority" },
      createdCol,
    ],
    fields: [
      stableIdField("FR-01"),
      { key: "statement", label: "Statement", kind: "textarea", required: true },
      { key: "priority", label: "Priority", kind: "select", options: opts(FUNCTIONAL_REQ_PRIORITY) },
      { key: "acceptance", label: "Acceptance criteria", kind: "textarea" },
    ],
  },
  {
    path: "non-functional-reqs", label: "Non-functional",
    description: "Quality targets such as performance, availability and security.",
    listUrl: (p) => `/api/v1/projects/${p}/non-functional-reqs`,
    createUrl: (p) => `/api/v1/projects/${p}/non-functional-reqs`,
    columns: [idCol, { key: "category", label: "Category" }, { key: "target", label: "Target" }, createdCol],
    fields: [
      stableIdField("NFR-01"),
      { key: "category", label: "Category", kind: "text", required: true },
      { key: "target", label: "Target", kind: "textarea", required: true },
    ],
  },
  {
    path: "business-rules", label: "Business rules",
    description: "Business rules the integration has to enforce.",
    listUrl: (p) => `/api/v1/projects/${p}/business-rules`,
    createUrl: (p) => `/api/v1/projects/${p}/business-rules`,
    columns: [idCol, { key: "rule", label: "Rule" }, { key: "applies_to", label: "Applies to" }, { key: "conflict_policy", label: "Conflict policy" }, createdCol],
    fields: [
      stableIdField("BR-01"),
      { key: "rule", label: "Rule", kind: "textarea", required: true },
      { key: "appliesTo", label: "Applies to entity", kind: "text" },
      { key: "conflictPolicy", label: "Conflict policy", kind: "select", options: opts(CONFLICT_POLICY) },
    ],
  },
  {
    path: "error-handling", label: "Error handling", singularLabel: "Error-handling policy",
    description: "The documented error policy of the integration: how failed records are retried, what happens on partial failure, dead-lettering and alerts. One active policy per project.",
    listUrl: (p) => `/api/v1/projects/${p}/error-handling`,
    createUrl: (p) => `/api/v1/projects/${p}/error-handling`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "retry_max", label: "Max retries", className: "tabnum" },
      { key: "retry_backoff", label: "Backoff" },
      { key: "partial_failure", label: "Partial failure" },
      yesNoCol("dead_letter_enabled", "Dead-letter"),
      { key: "alert_threshold", label: "Alert threshold", className: "tabnum" },
      createdCol,
    ],
    fields: [
      { key: "retryMax", label: "Max retries", kind: "number", placeholder: "5" },
      { key: "retryBackoff", label: "Retry backoff", kind: "select", options: opts(ERROR_RETRY_BACKOFF) },
      { key: "retryBaseMs", label: "Retry base delay (ms)", kind: "number", placeholder: "1000" },
      { key: "partialFailure", label: "On partial failure", kind: "select", options: opts(ERROR_PARTIAL_FAILURE) },
      { key: "deadLetterEnabled", label: "Dead-letter queue", kind: "boolean", placeholder: "Enabled", defaultValue: true,
        help: "Documents whether the integration keeps records that keep failing in a dead-letter queue." },
      { key: "alertThreshold", label: "Alert threshold (failures)", kind: "number", placeholder: "1" },
      { key: "notificationTarget", label: "Notification target", kind: "text", placeholder: "e.g. #integration-alerts or ops@example.com" },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "risks", label: "Risks",
    description: "What could go wrong, how likely and how bad it is, and how it is mitigated. Each risk needs an Accountable person.",
    listUrl: (p) => `/api/v1/projects/${p}/risks`,
    createUrl: (p) => `/api/v1/projects/${p}/risks`,
    columns: [
      { key: "description", label: "Description" },
      { key: "likelihood", label: "Likelihood" },
      { key: "impact", label: "Impact" },
      createdCol,
    ],
    fields: [
      { key: "description", label: "Description", kind: "textarea", required: true },
      { key: "likelihood", label: "Likelihood", kind: "select", options: opts(RISK_LEVEL) },
      { key: "impact", label: "Impact", kind: "select", options: opts(RISK_LEVEL) },
      { key: "mitigation", label: "Mitigation", kind: "textarea" },
    ],
    rowExtras: raciRow("risk", "description"),
  },
  {
    path: "assumptions", label: "Assumptions",
    description: "What the design takes for granted without proof. Each assumption needs an Accountable person.",
    listUrl: (p) => `/api/v1/projects/${p}/assumptions`,
    createUrl: (p) => `/api/v1/projects/${p}/assumptions`,
    columns: [{ key: "statement", label: "Statement" }, createdCol],
    fields: [{ key: "statement", label: "Statement", kind: "textarea", required: true }],
    rowExtras: raciRow("assumption", "statement"),
  },
  {
    path: "open-questions", label: "Open questions",
    description: "Questions still to be answered, and their answers. Each question needs an Accountable person.",
    listUrl: (p) => `/api/v1/projects/${p}/open-questions`,
    createUrl: (p) => `/api/v1/projects/${p}/open-questions`,
    columns: [{ key: "question", label: "Question" }, { key: "status", label: "Status" }, createdCol],
    fields: [
      { key: "question", label: "Question", kind: "textarea", required: true },
      { key: "status", label: "Status", kind: "select", options: opts(OPEN_QUESTION_STATUS) },
      { key: "answer", label: "Answer", kind: "textarea" },
    ],
    rowExtras: raciRow("open_question", "question"),
  },
  {
    path: "glossary", label: "Glossary",
    description: "Terms and abbreviations used in this project, and what they mean.",
    listUrl: (p) => `/api/v1/projects/${p}/glossary`,
    createUrl: (p) => `/api/v1/projects/${p}/glossary`,
    columns: [{ key: "term", label: "Term" }, { key: "definition", label: "Definition" }],
    fields: [
      { key: "term", label: "Term", kind: "text", required: true },
      { key: "definition", label: "Definition", kind: "textarea", required: true },
    ],
  },
  {
    path: "environments", label: "Environments",
    description: "The project's deployment environments (e.g. DEV, TEST, PROD), in pipeline order. Endpoints and connections can override their defaults per environment.",
    listUrl: (p) => `/api/v1/projects/${p}/environments-crud`,
    createUrl: (p) => `/api/v1/projects/${p}/environments-crud`,
    itemUrl: (p, id) => `/api/v1/projects/${p}/environments-crud/${id}`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "code", label: "Code" },
      { key: "name", label: "Name" },
      { key: "ordinal", label: "Order", className: "tabnum" },
      createdCol,
    ],
    fields: [
      { key: "code", label: "Code", kind: "text", required: true, placeholder: "DEV, TEST, PROD", help: "Up to 16 characters; unique among active environments." },
      { key: "name", label: "Name", kind: "text", required: true, placeholder: "Production" },
      { key: "ordinal", label: "Order", kind: "number", placeholder: "0", help: "Lower comes first in the pipeline (DEV before PROD)." },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
];
