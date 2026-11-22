// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Design export as data (JSON / YAML): turn a loaded Design (load.ts) into a
// stable, id-free model. Pure: no DB, no clock unless `now` is omitted.
// - Internal numeric ids never appear. References use stable IDs: systems,
//   connections, mappings, flows, firewall rules and requirements by
//   stable_id, endpoints by stable_id_dotted, environments by code, people by
//   their `ref` (the name, made unique with the email or a counter).
// - Children are nested under their parent (endpoints under systems, overlays
//   and connectivity under endpoints, field rules under mappings, ...).
// - Timestamps are ISO-8601 UTC strings with `Z`; booleans are real booleans;
//   jsonb columns stay parsed.
// - Keys are written in a fixed order (explicit object construction), and
//   rows keep the order of load.ts, so two exports diff cleanly.
// - Archived records are not loaded, so they are left out (as in the PDF).
//   A reference to an archived record is null.
// - Redacted people keep only their name and scope (redacted: true).
import { PROJECT_PERSON_ROLE_LABEL } from "../../shared/enums.ts";
import type { Design, Row } from "./load.ts";

export const FORMAT_VERSION = 1;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

export interface DesignExport {
  formatVersion: number;
  exportedAt_UTC: string;
  project: Obj;
  [section: string]: Json;
}

/** A DB value as JSON: Date → ISO-8601 `Z`, undefined → null, anything else as is (jsonb already parsed). */
function val(v: unknown): Json {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "bigint") return Number(v);
  return v as Json;
}

function bool(v: unknown): boolean | null {
  if (v == null) return null;
  return v === true || v === 1 || v === "1" || v === "t" || v === "true";
}

/** The named columns of a row, in the given order. */
function pick(r: Row, cols: readonly string[]): Obj {
  const o: Obj = {};
  for (const c of cols) o[c] = val(r[c]);
  return o;
}

const idOf = (v: unknown) => Number(v);

function byParent(rows: Row[], col: string): (id: unknown) => Row[] {
  const m = new Map<number, Row[]>();
  for (const r of rows) {
    const k = idOf(r[col]);
    const list = m.get(k);
    if (list) list.push(r); else m.set(k, [r]);
  }
  return (id) => m.get(idOf(id)) ?? [];
}

const cmp = (a: unknown, b: unknown) => String(a ?? "").localeCompare(String(b ?? ""));
const RACI_ORDER: Record<string, number> = { A: 0, R: 1, C: 2, I: 3 };

