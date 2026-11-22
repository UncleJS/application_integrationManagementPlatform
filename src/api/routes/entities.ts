// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import { crudRoutes } from "../crud.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { isAllowedPersonRole } from "../../repo/personRoles.ts";
import { ValidationError } from "../../shared/errors.ts";

// Generic CRUD for entities that don't need special stable-id issuance.
// Adding a new sub-entity to the platform is, by design, just a new entry here
// — no per-entity code, the schema descriptor is everything.

// credential_location.env_var_name may only name IMP_SYS_* variables; the
// engine refuses to read anything else (so no route can exfiltrate e.g.
// IMP_DB_PASSWORD through an outbound request).
export const CREDENTIAL_ENV_VAR_RE = /^IMP_SYS_[A-Z0-9_]+$/;
function validateCredential(body: Record<string, unknown>): void {
  const v = body.envVarName;
  if (v != null && !CREDENTIAL_ENV_VAR_RE.test(String(v))) {
    throw new ValidationError("envVarName must match ^IMP_SYS_[A-Z0-9_]+$", { field: "envVarName" });
  }
}

// project_person.role must be one of the project's allowed roles (built-ins +
// client options + project options) when it is set. Rows that already hold a
// legacy value stay readable and archivable; only writing one is rejected.
async function validateProjectPersonRole(
  body: Record<string, unknown>, _partial: boolean, ctx: { conn: Parameters<typeof isAllowedPersonRole>[0]; parentId: number },
): Promise<void> {
  if (body.role === undefined) return;
  const role = String(body.role);
  if (!(await isAllowedPersonRole(ctx.conn, ctx.parentId, role))) {
    throw new ValidationError("unknown_person_role", { field: "role", role });
  }
}

