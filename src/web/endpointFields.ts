import type { FieldDef } from "./components/EntityForm.tsx";

// Mirrors the endpointBody schema in src/api/routes/endpoints.ts. Shared by
// the create and edit forms inside EndpointsRowPanel.

export const endpointFields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "purpose", label: "Purpose", kind: "textarea" },
  { key: "mechanism", label: "Mechanism", kind: "select", required: true, options: [
    { value: "rest", label: "REST" },
    { value: "soap", label: "SOAP" },
    { value: "graphql", label: "GraphQL" },
    { value: "webhook", label: "Webhook" },
    { value: "file_sftp", label: "File / SFTP" },
    { value: "message_queue", label: "Message queue" },
    { value: "db", label: "Database" },
  ] },
  { key: "operation", label: "Operation (GET, POST, …)", kind: "text" },
  { key: "pathOrResource", label: "Path / resource", kind: "text" },
  { key: "authMethodOverride", label: "Auth method override", kind: "text" },
  { key: "rateLimitNotes", label: "Rate-limit notes", kind: "textarea" },
  { key: "paginationModel", label: "Pagination model", kind: "select", options: [
    { value: "none", label: "None" },
    { value: "offset", label: "Offset" },
    { value: "cursor", label: "Cursor" },
    { value: "token", label: "Token" },
    { value: "link_header", label: "Link header" },
  ] },
  { key: "deltaSupported", label: "Delta supported", kind: "boolean" },
  { key: "deltaField", label: "Delta field", kind: "text" },
  { key: "idempotencyKeyJsonpath", label: "Idempotency key (JSONPath)", kind: "text" },
  { key: "notes", label: "Notes", kind: "textarea" },
];