export function serializeDesign(design: Design, now: Date = new Date()): DesignExport {
  const d = design;
  const p = d.project;

  // id -> stable reference, for active rows only.
  const refs = (rows: Row[], f: (r: Row) => unknown) =>
    new Map<number, Json>(rows.map((r) => [idOf(r.id), val(f(r))]));
  const env = refs(d.environments, (r) => r.code);
  const system = refs(d.systems, (r) => r.stable_id);
  const endpoint = refs(d.endpoints, (r) => r.stable_id_dotted);
  const connection = refs(d.connections, (r) => r.stable_id);
  const mapping = refs(d.mappings, (r) => r.stable_id);
  const flow = refs(d.flows, (r) => r.stable_id);
  const firewall = refs(d.firewallRules, (r) => r.stable_id);
  const credRef = (r: Row) => `${String(r.secret_type ?? "")}: ${String(r.store_location ?? "")}`;
  const credential = refs(d.credentials, credRef);
  const fr = refs(d.functionalReqs, (r) => r.stable_id);
  const nfr = refs(d.nonFunctionalReqs, (r) => r.stable_id);
  const br = refs(d.businessRules, (r) => r.stable_id);
  const question = refs(d.openQuestions, (r) => r.question);
  const assumption = refs(d.assumptions, (r) => r.statement);
  const risk = refs(d.risks, (r) => r.description);

  // People have no stable ID: the name, made unique with the email, then a counter.
  const person = new Map<number, string>();
  {
    const count = new Map<string, number>();
    for (const r of d.people) {
      const n = String(r.full_name ?? "").trim() || "Unnamed person";
      count.set(n, (count.get(n) ?? 0) + 1);
    }
    const used = new Set<string>();
    for (const r of d.people) {
      const n = String(r.full_name ?? "").trim() || "Unnamed person";
      let ref = n;
      if ((count.get(n) ?? 0) > 1 && r.email && !r.redacted_at_UTC) ref = `${n} <${String(r.email)}>`;
      for (let i = 2; used.has(ref); i++) ref = `${n} (${i})`;
      used.add(ref);
      person.set(idOf(r.id), ref);
    }
  }

  const ref = (m: Map<number, Json>, v: unknown): Json => (v == null ? null : m.get(idOf(v)) ?? null);
  /** null environment = all environments. */
  const envRef = (v: unknown): Json => ref(env, v);
  const personRef = (v: unknown): Json => (v == null ? null : person.get(idOf(v)) ?? null);
  const roleLabel = (code: unknown): string => {
    const c = String(code ?? "");
    return d.roleLabels[c] ?? (PROJECT_PERSON_ROLE_LABEL as Record<string, string>)[c] ?? c;
  };

  const workItemRef = (type: unknown, id: unknown): Json => {
    switch (String(type)) {
      case "project": return val(p.stable_id);
      case "system": return ref(system, id);
      case "endpoint": return ref(endpoint, id);
      case "connection": return ref(connection, id);
      case "flow": return ref(flow, id);
      case "mapping": case "data_mapping": return ref(mapping, id);
      case "firewall_rule": return ref(firewall, id);
      case "credential_location": return ref(credential, id);
      case "functional_req": return ref(fr, id);
      case "non_functional_req": return ref(nfr, id);
      case "business_rule": return ref(br, id);
      case "open_question": return ref(question, id);
      case "assumption": return ref(assumption, id);
      case "risk": return ref(risk, id);
      default: return null;
    }
  };

  // ── Project ───────────────────────────────────────────────────────────────
  const project: Obj = {
    stable_id: val(p.stable_id),
    name: val(p.name),
    status: val(p.status),
    client: p.client_code == null && p.client_name == null ? null : { code: val(p.client_code), name: val(p.client_name) },
    lock_level: val(p.lock_level),
    locked_UTC: val(p.locked_UTC),
    locked_by_name: val(p.locked_by_name),
    lock_reason: val(p.lock_reason),
    problem_statement: val(p.problem_statement),
    desired_outcome: val(p.desired_outcome),
    scope: val(p.scope),
    out_of_scope: val(p.out_of_scope),
    created_at_UTC: val(p.created_at_UTC),
    updated_at_UTC: val(p.updated_at_UTC),
  };

  // ── People & RACI ─────────────────────────────────────────────────────────
  const rolesOf = byParent(d.projectRoles, "person_id");
  const people: Json[] = d.people.map((r) => {
    const redacted = r.redacted_at_UTC != null;
    const hide = (c: string) => (redacted ? null : val(r[c]));
    return {
      ref: person.get(idOf(r.id)) ?? null,
      name: val(r.full_name),
      scope: val(r.scope_type),
      org: hide("org"),
      department: hide("department"),
      email: hide("email"),
      phone: hide("phone"),
      channel: hide("channel"),
      notes: hide("notes"),
      redacted,
      roles: rolesOf(r.id).map((x) => ({ role: val(x.role), label: roleLabel(x.role), notes: val(x.notes) })),
    };
  });

  const raci: Obj[] = d.raci.map((r) => ({
    work_item: { type: val(r.work_item_type), ref: workItemRef(r.work_item_type, r.work_item_id) },
    role: val(r.role),
    person: personRef(r.person_id),
    notes: val(r.notes),
  }));
  raci.sort((a, b) => {
    const wa = a.work_item as Obj, wb = b.work_item as Obj;
    return cmp(wa.type, wb.type) || cmp(wa.ref, wb.ref)
      || (RACI_ORDER[String(a.role)] ?? 9) - (RACI_ORDER[String(b.role)] ?? 9) || cmp(a.person, b.person);
  });

  // ── Systems, endpoints ────────────────────────────────────────────────────
  const sysPeople = byParent(d.systemPeople, "system_id");
  const sysEndpoints = byParent(d.endpoints, "system_id");
  const epOverlays = byParent(d.endpointOverlays, "endpoint_id");
  const epConnectivity = byParent(d.connectivity, "endpoint_id");
  const systems: Json[] = d.systems.map((s) => ({
    ...pick(s, ["stable_id", "name", "role", "vendor", "product", "version", "hosting", "auth_method", "base_url",
      "hostname", "ip_address", "api_doc_url", "rate_limit_notes"]),
    sandbox_available: bool(s.sandbox_available),
    sor_for: val(s.sor_for),
    notes: val(s.notes),
    people: sysPeople(s.id).map((r) => ({ person: personRef(r.person_id), responsibility: val(r.responsibility), notes: val(r.notes) })),
    endpoints: sysEndpoints(s.id).map((e) => ({
      ...pick(e, ["stable_id_dotted", "name", "purpose", "mechanism", "operation", "path_or_resource",
        "auth_method_override", "rate_limit_notes", "pagination_model"]),
      delta_supported: bool(e.delta_supported),
      ...pick(e, ["delta_field", "idempotency_key_jsonpath", "version_jsonpath", "webhook_secret_env_var", "notes"]),
      env_overrides: epOverlays(e.id).map((o) => ({ environment: envRef(o.environment_id), base_url: val(o.base_url), notes: val(o.notes) })),
      connectivity: epConnectivity(e.id).map((c) => ({
        environment: envRef(c.environment_id),
        ...pick(c, ["fqdn", "resolved_ips", "ports", "protocol", "direction", "tls_details", "egress_source_ip", "notes"]),
      })),
    })),
  }));

  // ── Connections & network ─────────────────────────────────────────────────
  const connOverlays = byParent(d.connectionOverlays, "connection_id");
  const connPeople = byParent(d.connectionPeople, "connection_id");
  const connections: Json[] = d.connections.map((c) => ({
    stable_id: val(c.stable_id),
    name: val(c.name),
    source_endpoint: ref(endpoint, c.source_endpoint_id),
    dest_endpoint: ref(endpoint, c.dest_endpoint_id),
    ...pick(c, ["source_host", "source_ip", "source_cidr", "dest_host", "dest_ip", "dest_cidr", "ports", "protocol", "direction", "notes"]),
    env_overrides: connOverlays(c.id).map((o) => ({
      environment: envRef(o.environment_id),
      ...pick(o, ["source_host", "source_ip", "source_cidr", "dest_host", "dest_ip", "dest_cidr", "ports", "notes"]),
    })),
    people: connPeople(c.id).map((r) => ({
      person: personRef(r.person_id), responsibility: val(r.responsibility), side: val(r.side), notes: val(r.notes),
    })),
  }));

  const pathTargets = byParent(d.pathTargets, "path_intermediary_id");
  const targetRef = (r: Row): Json =>
    r.target_type === "connection" ? ref(connection, r.target_id)
      : r.target_type === "endpoint" ? ref(endpoint, r.target_id)
        : r.target_type === "flow" ? ref(flow, r.target_id) : null;
  const pathIntermediaries: Json[] = d.pathIntermediaries.map((r) => ({
    ...pick(r, ["component", "role", "host", "notes"]),
    targets: pathTargets(r.id).map((t) => ({ type: val(t.target_type), ref: targetRef(t) })),
  }));

  // ── Credentials (where secrets live; never the secrets) ───────────────────
  const credOverlays = byParent(d.credentialOverlays, "credential_location_id");
  const credentials: Json[] = d.credentials.map((c) => ({
    ...pick(c, ["secret_type", "store_location", "env_var_name"]),
    connection: ref(connection, c.connection_id),
    endpoint: ref(endpoint, c.endpoint_id),
    ...pick(c, ["rotation_cadence", "expires_at_UTC", "notes"]),
    env_overrides: credOverlays(c.id).map((o) => ({
      environment: envRef(o.environment_id), ...pick(o, ["store_location", "env_var_name", "notes"]),
    })),
  }));

  // ── Mappings, systems of record ───────────────────────────────────────────
  const rules = byParent(d.fieldRules, "mapping_id");
  const mappings: Json[] = d.mappings.map((m) => ({
    stable_id: val(m.stable_id),
    entity: val(m.entity),
    source_endpoint: ref(endpoint, m.source_endpoint_id),
    target_endpoint: ref(endpoint, m.target_endpoint_id),
    ...pick(m, ["direction", "unique_key_strategy", "source_unique_field", "target_unique_field", "unmapped_field_policy",
      "enum_lookups_json", "notes"]),
    field_rules: rules(m.id).map((r) => ({
      ...pick(r, ["ordinal", "source_field", "source_type", "target_field", "target_type", "transform", "transform_args"]),
      required: bool(r.required),
      default_if_empty: val(r.default_if_empty),
      notes: val(r.notes),
    })),
  }));

  const systemsOfRecord: Json[] = d.systemsOfRecord.map((r) => ({
    entity: val(r.entity), system: ref(system, r.system_id), conflict_policy: val(r.conflict_policy), notes: val(r.notes),
  }));

  // ── Flows ─────────────────────────────────────────────────────────────────
  const fConns = byParent(d.flowConnections, "flow_id");
  const fMaps = byParent(d.flowMappings, "flow_id");
  const fDeps = byParent(d.flowDependencies, "flow_id");
  const operations = (v: unknown): Json => {
    if (v == null) return null;
    if (Array.isArray(v)) return v.map((x) => val(x));
    return String(v).split(",").map((s) => s.trim()).filter(Boolean);
  };
  const flows: Json[] = d.flows.map((f) => ({
    stable_id: val(f.stable_id),
    name: val(f.name),
    endpoint_a: ref(endpoint, f.endpoint_a_id),
    endpoint_b: ref(endpoint, f.endpoint_b_id),
    direction: val(f.direction),
    trigger_type: val(f.trigger_type),
    trigger_cron: val(f.trigger_cron),
    trigger_endpoint: ref(endpoint, f.trigger_endpoint_id),
    operation_types: operations(f.operation_types),
    ...pick(f, ["delete_propagation", "expected_volume", "ordering_notes", "verified_working_at_UTC", "verified_by_name", "notes"]),
    connections: fConns(f.id).map((r) => ({ ordinal: val(r.ordinal), connection: ref(connection, r.connection_id) })),
    mappings: fMaps(f.id).map((r) => ({ ordinal: val(r.ordinal), mapping: ref(mapping, r.mapping_id) })),
    depends_on: fDeps(f.id).map((r) => ref(flow, r.depends_on_flow_id)),
  }));

  // ── Firewall rules ────────────────────────────────────────────────────────
  const fwConns = byParent(d.firewallConnections, "firewall_rule_id");
  const fwFlows = byParent(d.firewallFlows, "firewall_rule_id");
  const fwOverlays = byParent(d.firewallOverlays, "firewall_rule_id");
  const firewallRules: Json[] = d.firewallRules.map((r) => ({
    ...pick(r, ["stable_id", "source_host", "source_cidr", "dest_host", "dest_cidr", "ports", "protocol", "device",
      "change_ref", "status", "notes"]),
    connections: fwConns(r.id).map((l) => ref(connection, l.connection_id)),
    flows: fwFlows(r.id).map((l) => ref(flow, l.flow_id)),
    env_overrides: fwOverlays(r.id).map((o) => ({
      environment: envRef(o.environment_id), ...pick(o, ["status", "change_ref", "notes"]),
    })),
  }));

  // ── Requirements, rules, policies, risks, glossary ────────────────────────
  const e = d.errorPolicy;
  const errorPolicy: Json = e == null ? null : {
    ...pick(e, ["retry_max", "retry_backoff", "retry_base_ms", "partial_failure"]),
    dead_letter_enabled: bool(e.dead_letter_enabled),
    ...pick(e, ["alert_threshold", "notification_target", "notes"]),
  };

  return {
    formatVersion: FORMAT_VERSION,
    exportedAt_UTC: now.toISOString(),
    project,
    environments: d.environments.map((r) => pick(r, ["code", "name", "ordinal", "notes"])),
    people,
    raci,
    systems,
    connections,
    path_intermediaries: pathIntermediaries,
    credentials,
    mappings,
    systems_of_record: systemsOfRecord,
    flows,
    firewall_rules: firewallRules,
    functional_requirements: d.functionalReqs.map((r) => pick(r, ["stable_id", "statement", "priority", "acceptance", "notes"])),
    non_functional_requirements: d.nonFunctionalReqs.map((r) => pick(r, ["stable_id", "category", "target", "notes"])),
    business_rules: d.businessRules.map((r) => pick(r, ["stable_id", "rule", "applies_to", "conflict_policy", "notes"])),
    error_policy: errorPolicy,
    risks: d.risks.map((r) => pick(r, ["description", "likelihood", "impact", "mitigation"])),
    assumptions: d.assumptions.map((r) => pick(r, ["statement", "created_at_UTC"])),
    open_questions: d.openQuestions.map((r) => pick(r, ["question", "status", "answer", "created_at_UTC"])),
    glossary: d.glossary.map((r) => pick(r, ["term", "definition"])),
  };
}

/** JSON text of the export: two-space indent, trailing newline. */
export function toJson(model: DesignExport): string {
  return `${JSON.stringify(model, null, 2)}\n`;
}

/** YAML text of the export (Bun's built-in YAML, block style). */
export function toYaml(model: DesignExport): string {
  const s = Bun.YAML.stringify(model, null, 2);
  return s.endsWith("\n") ? s : `${s}\n`;
}
