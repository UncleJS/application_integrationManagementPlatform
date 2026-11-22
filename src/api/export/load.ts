// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Design export, step 1: load every active design record of one project as
// plain rows (issue 8). Runtime/engine tables (job_queue, flow_run*,
// record_sync_log, dead_letter, reconciliation_report, preflight_report,
// audit_entry, outbox_event) and secret/hash columns are never read.
// Credential locations are metadata only (where a secret lives, not the secret).
import type { RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";

/** One DB row. Ids are numbers, DATETIME columns Date, BOOLEAN 0/1, JSON parsed. */
export type Row = Record<string, unknown>;

/**
 * The selected columns are listed in the SQL below; `id` and FK `*_id`
 * columns are only used for resolving labels and are never printed.
 */
export interface Design {
  /** stable_id, name, status, lock_level, locked_UTC, lock_reason, locked_by_name, client_code,
   *  client_name, problem_statement, desired_outcome, scope, out_of_scope, created_at_UTC, updated_at_UTC */
  project: Row;
  /** project_person.role code -> label from person_role_option (client options, then project options). */
  roleLabels: Record<string, string>;
  environments: Row[];        // id, code, name, ordinal, notes
  people: Row[];              // id, scope_type, full_name, email, phone, channel, org, department, notes, redacted_at_UTC
  projectRoles: Row[];        // person_id, role, notes
  raci: Row[];                // work_item_type, work_item_id, role, person_id, notes
  systems: Row[];
  systemPeople: Row[];        // system_id, person_id, responsibility, notes
  endpoints: Row[];
  endpointOverlays: Row[];    // endpoint_id, environment_id, base_url, notes
  connections: Row[];
  connectionOverlays: Row[];
  connectionPeople: Row[];    // connection_id, person_id, responsibility, side, notes
  connectivity: Row[];
  pathIntermediaries: Row[];  // id, component, role, host, notes
  pathTargets: Row[];         // path_intermediary_id, target_type, target_id
  credentials: Row[];
  credentialOverlays: Row[];  // credential_location_id, environment_id, store_location, env_var_name, notes
  mappings: Row[];
  fieldRules: Row[];
  systemsOfRecord: Row[];     // entity, system_id, conflict_policy, notes
  flows: Row[];
  flowConnections: Row[];     // flow_id, connection_id, ordinal
  flowMappings: Row[];        // flow_id, mapping_id, ordinal
  flowDependencies: Row[];    // flow_id, depends_on_flow_id
  firewallRules: Row[];
  firewallConnections: Row[]; // firewall_rule_id, connection_id
  firewallFlows: Row[];       // firewall_rule_id, flow_id
  firewallOverlays: Row[];    // firewall_rule_id, environment_id, status, change_ref, notes
  functionalReqs: Row[];
  nonFunctionalReqs: Row[];
  businessRules: Row[];
  errorPolicy: Row | null;    // at most one active per project
  openQuestions: Row[];
  assumptions: Row[];
  risks: Row[];
  glossary: Row[];
}

/**
 * Loads the design of one project. Throws a plain Error when the project row
 * does not exist (the route checks access with requireProjectRead first, so
 * this only happens for a race with deletion, which IMP never does).
 */
export async function loadDesign(projectId: number): Promise<Design> {
  const run = async (sql: string, n = 1) =>
    (await rawPool.query<RowDataPacket[]>(sql, Array(n).fill(projectId)))[0] as Row[];
  // Child rows scoped through their parent's project_id.
  const child = (cols: string, table: string, fk: string, parent: string, order: string) =>
    run(`SELECT ${cols} FROM ${table} l JOIN ${parent} p ON p.id = l.${fk}
          WHERE p.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY ${order}`);
  const own = (cols: string, table: string, order: string) =>
    run(`SELECT ${cols} FROM ${table} WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY ${order}`);

  const [
    projects, roleOptions, environments, people, projectRoles, raci,
    systems, systemPeople, endpoints, endpointOverlays,
    connections, connectionOverlays, connectionPeople, connectivity, pathIntermediaries, pathTargets,
    credentials, credentialOverlays, mappings, fieldRules, systemsOfRecord,
    flows, flowConnections, flowMappings, flowDependencies,
    firewallRules, firewallConnections, firewallFlows, firewallOverlays,
    functionalReqs, nonFunctionalReqs, businessRules, errorPolicies, openQuestions, assumptions, risks, glossary,
  ] = await Promise.all([
    run(`SELECT p.stable_id, p.name, p.status, p.lock_level, p.locked_UTC, p.lock_reason,
                u.display_name AS locked_by_name, c.code AS client_code, c.name AS client_name,
                p.problem_statement, p.desired_outcome, p.scope, p.out_of_scope, p.created_at_UTC, p.updated_at_UTC
           FROM project p
           LEFT JOIN client c ON c.id = p.client_id
           LEFT JOIN app_user u ON u.id = p.locked_by_user_id
          WHERE p.id = ?`),
    // Client options first, then project options (ENUM order), so a project label wins.
    run(`SELECT o.code, o.label FROM person_role_option o JOIN project p ON p.id = ?
          WHERE o.archived_at_UTC IS NULL AND (
                (o.scope_type = 'client' AND o.client_id = p.client_id) OR
                (o.scope_type = 'project' AND o.project_id = p.id))
          ORDER BY o.scope_type, o.sort_order, o.id`),
    own("id, code, name, ordinal, notes", "environment", "ordinal, code"),
    // Own people and central people with an active membership (as relationship-map.ts).
    run(`SELECT id, scope_type, full_name, email, phone, channel, org, department, notes, redacted_at_UTC
           FROM person WHERE archived_at_UTC IS NULL AND (
                (scope_type = 'project' AND project_id = ?) OR id IN
                (SELECT person_id FROM project_person_member WHERE project_id = ? AND archived_at_UTC IS NULL))
          ORDER BY full_name, id`, 2),
    own("person_id, role, notes", "project_person", "role, id"),
    own("work_item_type, work_item_id, role, person_id, notes", "raci_assignment", "work_item_type, work_item_id, id"),

    own(`id, stable_id, name, role, vendor, product, version, hosting, auth_method, base_url, hostname, ip_address,
         api_doc_url, rate_limit_notes, sandbox_available, sor_for, notes`, "`system`", "stable_id"),
    child("l.system_id, l.person_id, l.responsibility, l.notes", "system_person", "system_id", "`system`", "l.system_id, l.responsibility, l.id"),
    own(`id, system_id, stable_id_dotted, name, purpose, mechanism, operation, path_or_resource, auth_method_override,
         rate_limit_notes, pagination_model, delta_supported, delta_field, idempotency_key_jsonpath, version_jsonpath,
         webhook_secret_env_var, notes`, "endpoint", "system_stable_id, local_seq"),
    child("l.endpoint_id, l.environment_id, l.base_url, l.notes", "endpoint_env_overlay", "endpoint_id", "endpoint", "l.endpoint_id, l.environment_id"),

    own(`id, stable_id, name, source_endpoint_id, dest_endpoint_id, source_host, source_ip, source_cidr,
         dest_host, dest_ip, dest_cidr, ports, protocol, direction, notes`, "connection", "stable_id"),
    child(`l.connection_id, l.environment_id, l.source_host, l.source_ip, l.source_cidr, l.dest_host, l.dest_ip,
           l.dest_cidr, l.ports, l.notes`, "connection_env_overlay", "connection_id", "connection", "l.connection_id, l.environment_id"),
    child("l.connection_id, l.person_id, l.responsibility, l.side, l.notes", "connection_person", "connection_id", "connection", "l.connection_id, l.side, l.id"),
    child(`l.endpoint_id, l.environment_id, l.fqdn, l.resolved_ips, l.ports, l.protocol, l.direction, l.tls_details,
           l.egress_source_ip, l.notes`, "connectivity", "endpoint_id", "endpoint", "p.stable_id_dotted, l.environment_id, l.id"),
    own("id, component, role, host, notes", "path_intermediary", "component, id"),
    child("l.path_intermediary_id, l.target_type, l.target_id", "path_intermediary_target", "path_intermediary_id", "path_intermediary", "l.path_intermediary_id, l.target_type, l.id"),

    own(`id, connection_id, endpoint_id, secret_type, store_location, env_var_name, rotation_cadence, expires_at_UTC, notes`,
      "credential_location", "secret_type, store_location, id"),
    child("l.credential_location_id, l.environment_id, l.store_location, l.env_var_name, l.notes",
      "credential_location_env_overlay", "credential_location_id", "credential_location", "l.credential_location_id, l.environment_id"),
    own(`id, stable_id, entity, source_endpoint_id, target_endpoint_id, direction, unique_key_strategy, source_unique_field,
         target_unique_field, unmapped_field_policy, enum_lookups_json, notes`, "data_mapping", "stable_id"),
    child(`l.mapping_id, l.ordinal, l.source_field, l.source_type, l.target_field, l.target_type, l.transform,
           l.transform_args, l.required, l.default_if_empty, l.notes`, "field_rule", "mapping_id", "data_mapping", "l.mapping_id, l.ordinal, l.id"),
    own("entity, system_id, conflict_policy, notes", "system_of_record", "entity"),

    run(`SELECT f.id, f.stable_id, f.name, f.endpoint_a_id, f.endpoint_b_id, f.direction, f.trigger_type, f.trigger_cron, f.trigger_endpoint_id,
                f.operation_types, f.delete_propagation, f.expected_volume, f.ordering_notes,
                f.verified_working_at_UTC, u.display_name AS verified_by_name, f.notes
           FROM flow f LEFT JOIN app_user u ON u.id = f.verified_working_by
          WHERE f.project_id = ? AND f.archived_at_UTC IS NULL ORDER BY f.stable_id`),
    child("l.flow_id, l.connection_id, l.ordinal", "flow_connection", "flow_id", "flow", "l.flow_id, l.ordinal, l.id"),
    child("l.flow_id, l.mapping_id, l.ordinal", "flow_mapping", "flow_id", "flow", "l.flow_id, l.ordinal, l.id"),
    child("l.flow_id, l.depends_on_flow_id", "flow_dependency", "flow_id", "flow", "l.flow_id, l.id"),

    own(`id, stable_id, source_host, source_cidr, dest_host, dest_cidr, ports, protocol, device, change_ref, status, notes`,
      "firewall_rule", "stable_id"),
    child("l.firewall_rule_id, l.connection_id", "firewall_rule_connection", "firewall_rule_id", "firewall_rule", "l.firewall_rule_id, l.id"),
    child("l.firewall_rule_id, l.flow_id", "firewall_rule_flow", "firewall_rule_id", "firewall_rule", "l.firewall_rule_id, l.id"),
    child("l.firewall_rule_id, l.environment_id, l.status, l.change_ref, l.notes", "firewall_rule_env_overlay",
      "firewall_rule_id", "firewall_rule", "l.firewall_rule_id, l.environment_id"),

    own("id, stable_id, statement, priority, acceptance, notes", "functional_req", "stable_id"),
    own("id, stable_id, category, target, notes", "non_functional_req", "stable_id"),
    own("id, stable_id, rule, applies_to, conflict_policy, notes", "business_rule", "stable_id"),
    own(`retry_max, retry_backoff, retry_base_ms, partial_failure, dead_letter_enabled, alert_threshold,
         notification_target, notes`, "error_handling_policy", "id"),
    own("id, question, status, answer, created_at_UTC", "open_question", "created_at_UTC, id"),
    own("id, statement, created_at_UTC", "assumption", "created_at_UTC, id"),
    own("id, description, likelihood, impact, mitigation", "risk", "created_at_UTC, id"),
    own("term, definition", "glossary_term", "term"),
  ]);

  const project = projects[0];
  if (!project) throw new Error(`project ${projectId} not found`);
  const roleLabels: Record<string, string> = {};
  for (const r of roleOptions) roleLabels[String(r.code)] = String(r.label);

  return {
    project, roleLabels, environments, people, projectRoles, raci,
    systems, systemPeople, endpoints, endpointOverlays,
    connections, connectionOverlays, connectionPeople, connectivity, pathIntermediaries, pathTargets,
    credentials, credentialOverlays, mappings, fieldRules, systemsOfRecord,
    flows, flowConnections, flowMappings, flowDependencies,
    firewallRules, firewallConnections, firewallFlows, firewallOverlays,
    functionalReqs, nonFunctionalReqs, businessRules, errorPolicy: errorPolicies[0] ?? null,
    openQuestions, assumptions, risks, glossary,
  };
}
