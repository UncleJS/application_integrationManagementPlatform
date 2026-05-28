import { Elysia, t } from "elysia";
import { crudRoutes } from "../crud.ts";

// Generic CRUD for entities that don't need special stable-id issuance.
// Adding a new sub-entity to the platform is, by design, just a new entry here
// — no per-entity code, the schema descriptor is everything.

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
  personId: t.Number(),
  role: t.String({ minLength: 1, maxLength: 64 }),
  notes: t.Optional(t.String()),
});

const credentialBody = t.Object({
  connectionId: t.Optional(t.Number()),
  endpointId: t.Optional(t.Number()),
  secretType: t.String({ minLength: 1, maxLength: 64 }),
  storeLocation: t.String({ minLength: 1, maxLength: 255 }),
  envVarName: t.Optional(t.String({ maxLength: 255 })),
  rotationCadence: t.Optional(t.String({ maxLength: 128 })),
  notes: t.Optional(t.String()),
});

const sorBody = t.Object({
  entity: t.String({ minLength: 1, maxLength: 128 }),
  systemId: t.Number(),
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
  retryMax: t.Optional(t.Number()),
  retryBackoff: t.Optional(t.Union([t.Literal("fixed"), t.Literal("linear"), t.Literal("exponential")])),
  retryBaseMs: t.Optional(t.Number()),
  partialFailure: t.Optional(t.Union([t.Literal("continue"), t.Literal("halt"), t.Literal("rollback")])),
  deadLetterEnabled: t.Optional(t.Boolean()),
  alertThreshold: t.Optional(t.Number()),
  notificationTarget: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const frBody = t.Object({
  stableId: t.Optional(t.String({ maxLength: 32 })),
  statement: t.String({ minLength: 1 }),
  priority: t.Optional(t.Union([t.Literal("must"), t.Literal("should"), t.Literal("could"), t.Literal("wont")])),
  acceptance: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
const nfrBody = t.Object({
  stableId: t.Optional(t.String({ maxLength: 32 })),
  category: t.String({ minLength: 1, maxLength: 64 }),
  target: t.String({ minLength: 1 }),
  notes: t.Optional(t.String()),
});
const brBody = t.Object({
  stableId: t.Optional(t.String({ maxLength: 32 })),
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
  ordinal: t.Optional(t.Number()),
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
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/credential-locations", parentParam: "projectId", parentColumn: "project_id",
    table: "credential_location", entityType: "credential_location", bodySchema: credentialBody,
    cols: { connectionId: "connection_id", endpointId: "endpoint_id", secretType: "secret_type", storeLocation: "store_location", envVarName: "env_var_name", rotationCadence: "rotation_cadence", notes: "notes" },
    tags: ["credentials"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/sor-entries", parentParam: "projectId", parentColumn: "project_id",
    table: "system_of_record", entityType: "system_of_record", bodySchema: sorBody,
    cols: { entity: "entity", systemId: "system_id", conflictPolicy: "conflict_policy", notes: "notes" },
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
    cols: { stableId: "stable_id", statement: "statement", priority: "priority", acceptance: "acceptance", notes: "notes" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/non-functional-reqs", parentParam: "projectId", parentColumn: "project_id",
    table: "non_functional_req", entityType: "non_functional_req", bodySchema: nfrBody,
    cols: { stableId: "stable_id", category: "category", target: "target", notes: "notes" },
    tags: ["requirements"],
  }))
  .use(crudRoutes({
    basePath: "/projects/:projectId/business-rules", parentParam: "projectId", parentColumn: "project_id",
    table: "business_rule", entityType: "business_rule", bodySchema: brBody,
    cols: { stableId: "stable_id", rule: "rule", appliesTo: "applies_to", conflictPolicy: "conflict_policy", notes: "notes" },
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
