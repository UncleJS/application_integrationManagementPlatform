import React from "react";
import type { ColumnDef } from "./components/EntityTable.tsx";
import type { FieldDef } from "./components/EntityForm.tsx";
import { useParams } from "react-router-dom";
import { useFkLabel, type FkKind } from "./fk.ts";
import { EndpointsRowPanel } from "./components/EndpointsRowPanel.tsx";
import { SystemSorList } from "./components/SystemSorList.tsx";

// One schema descriptor per entity. The EntityScreen component reads from this
// list — adding a new project-scoped entity means appending one item here.

export interface EntityScreenSchema {
  path: string;                                   // route path under /projects/:projectId
  label: string;                                  // nav label
  listUrl: (projectId: string) => string;         // GET list
  createUrl: (projectId: string) => string;       // POST create
  itemUrl?: (projectId: string, id: number) => string;
  //   PATCH / archive / restore base. Defaults to `${createUrl(p)}/${id}`.
  //   Override for entities whose item routes live at /api/v1/<entity>/:id
  //   instead of under /projects/:projectId/<entity>/:id.
  columns: ColumnDef[];
  fields: FieldDef[];
  rowExtras?: (row: any, ctx: { projectId?: string }) => React.ReactNode;
}

const projScopedItem = (path: string) =>
  (p: string, id: number) => `/api/v1/${path}/${id}`;

const idCol = { key: "stable_id", label: "ID", className: "tabnum" };
const createdCol = { key: "created_at_UTC", label: "Created" };

function FkCell({ kind, id }: { kind: FkKind; id: number | null | undefined }) {
  const { projectId } = useParams();
  const label = useFkLabel(kind, projectId, id);
  if (label == null) return React.createElement(React.Fragment, null, "");
  return React.createElement(React.Fragment, null, label);
}

const fkCol = (key: string, label: string, kind: FkKind): ColumnDef => ({
  key, label,
  render: (r: any) => React.createElement(FkCell, { kind, id: r[key] }),
});

