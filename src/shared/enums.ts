// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Single source of truth for the small enums that appear in BOTH the backend
// validation schemas (Elysia t.Union(t.Literal(...))) AND the frontend form
// option lists. Anything added here must be reflected by adding rows to the
// matching DB column type/check — the DB remains the ultimate constraint.

export const SYSTEM_ROLE = ["source", "target", "both"] as const;
export type SystemRole = (typeof SYSTEM_ROLE)[number];

export const SYSTEM_HOSTING = ["saas", "on_prem", "private_cloud", "hybrid"] as const;
export type SystemHosting = (typeof SYSTEM_HOSTING)[number];

export const SYSTEM_AUTH_METHOD = ["api_key", "oauth2", "basic", "mtls", "saml", "token", "none"] as const;
export type SystemAuthMethod = (typeof SYSTEM_AUTH_METHOD)[number];

// Role of a user on a system (system_user_link.responsibility). A system can
// have any number of each.
export const SYSTEM_USER_ROLE = ["manager", "sme", "backup_sme"] as const;
export type SystemUserRole = (typeof SYSTEM_USER_ROLE)[number];

// Built-in roles of a user on a project (project_user_role.role). The allowed
// list for a project is these + the client's and the project's own options
// (project_role_option); see src/repo/projectRoles.ts. Built-ins can't be hidden.
export const PROJECT_USER_ROLE = [
  "sponsor", "delivery_manager", "project_manager", "business_analyst", "solution_architect", "lead_engineer",
  "integration_developer", "system_sme", "firewall_engineer", "security_approver", "tester", "product_owner",
] as const;
export type ProjectUserRole = (typeof PROJECT_USER_ROLE)[number];

// Project roles that may export the design (PDF, JSON or YAML; issue 9). A user
// may export when they hold one of these on the
// project; platform admins always may. See src/repo/rbac.ts canExport().
export const EXPORT_ROLES = ["product_owner", "project_manager", "integration_developer"] as const satisfies readonly ProjectUserRole[];

export const PROJECT_USER_ROLE_LABEL: Record<ProjectUserRole, string> = {
  sponsor: "Sponsor",
  delivery_manager: "Delivery manager",
  project_manager: "Project manager",
  business_analyst: "Business analyst",
  solution_architect: "Solution architect",
  lead_engineer: "Lead engineer",
  integration_developer: "Integration developer",
  system_sme: "System SME",
  firewall_engineer: "Firewall engineer",
  security_approver: "Security approver",
  tester: "Tester",
  product_owner: "Product owner",
};

// RACI role on a work item (raci_assignment.role). At most one active
// Accountable per work item (enforced by the DB unique key).
export const RACI_ROLE = ["R", "A", "C", "I"] as const;
export type RaciRole = (typeof RACI_ROLE)[number];

export const RACI_ROLE_LABEL: Record<RaciRole, string> = {
  R: "Responsible",
  A: "Accountable",
  C: "Consulted",
  I: "Informed",
};

export const ENDPOINT_MECHANISM = ["rest", "soap", "graphql", "webhook", "file_sftp", "message_queue", "db"] as const;
export type EndpointMechanism = (typeof ENDPOINT_MECHANISM)[number];

export const ENDPOINT_PAGINATION_MODEL = ["none", "offset", "cursor", "token", "link_header"] as const;
export type EndpointPaginationModel = (typeof ENDPOINT_PAGINATION_MODEL)[number];

export const CONNECTION_PROTOCOL = ["tcp", "udp", "http", "https", "grpc", "amqp", "sftp", "custom"] as const;
export type ConnectionProtocol = (typeof CONNECTION_PROTOCOL)[number];

export const CONNECTION_DIRECTION = ["outbound", "inbound"] as const;
export type ConnectionDirection = (typeof CONNECTION_DIRECTION)[number];

// Which side of a connection a user covers (connection_user_link.side).
export const CONNECTION_USER_SIDE = ["source", "destination", "network", "both"] as const;
export type ConnectionUserSide = (typeof CONNECTION_USER_SIDE)[number];

// Suggested responsibilities of a user on a connection
// (connection_user_link.responsibility). Suggestions only: the API accepts any
// 1-64 character string.
export const CONNECTION_USER_RESPONSIBILITY = [
  "source_sme", "dest_sme", "firewall_engineer", "security_approver", "cert_owner",
  "proxy_owner", "vpn_owner", "dns_owner", "oncall",
] as const;
export type ConnectionUserResponsibility = (typeof CONNECTION_USER_RESPONSIBILITY)[number];

