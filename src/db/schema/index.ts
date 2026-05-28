import {
  bigint,
  boolean,
  char,
  datetime,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

// Drizzle column typings for the IMP schema. Generated columns (active-unique
// helpers, RACI accountable index, dotted endpoint IDs) live in the SQL
// migration (src/db/migrations/0001_initial.sql) and are not represented here
// because the app never writes them directly.

const idCol = () => bigint("id", { mode: "number", unsigned: true }).primaryKey().autoincrement();
const fk = (name: string) => bigint(name, { mode: "number", unsigned: true });
const createdAtUTC = () => datetime("created_at_UTC", { fsp: 6, mode: "date" }).notNull();
const updatedAtUTC = () => datetime("updated_at_UTC", { fsp: 6, mode: "date" }).notNull();
const archivedAtUTC = () => datetime("archived_at_UTC", { fsp: 6, mode: "date" });

// ── auth ──────────────────────────────────────────────────────────────────
export const appUser = mysqlTable("app_user", {
  id: idCol(),
  email: varchar("email", { length: 255 }).notNull(),
  displayName: varchar("display_name", { length: 255 }).notNull(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  role: mysqlEnum("role", ["admin", "editor", "viewer"]).notNull().default("viewer"),
  lastLoginAtUTC: datetime("last_login_at_UTC", { fsp: 6, mode: "date" }),
  redactedAtUTC: datetime("redacted_at_UTC", { fsp: 6, mode: "date" }),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const appSession = mysqlTable("app_session", {
  id: char("id", { length: 64 }).primaryKey(),
  userId: fk("user_id").notNull(),
  createdAtUTC: createdAtUTC(),
  expiresAtUTC: datetime("expires_at_UTC", { fsp: 6, mode: "date" }).notNull(),
  revokedAtUTC: datetime("revoked_at_UTC", { fsp: 6, mode: "date" }),
});

// ── id_sequence ───────────────────────────────────────────────────────────
export const idSequence = mysqlTable(
  "id_sequence",
  {
    projectId: fk("project_id").notNull(),
    entityType: varchar("entity_type", { length: 64 }).notNull(),
    nextValue: int("next_value", { unsigned: true }).notNull().default(1),
    updatedAtUTC: updatedAtUTC(),
  },
  (t) => ({ pk: uniqueIndex("id_sequence_pk").on(t.projectId, t.entityType) }),
);

// ── project & environment ─────────────────────────────────────────────────
export const project = mysqlTable("project", {
  id: idCol(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  status: mysqlEnum("status", ["draft", "in_review", "approved"]).notNull().default("draft"),
  problemStatement: text("problem_statement"),
  desiredOutcome: text("desired_outcome"),
  scope: text("scope"),
  outOfScope: text("out_of_scope"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const environment = mysqlTable(
  "environment",
  {
    id: idCol(),
    projectId: fk("project_id").notNull(),
    code: varchar("code", { length: 16 }).notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    ordinal: smallint("ordinal", { unsigned: true }).notNull().default(0),
    notes: text("notes"),
    createdAtUTC: createdAtUTC(),
    updatedAtUTC: updatedAtUTC(),
    archivedAtUTC: archivedAtUTC(),
  },
  (t) => ({ idxProject: index("idx_environment_project").on(t.projectId) }),
);

// ── people / raci ─────────────────────────────────────────────────────────
export const person = mysqlTable("person", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  fullName: varchar("full_name", { length: 255 }).notNull(),
  email: varchar("email", { length: 255 }),
  phone: varchar("phone", { length: 64 }),
  channel: varchar("channel", { length: 255 }),
  org: varchar("org", { length: 255 }),
  department: varchar("department", { length: 255 }),
  notes: text("notes"),
  redactedAtUTC: datetime("redacted_at_UTC", { fsp: 6, mode: "date" }),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const projectPerson = mysqlTable("project_person", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  personId: fk("person_id").notNull(),
  role: varchar("role", { length: 64 }).notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const raciAssignment = mysqlTable("raci_assignment", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  workItemType: varchar("work_item_type", { length: 64 }).notNull(),
  workItemId: fk("work_item_id").notNull(),
  role: mysqlEnum("role", ["R", "A", "C", "I"]).notNull(),
  personId: fk("person_id").notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── system / endpoint ─────────────────────────────────────────────────────
export const system = mysqlTable("system", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  role: mysqlEnum("role", ["source", "target", "both"]).notNull().default("both"),
  vendor: varchar("vendor", { length: 255 }),
  product: varchar("product", { length: 255 }),
  version: varchar("version", { length: 64 }),
  hosting: mysqlEnum("hosting", ["saas", "on_prem", "private_cloud", "hybrid"]),
  authMethod: mysqlEnum("auth_method", ["api_key", "oauth2", "basic", "mtls", "saml", "token", "none"]),
  baseUrl: varchar("base_url", { length: 512 }),
  apiDocUrl: varchar("api_doc_url", { length: 512 }),
  rateLimitNotes: text("rate_limit_notes"),
  sandboxAvailable: boolean("sandbox_available").notNull().default(false),
  sorFor: text("sor_for"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const systemPerson = mysqlTable("system_person", {
  id: idCol(),
  systemId: fk("system_id").notNull(),
  personId: fk("person_id").notNull(),
  responsibility: varchar("responsibility", { length: 64 }).notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const endpoint = mysqlTable("endpoint", {
  id: idCol(),
  systemId: fk("system_id").notNull(),
  projectId: fk("project_id").notNull(),
  localSeq: int("local_seq", { unsigned: true }).notNull(),
  systemStableId: varchar("system_stable_id", { length: 32 }).notNull(),
  stableIdDotted: varchar("stable_id_dotted", { length: 48 }),
  name: varchar("name", { length: 255 }).notNull(),
  purpose: text("purpose"),
  mechanism: mysqlEnum("mechanism", [
    "rest", "soap", "graphql", "webhook", "file_sftp", "message_queue", "db",
  ]).notNull(),
  operation: varchar("operation", { length: 32 }),
  pathOrResource: varchar("path_or_resource", { length: 512 }),
  authMethodOverride: varchar("auth_method_override", { length: 64 }),
  rateLimitNotes: text("rate_limit_notes"),
  paginationModel: mysqlEnum("pagination_model", ["none", "offset", "cursor", "token", "link_header"]),
  deltaSupported: boolean("delta_supported").notNull().default(false),
  deltaField: varchar("delta_field", { length: 128 }),
  idempotencyKeyJsonpath: varchar("idempotency_key_jsonpath", { length: 512 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const endpointEnvOverlay = mysqlTable("endpoint_env_overlay", {
  id: idCol(),
  endpointId: fk("endpoint_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  baseUrl: varchar("base_url", { length: 512 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── connection ───────────────────────────────────────────────────────────
export const connection = mysqlTable("connection", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  sourceEndpointId: fk("source_endpoint_id").notNull(),
  destEndpointId: fk("dest_endpoint_id").notNull(),
  sourceHost: varchar("source_host", { length: 255 }),
  sourceCidr: varchar("source_cidr", { length: 64 }),
  destHost: varchar("dest_host", { length: 255 }),
  destCidr: varchar("dest_cidr", { length: 64 }),
  ports: varchar("ports", { length: 255 }),
  protocol: mysqlEnum("protocol", ["tcp", "udp", "http", "https", "grpc", "amqp", "sftp", "custom"]).notNull().default("https"),
  direction: mysqlEnum("direction", ["outbound", "inbound"]).notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const connectionEnvOverlay = mysqlTable("connection_env_overlay", {
  id: idCol(),
  connectionId: fk("connection_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  sourceHost: varchar("source_host", { length: 255 }),
  sourceCidr: varchar("source_cidr", { length: 64 }),
  destHost: varchar("dest_host", { length: 255 }),
  destCidr: varchar("dest_cidr", { length: 64 }),
  ports: varchar("ports", { length: 255 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const connectionPerson = mysqlTable("connection_person", {
  id: idCol(),
  connectionId: fk("connection_id").notNull(),
  personId: fk("person_id").notNull(),
  responsibility: varchar("responsibility", { length: 64 }).notNull(),
  side: mysqlEnum("side", ["source", "destination", "network", "both"]).notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const connectivity = mysqlTable("connectivity", {
  id: idCol(),
  endpointId: fk("endpoint_id").notNull(),
  environmentId: fk("environment_id"),
  fqdn: varchar("fqdn", { length: 255 }),
  resolvedIps: varchar("resolved_ips", { length: 512 }),
  ports: varchar("ports", { length: 255 }),
  protocol: varchar("protocol", { length: 32 }),
  direction: mysqlEnum("direction", ["outbound", "inbound"]),
  tlsDetails: text("tls_details"),
  egressSourceIp: varchar("egress_source_ip", { length: 64 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── path / credentials ───────────────────────────────────────────────────
export const pathIntermediary = mysqlTable("path_intermediary", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  component: varchar("component", { length: 64 }).notNull(),
  role: varchar("role", { length: 255 }),
  host: varchar("host", { length: 255 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const pathIntermediaryTarget = mysqlTable("path_intermediary_target", {
  id: idCol(),
  pathIntermediaryId: fk("path_intermediary_id").notNull(),
  targetType: mysqlEnum("target_type", ["connection", "endpoint", "flow"]).notNull(),
  targetId: fk("target_id").notNull(),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const credentialLocation = mysqlTable("credential_location", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  connectionId: fk("connection_id"),
  endpointId: fk("endpoint_id"),
  secretType: varchar("secret_type", { length: 64 }).notNull(),
  storeLocation: varchar("store_location", { length: 255 }).notNull(),
  envVarName: varchar("env_var_name", { length: 255 }),
  rotationCadence: varchar("rotation_cadence", { length: 128 }),
  expiresAtUTC: datetime("expires_at_UTC", { fsp: 6, mode: "date" }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const credentialLocationEnvOverlay = mysqlTable("credential_location_env_overlay", {
  id: idCol(),
  credentialLocationId: fk("credential_location_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  storeLocation: varchar("store_location", { length: 255 }),
  envVarName: varchar("env_var_name", { length: 255 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── mapping / SoR ────────────────────────────────────────────────────────
export const dataMapping = mysqlTable("data_mapping", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  entity: varchar("entity", { length: 128 }).notNull(),
  sourceEndpointId: fk("source_endpoint_id").notNull(),
  targetEndpointId: fk("target_endpoint_id").notNull(),
  direction: mysqlEnum("direction", ["one_way", "two_way"]).notNull().default("one_way"),
  uniqueKeyStrategy: mysqlEnum("unique_key_strategy", ["source_field", "target_field", "xref_table", "composite"]).notNull().default("source_field"),
  sourceUniqueField: varchar("source_unique_field", { length: 255 }),
  targetUniqueField: varchar("target_unique_field", { length: 255 }),
  unmappedFieldPolicy: mysqlEnum("unmapped_field_policy", ["ignore", "store", "error"]).notNull().default("ignore"),
  enumLookupsJson: json("enum_lookups_json"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const fieldRule = mysqlTable("field_rule", {
  id: idCol(),
  mappingId: fk("mapping_id").notNull(),
  ordinal: int("ordinal", { unsigned: true }).notNull().default(0),
  sourceField: varchar("source_field", { length: 255 }).notNull(),
  sourceType: varchar("source_type", { length: 64 }),
  targetField: varchar("target_field", { length: 255 }).notNull(),
  targetType: varchar("target_type", { length: 64 }),
  transform: varchar("transform", { length: 64 }).notNull().default("copy"),
  transformArgs: json("transform_args"),
  required: boolean("required").notNull().default(false),
  defaultIfEmpty: text("default_if_empty"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const systemOfRecord = mysqlTable("system_of_record", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  entity: varchar("entity", { length: 128 }).notNull(),
  systemId: fk("system_id").notNull(),
  conflictPolicy: mysqlEnum("conflict_policy", ["source_wins", "target_wins", "last_write_wins", "field_merge", "manual_queue"]).notNull().default("source_wins"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── flow ────────────────────────────────────────────────────────────────
export const flow = mysqlTable("flow", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  direction: mysqlEnum("direction", ["a_to_b", "b_to_a", "bidirectional"]).notNull().default("a_to_b"),
  triggerType: mysqlEnum("trigger_type", ["schedule", "webhook", "poll", "on_demand"]).notNull(),
  triggerCron: varchar("trigger_cron", { length: 64 }),
  triggerEndpointId: fk("trigger_endpoint_id"),
  operationTypes: varchar("operation_types", { length: 64 }).notNull().default("upsert"),
  deletePropagation: mysqlEnum("delete_propagation", ["none", "soft", "hard"]).notNull().default("none"),
  expectedVolume: int("expected_volume"),
  orderingNotes: text("ordering_notes"),
  endToEndPathJson: json("end_to_end_path_json"),
  verifiedWorkingAtUTC: datetime("verified_working_at_UTC", { fsp: 6, mode: "date" }),
  verifiedWorkingBy: fk("verified_working_by"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const flowConnection = mysqlTable("flow_connection", {
  id: idCol(),
  flowId: fk("flow_id").notNull(),
  connectionId: fk("connection_id").notNull(),
  ordinal: int("ordinal", { unsigned: true }).notNull().default(0),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const flowMapping = mysqlTable("flow_mapping", {
  id: idCol(),
  flowId: fk("flow_id").notNull(),
  mappingId: fk("mapping_id").notNull(),
  ordinal: int("ordinal", { unsigned: true }).notNull().default(0),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const flowDependency = mysqlTable("flow_dependency", {
  id: idCol(),
  flowId: fk("flow_id").notNull(),
  dependsOnFlowId: fk("depends_on_flow_id").notNull(),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── firewall ────────────────────────────────────────────────────────────
export const firewallRule = mysqlTable("firewall_rule", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  sourceHost: varchar("source_host", { length: 255 }),
  sourceCidr: varchar("source_cidr", { length: 64 }),
  destHost: varchar("dest_host", { length: 255 }),
  destCidr: varchar("dest_cidr", { length: 64 }),
  ports: varchar("ports", { length: 255 }),
  protocol: mysqlEnum("protocol", ["tcp", "udp", "any"]).notNull().default("tcp"),
  device: varchar("device", { length: 255 }),
  changeRef: varchar("change_ref", { length: 255 }),
  status: mysqlEnum("status", ["requested", "open", "verified"]).notNull().default("requested"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const firewallRuleConnection = mysqlTable("firewall_rule_connection", {
  id: idCol(),
  firewallRuleId: fk("firewall_rule_id").notNull(),
  connectionId: fk("connection_id").notNull(),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const firewallRuleFlow = mysqlTable("firewall_rule_flow", {
  id: idCol(),
  firewallRuleId: fk("firewall_rule_id").notNull(),
  flowId: fk("flow_id").notNull(),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const firewallRuleEnvOverlay = mysqlTable("firewall_rule_env_overlay", {
  id: idCol(),
  firewallRuleId: fk("firewall_rule_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  status: mysqlEnum("status", ["requested", "open", "verified"]).notNull().default("requested"),
  changeRef: varchar("change_ref", { length: 255 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── requirements ─────────────────────────────────────────────────────────
export const functionalReq = mysqlTable("functional_req", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  statement: text("statement").notNull(),
  priority: mysqlEnum("priority", ["must", "should", "could", "wont"]).notNull().default("must"),
  acceptance: text("acceptance"),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const nonFunctionalReq = mysqlTable("non_functional_req", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  category: varchar("category", { length: 64 }).notNull(),
  target: text("target").notNull(),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const businessRule = mysqlTable("business_rule", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  stableId: varchar("stable_id", { length: 32 }).notNull(),
  rule: text("rule").notNull(),
  appliesTo: varchar("applies_to", { length: 255 }),
  conflictPolicy: mysqlEnum("conflict_policy", ["source_wins", "target_wins", "last_write_wins", "field_merge", "manual_queue"]),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const errorHandlingPolicy = mysqlTable("error_handling_policy", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  retryMax: int("retry_max", { unsigned: true }).notNull().default(5),
  retryBackoff: mysqlEnum("retry_backoff", ["fixed", "linear", "exponential"]).notNull().default("exponential"),
  retryBaseMs: int("retry_base_ms", { unsigned: true }).notNull().default(1000),
  partialFailure: mysqlEnum("partial_failure", ["continue", "halt", "rollback"]).notNull().default("continue"),
  deadLetterEnabled: boolean("dead_letter_enabled").notNull().default(true),
  alertThreshold: int("alert_threshold", { unsigned: true }).notNull().default(1),
  notificationTarget: varchar("notification_target", { length: 255 }),
  notes: text("notes"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const openQuestion = mysqlTable("open_question", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  question: text("question").notNull(),
  status: mysqlEnum("status", ["open", "answered", "closed"]).notNull().default("open"),
  answer: text("answer"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const assumption = mysqlTable("assumption", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  statement: text("statement").notNull(),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const risk = mysqlTable("risk", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  description: text("description").notNull(),
  likelihood: mysqlEnum("likelihood", ["low", "medium", "high"]).notNull().default("medium"),
  impact: mysqlEnum("impact", ["low", "medium", "high"]).notNull().default("medium"),
  mitigation: text("mitigation"),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const glossaryTerm = mysqlTable("glossary_term", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  term: varchar("term", { length: 255 }).notNull(),
  definition: text("definition").notNull(),
  createdAtUTC: createdAtUTC(),
  updatedAtUTC: updatedAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

// ── runtime ───────────────────────────────────────────────────────────────
export const jobQueue = mysqlTable("job_queue", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  flowId: fk("flow_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  status: mysqlEnum("status", ["ready", "running", "done", "failed", "cancelled"]).notNull().default("ready"),
  triggerSource: mysqlEnum("trigger_source", ["schedule", "webhook", "manual", "reprocess", "dependency"]).notNull(),
  payloadJson: json("payload_json"),
  notBeforeUTC: datetime("not_before_UTC", { fsp: 6, mode: "date" }).notNull(),
  pickedUpAtUTC: datetime("picked_up_at_UTC", { fsp: 6, mode: "date" }),
  finishedAtUTC: datetime("finished_at_UTC", { fsp: 6, mode: "date" }),
  workerId: varchar("worker_id", { length: 64 }),
  attempt: int("attempt", { unsigned: true }).notNull().default(0),
  lastError: text("last_error"),
  createdAtUTC: createdAtUTC(),
});

export const flowRun = mysqlTable("flow_run", {
  id: idCol(),
  jobId: fk("job_id").notNull(),
  projectId: fk("project_id").notNull(),
  flowId: fk("flow_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  status: mysqlEnum("status", ["running", "succeeded", "partial", "failed", "cancelled"]).notNull().default("running"),
  triggerSource: mysqlEnum("trigger_source", ["schedule", "webhook", "manual", "reprocess", "dependency"]).notNull(),
  recordsTotal: int("records_total", { unsigned: true }).notNull().default(0),
  recordsSucceeded: int("records_succeeded", { unsigned: true }).notNull().default(0),
  recordsFailed: int("records_failed", { unsigned: true }).notNull().default(0),
  recordsSkipped: int("records_skipped", { unsigned: true }).notNull().default(0),
  startedAtUTC: datetime("started_at_UTC", { fsp: 6, mode: "date" }).notNull(),
  finishedAtUTC: datetime("finished_at_UTC", { fsp: 6, mode: "date" }),
  errorSummary: text("error_summary"),
});

export const flowRunStep = mysqlTable("flow_run_step", {
  id: idCol(),
  flowRunId: fk("flow_run_id").notNull(),
  ordinal: int("ordinal", { unsigned: true }).notNull(),
  stepName: varchar("step_name", { length: 64 }).notNull(),
  status: mysqlEnum("status", ["running", "succeeded", "failed", "skipped"]).notNull().default("running"),
  detail: text("detail"),
  startedAtUTC: datetime("started_at_UTC", { fsp: 6, mode: "date" }).notNull(),
  finishedAtUTC: datetime("finished_at_UTC", { fsp: 6, mode: "date" }),
});

export const recordSyncLog = mysqlTable("record_sync_log", {
  id: idCol(),
  idempotencyKey: char("idempotency_key", { length: 64 }).notNull(),
  flowRunId: fk("flow_run_id").notNull(),
  flowId: fk("flow_id").notNull(),
  projectId: fk("project_id").notNull(),
  sourceSystemId: fk("source_system_id").notNull(),
  targetSystemId: fk("target_system_id").notNull(),
  sourcePk: varchar("source_pk", { length: 255 }).notNull(),
  remoteId: varchar("remote_id", { length: 255 }),
  status: mysqlEnum("status", ["succeeded", "failed", "skipped"]).notNull(),
  remoteVersion: varchar("remote_version", { length: 128 }),
  payloadJson: json("payload_json"),
  error: text("error"),
  recordedAtUTC: datetime("recorded_at_UTC", { fsp: 6, mode: "date" }).notNull(),
});

export const deadLetter = mysqlTable("dead_letter", {
  id: idCol(),
  idempotencyKey: char("idempotency_key", { length: 64 }).notNull(),
  flowRunId: fk("flow_run_id").notNull(),
  flowId: fk("flow_id").notNull(),
  projectId: fk("project_id").notNull(),
  sourcePk: varchar("source_pk", { length: 255 }),
  payloadJson: json("payload_json").notNull(),
  error: text("error").notNull(),
  retryable: boolean("retryable").notNull().default(true),
  reprocessedRunId: fk("reprocessed_run_id"),
  createdAtUTC: createdAtUTC(),
  archivedAtUTC: archivedAtUTC(),
});

export const reconciliationReport = mysqlTable("reconciliation_report", {
  id: idCol(),
  flowRunId: fk("flow_run_id").notNull(),
  flowId: fk("flow_id").notNull(),
  projectId: fk("project_id").notNull(),
  sourceCount: int("source_count").notNull().default(0),
  targetCount: int("target_count").notNull().default(0),
  driftCount: int("drift_count").notNull().default(0),
  sourceChecksum: char("source_checksum", { length: 64 }),
  targetChecksum: char("target_checksum", { length: 64 }),
  detailJson: json("detail_json"),
  createdAtUTC: createdAtUTC(),
});

export const preflightReport = mysqlTable("preflight_report", {
  id: idCol(),
  projectId: fk("project_id").notNull(),
  flowId: fk("flow_id").notNull(),
  environmentId: fk("environment_id").notNull(),
  status: mysqlEnum("status", ["ok", "warning", "failed"]).notNull(),
  detailJson: json("detail_json").notNull(),
  createdAtUTC: createdAtUTC(),
});

// ── audit / outbox ───────────────────────────────────────────────────────
export const auditEntry = mysqlTable("audit_entry", {
  id: idCol(),
  actorUserId: fk("actor_user_id"),
  actorLabel: varchar("actor_label", { length: 128 }).notNull(),
  entityType: varchar("entity_type", { length: 64 }).notNull(),
  entityId: fk("entity_id"),
  action: mysqlEnum("action", ["create", "update", "archive", "restore", "redact", "run", "reprocess", "login", "logout"]).notNull(),
  beforeJson: json("before_json"),
  afterJson: json("after_json"),
  requestId: char("request_id", { length: 36 }),
  occurredAtUTC: datetime("occurred_at_UTC", { fsp: 6, mode: "date" }).notNull(),
});

export const outboxEvent = mysqlTable("outbox_event", {
  id: idCol(),
  topic: varchar("topic", { length: 64 }).notNull(),
  payloadJson: json("payload_json").notNull(),
  publishedAtUTC: datetime("published_at_UTC", { fsp: 6, mode: "date" }),
  createdAtUTC: createdAtUTC(),
});
