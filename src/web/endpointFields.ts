// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import type { FieldDef } from "./components/EntityForm.tsx";
import { ENDPOINT_MECHANISM, ENDPOINT_PAGINATION_MODEL } from "../shared/enums.ts";

// Mirrors the endpointBody schema in src/api/routes/endpoints.ts. The select
// options come from src/shared/enums.ts so the backend and frontend can never
// drift on this list.

const opts = (values: readonly string[]) => values.map((v) => ({ value: v, label: v }));

export const endpointFields: FieldDef[] = [
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "purpose", label: "Purpose", kind: "textarea" },
  { key: "mechanism", label: "Mechanism", kind: "select", required: true, options: opts(ENDPOINT_MECHANISM) },
  { key: "operation", label: "Operation (GET, POST, …)", kind: "text" },
  { key: "pathOrResource", label: "Path / resource", kind: "text" },
  { key: "authMethodOverride", label: "Auth method override", kind: "text" },
  { key: "rateLimitNotes", label: "Rate-limit notes", kind: "textarea" },
  { key: "paginationModel", label: "Pagination model", kind: "select", options: opts(ENDPOINT_PAGINATION_MODEL) },
  { key: "deltaSupported", label: "Delta supported", kind: "boolean" },
  { key: "deltaField", label: "Delta field", kind: "text" },
  { key: "idempotencyKeyJsonpath", label: "Idempotency key (JSONPath)", kind: "text" },
  {
    key: "versionJsonpath", label: "Version (JSONPath)", kind: "text", placeholder: "$.updatedAt",
    help: "Webhook endpoints: where the record version lives, so a redelivered record with a changed version is treated as new.",
  },
  { key: "notes", label: "Notes", kind: "textarea" },
];