export const entityScreens: EntityScreenSchema[] = [
  {
    path: "people", label: "People",
    listUrl: (p) => `/api/v1/projects/${p}/people`,
    createUrl: (p) => `/api/v1/projects/${p}/people`,
    columns: [
      { key: "id", label: "#", className: "tabnum" },
      { key: "full_name", label: "Name" },
      { key: "email", label: "Email" },
      { key: "org", label: "Org" },
      { key: "notes", label: "Notes" },
      createdCol,
    ],
    fields: [
      { key: "fullName", label: "Full name", kind: "text", required: true },
      { key: "email", label: "Email", kind: "text" },
      { key: "phone", label: "Phone", kind: "text" },
      { key: "channel", label: "Channel (slack/teams/…)", kind: "text" },
      { key: "org", label: "Organisation", kind: "text" },
      { key: "department", label: "Department", kind: "text" },
      { key: "notes", label: "Notes / area of ownership", kind: "textarea" },
    ],
  },
  {
    path: "systems", label: "Systems",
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
      createdCol,
    ],
    fields: [
      { key: "name", label: "Name", kind: "text", required: true },
      { key: "role", label: "Role", kind: "select", options: [
        { value: "source", label: "Source" }, { value: "target", label: "Target" }, { value: "both", label: "Both" },
      ] },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "product", label: "Product", kind: "text" },
      { key: "version", label: "Version", kind: "text" },
      { key: "hosting", label: "Hosting", kind: "select", options: [
        { value: "saas", label: "SaaS" }, { value: "on_prem", label: "On-prem" }, { value: "private_cloud", label: "Private cloud" }, { value: "hybrid", label: "Hybrid" },
      ] },
      { key: "authMethod", label: "Auth method", kind: "select", options: [
        { value: "api_key", label: "API key" }, { value: "oauth2", label: "OAuth2" }, { value: "basic", label: "Basic" },
        { value: "mtls", label: "mTLS" }, { value: "saml", label: "SAML" }, { value: "token", label: "Token" }, { value: "none", label: "None" },
      ] },
      { key: "baseUrl", label: "Base URL", kind: "text" },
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
        ? React.createElement(EndpointsRowPanel, { system: row, projectId })
        : null,
  },
  {
    path: "connections", label: "Connections",
    listUrl: (p) => `/api/v1/projects/${p}/connections`,
    createUrl: (p) => `/api/v1/projects/${p}/connections`,
    itemUrl: projScopedItem("connections"),
    columns: [
      idCol,
      { key: "name", label: "Name" },
      fkCol("source_endpoint_id", "Source endpoint", "endpoint"),
      fkCol("dest_endpoint_id", "Dest endpoint", "endpoint"),
      { key: "ports", label: "Ports" },
      { key: "protocol", label: "Proto" },
      { key: "direction", label: "Direction" },
      createdCol,
    ],
    fields: [
      { key: "name", label: "Name", kind: "text", required: true },
      { key: "sourceEndpointId", label: "Source endpoint", kind: "fk", fkKind: "endpoint", required: true },
      { key: "destEndpointId", label: "Dest endpoint", kind: "fk", fkKind: "endpoint", required: true },
      { key: "ports", label: "Ports", kind: "text" },
      { key: "protocol", label: "Protocol", kind: "select", options: ["tcp","udp","http","https","grpc","amqp","sftp","custom"].map((v) => ({ value: v, label: v })) },
      { key: "direction", label: "Direction", kind: "select", required: true, options: [{ value: "outbound", label: "Outbound" }, { value: "inbound", label: "Inbound" }] },
      { key: "sourceHost", label: "Source host", kind: "text" },
      { key: "destHost", label: "Dest host", kind: "text" },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "mappings", label: "Mappings",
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
      { key: "direction", label: "Direction", kind: "select", options: [{ value: "one_way", label: "One-way" }, { value: "two_way", label: "Two-way" }] },
      { key: "uniqueKeyStrategy", label: "Match strategy", kind: "select", options: ["source_field","target_field","xref_table","composite"].map((v) => ({ value: v, label: v })) },
      { key: "sourceUniqueField", label: "Source unique field", kind: "text" },
      { key: "targetUniqueField", label: "Target unique field", kind: "text" },
      { key: "unmappedFieldPolicy", label: "Unmapped policy", kind: "select", options: ["ignore","store","error"].map((v) => ({ value: v, label: v })) },
      { key: "enumLookupsJson", label: "Enum lookups (JSON)", kind: "json", help: 'e.g. {"status":{"A":"active","I":"inactive"}}' },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "firewall-rules", label: "Firewall",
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
      { key: "protocol", label: "Protocol", kind: "select", options: ["tcp","udp","any"].map((v) => ({ value: v, label: v })) },
      { key: "device", label: "Device / firewall / SG", kind: "text" },
      { key: "changeRef", label: "Change ticket ref", kind: "text" },
      { key: "status", label: "Status", kind: "select", options: ["requested","open","verified"].map((v) => ({ value: v, label: v })) },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "credential-locations", label: "Credentials",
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
      { key: "conflictPolicy", label: "Conflict policy", kind: "select", options: [
        "source_wins","target_wins","last_write_wins","field_merge","manual_queue",
      ].map((v) => ({ value: v, label: v })) },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  {
    path: "path-intermediaries", label: "Path",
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
    listUrl: (p) => `/api/v1/projects/${p}/functional-reqs`,
    createUrl: (p) => `/api/v1/projects/${p}/functional-reqs`,
    columns: [
      idCol,
      { key: "statement", label: "Statement" },
      { key: "priority", label: "Priority" },
      createdCol,
    ],
    fields: [
      { key: "stableId", label: "Stable ID (e.g. FR-01)", kind: "text" },
      { key: "statement", label: "Statement", kind: "textarea", required: true },
      { key: "priority", label: "Priority", kind: "select", options: ["must","should","could","wont"].map((v) => ({ value: v, label: v })) },
      { key: "acceptance", label: "Acceptance criteria", kind: "textarea" },
    ],
  },
  {
    path: "non-functional-reqs", label: "Non-functional",
    listUrl: (p) => `/api/v1/projects/${p}/non-functional-reqs`,
    createUrl: (p) => `/api/v1/projects/${p}/non-functional-reqs`,
    columns: [idCol, { key: "category", label: "Category" }, { key: "target", label: "Target" }, createdCol],
    fields: [
      { key: "stableId", label: "Stable ID (e.g. NFR-01)", kind: "text" },
      { key: "category", label: "Category", kind: "text", required: true },
      { key: "target", label: "Target", kind: "textarea", required: true },
    ],
  },
  {
    path: "business-rules", label: "Business rules",
    listUrl: (p) => `/api/v1/projects/${p}/business-rules`,
    createUrl: (p) => `/api/v1/projects/${p}/business-rules`,
    columns: [idCol, { key: "rule", label: "Rule" }, { key: "applies_to", label: "Applies to" }, { key: "conflict_policy", label: "Conflict policy" }, createdCol],
    fields: [
      { key: "stableId", label: "Stable ID (e.g. BR-01)", kind: "text" },
      { key: "rule", label: "Rule", kind: "textarea", required: true },
      { key: "appliesTo", label: "Applies to entity", kind: "text" },
      { key: "conflictPolicy", label: "Conflict policy", kind: "select", options: [
        "source_wins","target_wins","last_write_wins","field_merge","manual_queue",
      ].map((v) => ({ value: v, label: v })) },
    ],
  },
];
