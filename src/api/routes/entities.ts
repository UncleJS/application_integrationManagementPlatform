// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { type CrudOptions, crudRoutes } from "../crud.ts";
import { projectRoleOf } from "../auth.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { isAllowedUserRole } from "../../repo/projectRoles.ts";
import { ForbiddenError, ValidationError } from "../../shared/errors.ts";
import { literalUnion } from "../pagination.ts";
import { ERROR_PARTIAL_FAILURE, ERROR_RETRY_BACKOFF, EXPORT_ROLES } from "../../shared/enums.ts";

// Generic CRUD for entities that don't need special stable-id issuance.
// Adding a new sub-entity to the platform is, by design, just a new entry here
// — no per-entity code, the schema descriptor is everything.

// credential_location.env_var_name documents where a system's secret lives.
// It may only name IMP_SYS_* variables, so a design never points at IMP's own
// settings (e.g. IMP_DB_PASSWORD).
export const CREDENTIAL_ENV_VAR_RE = /^IMP_SYS_[A-Z0-9_]+$/;
function validateCredential(body: Record<string, unknown>): void {
  const v = body.envVarName;
  if (v != null && !CREDENTIAL_ENV_VAR_RE.test(String(v))) {
    throw new ValidationError("envVarName must match ^IMP_SYS_[A-Z0-9_]+$", { field: "envVarName" });
  }
}

// project_user_role.role must be one of the project's allowed roles (built-ins +
// client options + project options) when it is set. Rows that already hold a
// value no longer allowed stay readable and archivable; only writing one is rejected.
async function validateProjectUserRole(
  body: Record<string, unknown>, _partial: boolean, ctx: { conn: Parameters<typeof isAllowedUserRole>[0]; parentId: number },
): Promise<void> {
  if (body.role === undefined) return;
  const role = String(body.role);
  if (!(await isAllowedUserRole(ctx.conn, ctx.parentId, role))) {
    throw new ValidationError("unknown_project_role", { field: "role", role });
  }
}

// Roles in EXPORT_ROLES grant design export (src/repo/rbac.ts canExportSql).
// Granting, changing, archiving or restoring such a row is access management,
// so it needs the project's integration manager (or a platform admin); a plain
// editor could otherwise give themselves export rights.
export const authorizeExportRoleChange: NonNullable<CrudOptions["authorize"]> = async ({ actor, parentId, before, body }) => {
  const roles = [before?.role, body?.role].filter((r) => r != null).map(String);
  if (!roles.some((r) => (EXPORT_ROLES as readonly string[]).includes(r))) return;
  if ((await projectRoleOf(actor, parentId)) !== "integration_manager") {
    throw new ForbiddenError("assigning a role that may export the design needs the integration manager role (or platform admin)");
  }
};

const projectUserRoleBody = t.Object({
  userId: t.Integer({ minimum: 1 }),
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
  retryBackoff: t.Optional(literalUnion(ERROR_RETRY_BACKOFF)),
  retryBaseMs: t.Optional(t.Integer({ minimum: 0 })),
  partialFailure: t.Optional(literalUnion(ERROR_PARTIAL_FAILURE)),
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
  // /projects/:projectId/people (the People list) is in project-people.ts.
  .use(crudRoutes({
    basePath: "/projects/:projectId/project-people", parentParam: "projectId", parentColumn: "project_id",
    table: "project_user_role", entityType: "project_user_role", bodySchema: projectUserRoleBody,
    cols: { userId: "user_id", role: "role", notes: "notes" }, tags: ["people"],
    fkChecks: { userId: "member" },   // an active member of the project
    validate: validateProjectUserRole,
    authorize: authorizeExportRoleChange,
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