const peopleBody = t.Object({
  fullName: t.String({ minLength: 1, maxLength: 255 }),
  email: t.Optional(t.String({ maxLength: 255 })),
  phone: t.Optional(t.String({ maxLength: 64 })),
  channel: t.Optional(t.String({ maxLength: 255 })),
  org: t.Optional(t.String({ maxLength: 255 })),
  department: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const projectPersonBody = t.Object({
  personId: t.Integer({ minimum: 1 }),
  role: t.String({ minLength: 1, maxLength: 64 }),
  notes: t.Optional(t.String()),
});

const credentialBody = t.Object({
  connectionId: t.Optional(t.Integer({ minimum: 1 })),
  endpointId: t.Optional(t.Integer({ minimum: 1 })),
  secretType: t.String({ minLength: 1, maxLength: 64 }),
  storeLocation: t.String({ minLength: 1, maxLength: 255 }),
  envVarName: t.Optional(t.String({ maxLength: 255 })),
  rotationCadence: t.Optional(t.String({ maxLength: 128 })),
  notes: t.Optional(t.String()),
});

const sorBody = t.Object({
  entity: t.String({ minLength: 1, maxLength: 128 }),
  systemId: t.Integer({ minimum: 1 }),
  conflictPolicy: t.Optional(t.Union([
    t.Literal("source_wins"), t.Literal("target_wins"), t.Literal("last_write_wins"),
    t.Literal("field_merge"), t.Literal("manual_queue"),
  ])),
  notes: t.Optional(t.String()),
});

const pathBody = t.Object({
  component: t.String({ minLength: 1, maxLength: 64 }),
  role: t.Optional(t.String({ maxLength: 255 })),
  host: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const errorHandlingBody = t.Object({
  retryMax: t.Optional(t.Integer({ minimum: 0 })),
  retryBackoff: t.Optional(t.Union([t.Literal("fixed"), t.Literal("linear"), t.Literal("exponential")])),
  retryBaseMs: t.Optional(t.Integer({ minimum: 0 })),
  partialFailure: t.Optional(t.Union([t.Literal("continue"), t.Literal("halt"), t.Literal("rollback")])),
  deadLetterEnabled: t.Optional(t.Boolean()),
  alertThreshold: t.Optional(t.Integer({ minimum: 0 })),
  notificationTarget: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const frBody = t.Object({
  statement: t.String({ minLength: 1 }),
  priority: t.Optional(t.Union([t.Literal("must"), t.Literal("should"), t.Literal("could"), t.Literal("wont")])),
  acceptance: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
const nfrBody = t.Object({
  category: t.String({ minLength: 1, maxLength: 64 }),
  target: t.String({ minLength: 1 }),
  notes: t.Optional(t.String()),
});
const brBody = t.Object({
  rule: t.String({ minLength: 1 }),
  appliesTo: t.Optional(t.String({ maxLength: 255 })),
  conflictPolicy: t.Optional(t.Union([
    t.Literal("source_wins"), t.Literal("target_wins"), t.Literal("last_write_wins"),
    t.Literal("field_merge"), t.Literal("manual_queue"),
  ])),
  notes: t.Optional(t.String()),
});

const oqBody = t.Object({ question: t.String({ minLength: 1 }), status: t.Optional(t.Union([t.Literal("open"), t.Literal("answered"), t.Literal("closed")])), answer: t.Optional(t.String()) });
const asBody = t.Object({ statement: t.String({ minLength: 1 }) });
const riskBody = t.Object({ description: t.String({ minLength: 1 }), likelihood: t.Optional(t.Union([t.Literal("low"), t.Literal("medium"), t.Literal("high")])), impact: t.Optional(t.Union([t.Literal("low"), t.Literal("medium"), t.Literal("high")])), mitigation: t.Optional(t.String()) });
const glossaryBody = t.Object({ term: t.String({ minLength: 1, maxLength: 255 }), definition: t.String({ minLength: 1 }) });

const envBody = t.Object({
  code: t.String({ minLength: 1, maxLength: 16 }),
  name: t.String({ minLength: 1, maxLength: 64 }),
  ordinal: t.Optional(t.Integer({ minimum: 0 })),
  notes: t.Optional(t.String()),
});

export const entityRoutes = new Elysia({ name: "entities" })
  .use(crudRoutes({
    basePath: "/projects/:projectId/people", parentParam: "projectId", parentColumn: "project_id",
    table: "person", entityType: "person", bodySchema: peopleBody,
    cols: { fullName: "full_name", email: "email", phone: "phone", channel: "channel", org: "org", department: "department", notes: "notes" },
    tags: ["people"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/project-people", parentParam: "projectId", parentColumn: "project_id",
    table: "project_person", entityType: "project_person", bodySchema: projectPersonBody,
    cols: { personId: "person_id", role: "role", notes: "notes" }, tags: ["people"],
    fkChecks: { personId: "person" },
    validate: validateProjectPersonRole,
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/credential-locations", parentParam: "projectId", parentColumn: "project_id",
    table: "credential_location", entityType: "credential_location", bodySchema: credentialBody,
    cols: { connectionId: "connection_id", endpointId: "endpoint_id", secretType: "secret_type", storeLocation: "store_location", envVarName: "env_var_name", rotationCadence: "rotation_cadence", notes: "notes" },
    fkChecks: { connectionId: "connection", endpointId: "endpoint" },
    validate: validateCredential,
    tags: ["credentials"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/sor-entries", parentParam: "projectId", parentColumn: "project_id",
    table: "system_of_record", entityType: "system_of_record", bodySchema: sorBody,
    cols: { entity: "entity", systemId: "system_id", conflictPolicy: "conflict_policy", notes: "notes" },
    fkChecks: { systemId: "system" },
    tags: ["sor"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/path-intermediaries", parentParam: "projectId", parentColumn: "project_id",
    table: "path_intermediary", entityType: "path_intermediary", bodySchema: pathBody,
    cols: { component: "component", role: "role", host: "host", notes: "notes" },
    tags: ["path"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/error-handling", parentParam: "projectId", parentColumn: "project_id",
    table: "error_handling_policy", entityType: "error_handling_policy", bodySchema: errorHandlingBody,
    cols: {
      retryMax: "retry_max", retryBackoff: "retry_backoff", retryBaseMs: "retry_base_ms",
      partialFailure: "partial_failure", deadLetterEnabled: "dead_letter_enabled",
      alertThreshold: "alert_threshold", notificationTarget: "notification_target", notes: "notes",
    },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/functional-reqs", parentParam: "projectId", parentColumn: "project_id",
    table: "functional_req", entityType: "functional_req", bodySchema: frBody,
    beforeCreate: async ({ conn, parentId }) => ({ stable_id: await issueProjectScopedStableId(conn, parentId, "functional_req") }),
    cols: { statement: "statement", priority: "priority", acceptance: "acceptance", notes: "notes" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/non-functional-reqs", parentParam: "projectId", parentColumn: "project_id",
    table: "non_functional_req", entityType: "non_functional_req", bodySchema: nfrBody,
    beforeCreate: async ({ conn, parentId }) => ({ stable_id: await issueProjectScopedStableId(conn, parentId, "non_functional_req") }),
    cols: { category: "category", target: "target", notes: "notes" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/business-rules", parentParam: "projectId", parentColumn: "project_id",
    table: "business_rule", entityType: "business_rule", bodySchema: brBody,
    beforeCreate: async ({ conn, parentId }) => ({ stable_id: await issueProjectScopedStableId(conn, parentId, "business_rule") }),
    cols: { rule: "rule", appliesTo: "applies_to", conflictPolicy: "conflict_policy", notes: "notes" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/open-questions", parentParam: "projectId", parentColumn: "project_id",
    table: "open_question", entityType: "open_question", bodySchema: oqBody,
    cols: { question: "question", status: "status", answer: "answer" }, tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/assumptions", parentParam: "projectId", parentColumn: "project_id",
    table: "assumption", entityType: "assumption", bodySchema: asBody,
    cols: { statement: "statement" }, tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/risks", parentParam: "projectId", parentColumn: "project_id",
    table: "risk", entityType: "risk", bodySchema: riskBody,
    cols: { description: "description", likelihood: "likelihood", impact: "impact", mitigation: "mitigation" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/glossary", parentParam: "projectId", parentColumn: "project_id",
    table: "glossary_term", entityType: "glossary_term", bodySchema: glossaryBody,
    cols: { term: "term", definition: "definition" }, tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/environments-crud", parentParam: "projectId", parentColumn: "project_id",
    table: "environment", entityType: "environment", bodySchema: envBody,
    cols: { code: "code", name: "name", ordinal: "ordinal", notes: "notes" }, tags: ["environments"],
  }));