export const FW_PROTOCOL = ["tcp", "udp", "any"] as const;
export type FwProtocol = (typeof FW_PROTOCOL)[number];

export const FW_STATUS = ["requested", "open", "verified"] as const;
export type FwStatus = (typeof FW_STATUS)[number];

export const MAPPING_DIRECTION = ["one_way", "two_way"] as const;
export type MappingDirection = (typeof MAPPING_DIRECTION)[number];

export const UNIQUE_KEY_STRATEGY = ["source_field", "target_field", "xref_table", "composite"] as const;
export type UniqueKeyStrategy = (typeof UNIQUE_KEY_STRATEGY)[number];

export const UNMAPPED_POLICY = ["ignore", "store", "error"] as const;
export type UnmappedPolicy = (typeof UNMAPPED_POLICY)[number];

export const FLOW_DIRECTION = ["a_to_b", "b_to_a", "bidirectional"] as const;
export type FlowDirection = (typeof FLOW_DIRECTION)[number];
/** A and B are the flow's endpoint_a_id / endpoint_b_id. */
export const FLOW_DIRECTION_LABEL: Record<FlowDirection, string> = {
  a_to_b: "A → B",
  b_to_a: "B → A",
  bidirectional: "A ↔ B (both ways)",
};

export const FLOW_TRIGGER_TYPE = ["schedule", "webhook", "poll", "on_demand"] as const;
export type FlowTriggerType = (typeof FLOW_TRIGGER_TYPE)[number];

// Error handling policy (error_handling_policy.retry_backoff / partial_failure).
export const ERROR_RETRY_BACKOFF = ["fixed", "linear", "exponential"] as const;
export type ErrorRetryBackoff = (typeof ERROR_RETRY_BACKOFF)[number];

export const ERROR_PARTIAL_FAILURE = ["continue", "halt", "rollback"] as const;
export type ErrorPartialFailure = (typeof ERROR_PARTIAL_FAILURE)[number];

export const CONFLICT_POLICY = ["source_wins", "target_wins", "last_write_wins", "field_merge", "manual_queue"] as const;
export type ConflictPolicy = (typeof CONFLICT_POLICY)[number];

export const FUNCTIONAL_REQ_PRIORITY = ["must", "should", "could", "wont"] as const;
export type FunctionalReqPriority = (typeof FUNCTIONAL_REQ_PRIORITY)[number];

export const OPEN_QUESTION_STATUS = ["open", "answered", "closed"] as const;
export type OpenQuestionStatus = (typeof OPEN_QUESTION_STATUS)[number];

export const RISK_LEVEL = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVEL)[number];

export const PROJECT_STATUS = ["draft", "in_review", "approved"] as const;
export type ProjectStatus = (typeof PROJECT_STATUS)[number];

// ── Access control ──────────────────────────────────────────────────────────
// Global (application) role. "none" = no application access: the user only
// reaches projects / clients through role_assignment grants.
export const GLOBAL_ROLE = ["admin", "editor", "viewer", "none"] as const;
export type GlobalRoleName = (typeof GLOBAL_ROLE)[number];

// Roles grantable at client scope (role_assignment.scope_type = 'client').
export const CLIENT_ROLE = ["client_admin", "editor", "viewer"] as const;
export type ClientRole = (typeof CLIENT_ROLE)[number];

// Roles grantable at project scope. integration_manager: exactly one per
// project, always a user.
export const PROJECT_ROLE = ["integration_manager", "editor", "viewer"] as const;
export type ProjectRoleName = (typeof PROJECT_ROLE)[number];

export const PRINCIPAL_TYPE = ["user", "group"] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPE)[number];

// Contact channel types (user_channel.channel_type). A user may have several
// channels; future channel integrations key off the type.
export const CHANNEL_TYPE = [
  "slack", "teams", "google_chat", "mattermost", "discord", "whatsapp", "signal", "telegram", "sms", "other",
] as const;
export type ChannelType = (typeof CHANNEL_TYPE)[number];

export const CHANNEL_TYPE_LABEL: Record<ChannelType, string> = {
  slack: "Slack",
  teams: "Microsoft Teams",
  google_chat: "Google Chat",
  mattermost: "Mattermost",
  discord: "Discord",
  whatsapp: "WhatsApp",
  signal: "Signal",
  telegram: "Telegram",
  sms: "SMS",
  other: "Other",
};
