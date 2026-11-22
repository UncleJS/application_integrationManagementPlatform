// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Design export, step 2: turn a loaded Design into a flat list of Blocks
// (issue 8). Pure: no DB, no clock unless `now` is omitted. Internal numeric
// ids are only used to resolve labels and never end up in a Cell.
import { FLOW_DIRECTION_LABEL, PROJECT_PERSON_ROLE_LABEL, RACI_ROLE_LABEL } from "../../shared/enums.ts";
import type { Design, Row } from "./load.ts";
import type { Block, Cell, DocModel } from "./types.ts";

export const NONE = "None recorded.";

// ── Formatting helpers ──────────────────────────────────────────────────────

/** Trimmed text, or null when empty. */
export function text(v: unknown): Cell {
  if (v == null) return null;
  if (v instanceof Date) return fmtDate(v);
  const s = typeof v === "object" ? JSON.stringify(v) : String(v).trim();
  return s === "" ? null : s;
}

/** `yyyy-MM-dd HH:mm:ss UTC` for a Date or a DB/ISO datetime string. */
export function fmtDate(v: unknown): Cell {
  if (v == null || v === "") return null;
  let d: Date;
  if (v instanceof Date) d = v;
  else {
    const s = String(v).trim();
    // A DB string without a zone is already UTC: reformat it as is.
    const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d:\d\d))?(?:\.\d+)?$/.exec(s);
    if (m) return `${m[1]} ${m[2] ?? "00:00:00"} UTC`;
    d = new Date(s);
  }
  if (Number.isNaN(d.getTime())) return String(v);
  return `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function yesNo(v: unknown): Cell {
  if (v == null) return null;
  return v === true || v === 1 || v === "1" ? "Yes" : "No";
}

// Words kept in their usual spelling inside enum values.
const WORD: Record<string, string> = {
  api: "API", saas: "SaaS", oauth2: "OAuth2", mtls: "mTLS", saml: "SAML", rest: "REST", soap: "SOAP",
  graphql: "GraphQL", sftp: "SFTP", db: "DB", sme: "SME", vpn: "VPN", nat: "NAT", dns: "DNS", url: "URL",
  tls: "TLS", ip: "IP", http: "HTTP", https: "HTTPS", tcp: "TCP", udp: "UDP", grpc: "gRPC", amqp: "AMQP",
  a: "A", b: "B",
};

/** Enum value for display: underscores become spaces, known acronyms kept, first letter upper case. */
export function enumLabel(v: unknown): Cell {
  const s = text(v);
  if (s == null) return null;
  const t = s.split("_").map((w) => WORD[w.toLowerCase()] ?? w).join(" ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Flow direction as "A → B", followed by the endpoint names when both are known. */
export function flowDirection(direction: unknown, a: Cell, b: Cell): Cell {
  const d = text(direction);
  if (d == null) return null;
  const label = (FLOW_DIRECTION_LABEL as Record<string, string>)[d];
  if (!label) return enumLabel(d);
  if (a == null || b == null) return label;
  const arrow = d === "b_to_a" ? `${b} → ${a}` : d === "bidirectional" ? `${a} ↔ ${b}` : `${a} → ${b}`;
  return `${label} (${arrow})`;
}

const short = (v: unknown, n = 70): string => {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const join = (...parts: unknown[]) => parts.map((p) => text(p)).filter((p): p is string => p != null).join(" – ");
const idOf = (v: unknown) => Number(v);

const SYSTEM_PERSON_LABEL: Record<string, string> = { manager: "Manager", sme: "SME", backup_sme: "Backup SME" };
const SCOPE_LABEL: Record<string, string> = { project: "Project", client: "Client", global: "Global" };
const RACI_ORDER: Record<string, number> = { A: 0, R: 1, C: 2, I: 3 };

// ── Builder ─────────────────────────────────────────────────────────────────

type Field = [label: string, value: Cell];

export function buildDocument(design: Design, now: Date = new Date()): DocModel {
  const d = design;
  const p = d.project;
  const out: Block[] = [];
  const h = (level: 1 | 2 | 3 | 4, t: string) => out.push({ kind: "heading", level, text: t });
  const para = (t: string) => out.push({ kind: "paragraph", text: t });
  const none = () => para(NONE);
  const table = (columns: string[], rows: Cell[][]) => out.push({ kind: "table", columns, rows });
  const fields = (rows: Field[]) => {
    if (rows.length) out.push({ kind: "fields", rows: rows.map(([label, value]) => ({ label, value })) });
  };
  /** Long free text as "Label: text" paragraphs (paginate splits them by line). */
  const longs = (r: Row, cols: [string, string][]) => {
    for (const [col, label] of cols) {
      const t = text(r[col]);
      if (t) para(`${label}: ${t}`);
    }
  };
  /** A child table under a level-4 caption heading; nothing when there are no rows. */
  const childTable = (caption: string, columns: string[], rows: Cell[][]) => {
    if (!rows.length) return;
    h(4, caption);
    table(columns, rows);
  };

  // Label lookups (id -> readable text).
  const labels = (rows: Row[], f: (r: Row) => string) => new Map(rows.map((r) => [idOf(r.id), f(r)]));
  const env = labels(d.environments, (r) => String(text(r.name) ?? text(r.code) ?? "Environment"));
  const person = labels(d.people, (r) => String(text(r.full_name) ?? "Unnamed person"));
  const system = labels(d.systems, (r) => join(r.stable_id, r.name));
  const endpoint = labels(d.endpoints, (r) => join(r.stable_id_dotted, r.name));
  const connection = labels(d.connections, (r) => join(r.stable_id, r.name));
  const mapping = labels(d.mappings, (r) => join(r.stable_id, r.entity));
  const flow = labels(d.flows, (r) => join(r.stable_id, r.name));
  const fwTitle = (r: Row) => [r.dest_host ?? r.dest_cidr, r.ports].map(text).filter(Boolean).join(":") || "Rule";
  const firewall = labels(d.firewallRules, (r) => join(r.stable_id, fwTitle(r)));
  const credTitle = (r: Row) => join(enumLabel(r.secret_type), r.store_location);
  const credential = labels(d.credentials, credTitle);
  const ref = (m: Map<number, string>, v: unknown): Cell => (v == null ? null : m.get(idOf(v)) ?? "(archived record)");
  const envName = (v: unknown): Cell => (v == null ? "All environments" : env.get(idOf(v)) ?? "(archived environment)");
  const personName = (v: unknown): Cell => (v == null ? null : person.get(idOf(v)) ?? "(person not on project)");
  const roleLabel = (code: unknown): Cell => {
    const c = String(code ?? "");
    return d.roleLabels[c] ?? (PROJECT_PERSON_ROLE_LABEL as Record<string, string>)[c] ?? enumLabel(c);
  };
  /** Alphabetical, case- and accent-insensitive; stable for equal names. */
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
  const sortPeople = (rows: Row[], name: (r: Row) => unknown) =>
    [...rows].sort((a, b) => byName(String(name(a) ?? ""), String(name(b) ?? "")));
  const byParent = (rows: Row[], col: string) => {
    const m = new Map<number, Row[]>();
    for (const r of rows) {
      const k = idOf(r[col]);
      const list = m.get(k);
      if (list) list.push(r); else m.set(k, [r]);
    }
    return (id: unknown) => m.get(idOf(id)) ?? [];
  };

  const projectLabel = join(p.stable_id, p.name);
  const approved = p.status === "approved";
  const lockState = p.lock_level
    ? `Locked (${p.lock_level === "admin" ? "admin" : "integration manager"})`
    : approved ? "Locked (approved)" : "Unlocked";

  // 1. Overview
  h(1, "Overview");
  fields([
    ["Project ID", text(p.stable_id)],
    ["Name", text(p.name)],
    ["Client", p.client_name ? join(p.client_code, p.client_name) : null],
    ["Status", enumLabel(p.status)],
    ["Lock", lockState],
    ["Locked at", fmtDate(p.locked_UTC)],
    ["Locked by", text(p.locked_by_name)],
    ["Lock reason", text(p.lock_reason)],
    ["Created", fmtDate(p.created_at_UTC)],
    ["Last updated", fmtDate(p.updated_at_UTC)],
  ]);
  for (const [col, label] of [["problem_statement", "Problem statement"], ["desired_outcome", "Desired outcome"],
    ["scope", "Scope"], ["out_of_scope", "Out of scope"]] as const) {
    const t = text(p[col]);
    if (t) { h(2, label); para(t); }
  }
  h(2, "Environments");
  if (!d.environments.length) none();
  else table(["Code", "Name", "Notes"], d.environments.map((r) => [text(r.code), text(r.name), text(r.notes)]));

  // 2. People & RACI
  h(1, "People & RACI");
  h(2, "People");
  if (!d.people.length) none();
  else table(["Name", "Organisation", "Contact", "Scope", "Notes"], sortPeople(d.people, (r) => r.full_name).map((r) => [
    text(r.full_name),
    [r.org, r.department].map(text).filter(Boolean).join(" / ") || null,
    [r.email, r.phone, r.channel].map(text).filter(Boolean).join("\n") || null,
    SCOPE_LABEL[String(r.scope_type)] ?? enumLabel(r.scope_type),
    r.redacted_at_UTC ? "Redacted" : text(r.notes),
  ]));
  h(2, "Project roles");
  if (!d.projectRoles.length) none();
  else {
    // One row per person: all of their project roles together, people sorted by name.
    const grouped = new Map<number, Row[]>();
    for (const r of d.projectRoles) {
      const k = idOf(r.person_id);
      const list = grouped.get(k);
      if (list) list.push(r); else grouped.set(k, [r]);
    }
    const rows = [...grouped.values()].map((rs) => {
      const roles = rs.map((r) => String(roleLabel(r.role) ?? "Role"));
      const notes = rs.flatMap((r, i) => {
        const n = text(r.notes);
        return n ? [rs.length > 1 ? `${roles[i]}: ${n}` : n] : [];
      });
      return { name: String(personName(rs[0]!.person_id) ?? ""), roles, notes };
    });
    rows.sort((a, b) => byName(a.name, b.name));
    table(["Person", "Roles", "Notes"], rows.map((r) => [r.name, r.roles.join("\n"), r.notes.join("\n") || null]));
  }
  h(2, "RACI assignments");
  const fr = labels(d.functionalReqs, (r) => String(text(r.stable_id)));
  const nfr = labels(d.nonFunctionalReqs, (r) => join(r.stable_id, r.category));
  const br = labels(d.businessRules, (r) => String(text(r.stable_id)));
  const question = labels(d.openQuestions, (r) => short(r.question));
  const assumption = labels(d.assumptions, (r) => short(r.statement));
  const risk = labels(d.risks, (r) => short(r.description));
  const workItem = (type: unknown, id: unknown): string => {
    const t = String(type);
    const find = (m: Map<number, string>, kind: string) => `${kind}: ${m.get(idOf(id)) ?? "(archived record)"}`;
    switch (t) {
      case "project": return `Project: ${projectLabel}`;
      case "system": return find(system, "System");
      case "endpoint": return find(endpoint, "Endpoint");
      case "connection": return find(connection, "Connection");
      case "flow": return find(flow, "Flow");
      case "mapping": case "data_mapping": return find(mapping, "Mapping");
      case "firewall_rule": return find(firewall, "Firewall rule");
      case "credential_location": return find(credential, "Credential");
      case "functional_req": return find(fr, "Functional requirement");
      case "non_functional_req": return find(nfr, "Non-functional requirement");
      case "business_rule": return find(br, "Business rule");
      case "open_question": return find(question, "Open question");
      case "assumption": return find(assumption, "Assumption");
      case "risk": return find(risk, "Risk");
      default: return `${enumLabel(t) ?? "Item"}`;
    }
  };
  // Every project person is listed: assigned rows first, then people without any RACI role (as the RACI tab).
  const raciPeople = new Set(d.raci.map((r) => idOf(r.person_id)));
  const unassigned = sortPeople(d.people.filter((r) => !raciPeople.has(idOf(r.id))), (r) => personName(r.id));
  if (!d.raci.length && !unassigned.length) none();
  else {
    const rows = d.raci.map((r) => ({ item: workItem(r.work_item_type, r.work_item_id), r }));
    rows.sort((a, b) => a.item.localeCompare(b.item) || (RACI_ORDER[String(a.r.role)] ?? 9) - (RACI_ORDER[String(b.r.role)] ?? 9));
    table(["Work item", "Role", "Person", "Notes"], [
      ...rows.map(({ item, r }): Cell[] => [
        item, (RACI_ROLE_LABEL as Record<string, string>)[String(r.role)] ?? text(r.role), personName(r.person_id), text(r.notes),
      ]),
      ...unassigned.map((r): Cell[] => ["(none)", "No RACI role", personName(r.id), null]),
    ]);
  }

  // 3. Systems & endpoints
  h(1, "Systems & endpoints");
  const sysPeople = byParent(d.systemPeople, "system_id");
  const sysEndpoints = byParent(d.endpoints, "system_id");
  const epOverlays = byParent(d.endpointOverlays, "endpoint_id");
  if (!d.systems.length) none();
  for (const s of d.systems) {
    h(3, join(s.stable_id, s.name));
    fields([
      ["Role", enumLabel(s.role)],
      ["Vendor", text(s.vendor)],
      ["Product", text(s.product)],
      ["Version", text(s.version)],
      ["Hosting", enumLabel(s.hosting)],
      ["Auth method", enumLabel(s.auth_method)],
      ["Base URL", text(s.base_url)],
      ["Hostname", text(s.hostname)],
      ["IP address", text(s.ip_address)],
      ["API docs", text(s.api_doc_url)],
      ["Sandbox available", yesNo(s.sandbox_available)],
      ["System of record for", text(s.sor_for)],
    ]);
    longs(s, [["rate_limit_notes", "Rate limits"], ["notes", "Notes"]]);
    childTable("People", ["Person", "Responsibility", "Notes"], sortPeople(sysPeople(s.id), (r) => personName(r.person_id)).map((r) => [
      personName(r.person_id), SYSTEM_PERSON_LABEL[String(r.responsibility)] ?? enumLabel(r.responsibility), text(r.notes),
    ]));
    const eps = sysEndpoints(s.id);
    childTable("Endpoints", ["Endpoint", "Mechanism", "Operation", "Path / resource"], eps.map((e) => [
      endpoint.get(idOf(e.id)) ?? null, enumLabel(e.mechanism), text(e.operation), text(e.path_or_resource),
    ]));
    for (const e of eps) {
      h(3, endpoint.get(idOf(e.id)) ?? "Endpoint");
      fields([
        ["System", system.get(idOf(s.id)) ?? null],
        ["Mechanism", enumLabel(e.mechanism)],
        ["Operation", text(e.operation)],
        ["Path / resource", text(e.path_or_resource)],
        ["Auth method override", enumLabel(e.auth_method_override)],
        ["Pagination", enumLabel(e.pagination_model)],
        ["Delta supported", yesNo(e.delta_supported)],
        ["Delta field", text(e.delta_field)],
        ["Idempotency key JSONPath", text(e.idempotency_key_jsonpath)],
        ["Version JSONPath", text(e.version_jsonpath)],
        ["Webhook secret env var", text(e.webhook_secret_env_var)],
      ]);
      longs(e, [["purpose", "Purpose"], ["rate_limit_notes", "Rate limits"], ["notes", "Notes"]]);
      childTable("Environment overrides", ["Environment", "Base URL", "Notes"], epOverlays(e.id).map((o) => [
        envName(o.environment_id), text(o.base_url), text(o.notes),
      ]));
    }
  }

  // 4. Connections & network
  h(1, "Connections & network");
  h(2, "Connections");
  const connOverlays = byParent(d.connectionOverlays, "connection_id");
  const connPeople = byParent(d.connectionPeople, "connection_id");
  const addr = (r: Row, side: "source" | "dest") =>
    [r[`${side}_host`], r[`${side}_ip`], r[`${side}_cidr`]].map(text).filter(Boolean).join("\n") || null;
  if (!d.connections.length) none();
  for (const c of d.connections) {
    h(3, join(c.stable_id, c.name));
    fields([
      ["Source endpoint", ref(endpoint, c.source_endpoint_id)],
      ["Destination endpoint", ref(endpoint, c.dest_endpoint_id)],
      ["Source host", text(c.source_host)],
      ["Source IP", text(c.source_ip)],
      ["Source CIDR", text(c.source_cidr)],
      ["Destination host", text(c.dest_host)],
      ["Destination IP", text(c.dest_ip)],
      ["Destination CIDR", text(c.dest_cidr)],
      ["Ports", text(c.ports)],
      ["Protocol", enumLabel(c.protocol)],
      ["Direction", enumLabel(c.direction)],
    ]);
    longs(c, [["notes", "Notes"]]);
    childTable("Environment overrides", ["Environment", "Source", "Destination", "Ports", "Notes"], connOverlays(c.id).map((o) => [
      envName(o.environment_id), addr(o, "source"), addr(o, "dest"), text(o.ports), text(o.notes),
    ]));
    childTable("People", ["Person", "Responsibility", "Side", "Notes"], sortPeople(connPeople(c.id), (r) => personName(r.person_id)).map((r) => [
      personName(r.person_id), enumLabel(r.responsibility), enumLabel(r.side), text(r.notes),
    ]));
  }
  h(2, "Connectivity");
  if (!d.connectivity.length) none();
  for (const r of d.connectivity) {
    h(3, `${ref(endpoint, r.endpoint_id) ?? "Endpoint"} (${envName(r.environment_id)})`);
    fields([
      ["Endpoint", ref(endpoint, r.endpoint_id)],
      ["Environment", envName(r.environment_id)],
      ["FQDN", text(r.fqdn)],
      ["Resolved IPs", text(r.resolved_ips)],
      ["Ports", text(r.ports)],
      ["Protocol", text(r.protocol)],
      ["Direction", enumLabel(r.direction)],
      ["Egress source IP", text(r.egress_source_ip)],
    ]);
    longs(r, [["tls_details", "TLS"], ["notes", "Notes"]]);
  }
  h(2, "Path intermediaries");
  const pathTargets = byParent(d.pathTargets, "path_intermediary_id");
  const target = (r: Row): Cell => {
    const m = r.target_type === "connection" ? connection : r.target_type === "endpoint" ? endpoint : flow;
    return `${enumLabel(r.target_type)}: ${m.get(idOf(r.target_id)) ?? "(archived record)"}`;
  };
  if (!d.pathIntermediaries.length) none();
  else table(["Component", "Role", "Host", "Applies to", "Notes"], d.pathIntermediaries.map((r) => [
    enumLabel(r.component), text(r.role), text(r.host), pathTargets(r.id).map(target).join("\n") || null, text(r.notes),
  ]));

  // 5. Credentials (where secrets live; never the secrets)
  h(1, "Credentials");
  const credOverlays = byParent(d.credentialOverlays, "credential_location_id");
  if (!d.credentials.length) none();
  for (const c of d.credentials) {
    h(3, credTitle(c));
    fields([
      ["Secret type", enumLabel(c.secret_type)],
      ["Store location", text(c.store_location)],
      ["Env var name", text(c.env_var_name)],
      ["For connection", ref(connection, c.connection_id)],
      ["For endpoint", ref(endpoint, c.endpoint_id)],
      ["Rotation cadence", text(c.rotation_cadence)],
      ["Expires", fmtDate(c.expires_at_UTC)],
    ]);
    longs(c, [["notes", "Notes"]]);
    childTable("Environment overrides", ["Environment", "Store location", "Env var name", "Notes"], credOverlays(c.id).map((o) => [
      envName(o.environment_id), text(o.store_location), text(o.env_var_name), text(o.notes),
    ]));
  }

  // 6. Data mappings
  h(1, "Data mappings");
  const rules = byParent(d.fieldRules, "mapping_id");
  const typed = (f: unknown, t: unknown) => (text(t) ? `${text(f)} (${text(t)})` : text(f));
  if (!d.mappings.length) none();
  for (const m of d.mappings) {
    h(3, join(m.stable_id, m.entity));
    fields([
      ["Entity", text(m.entity)],
      ["Source endpoint", ref(endpoint, m.source_endpoint_id)],
      ["Target endpoint", ref(endpoint, m.target_endpoint_id)],
      ["Direction", enumLabel(m.direction)],
      ["Unique key strategy", enumLabel(m.unique_key_strategy)],
      ["Source unique field", text(m.source_unique_field)],
      ["Target unique field", text(m.target_unique_field)],
      ["Unmapped field policy", enumLabel(m.unmapped_field_policy)],
    ]);
    longs(m, [["enum_lookups_json", "Enum lookups"], ["notes", "Notes"]]);
    const fieldRules = rules(m.id);
    if (!fieldRules.length) para("Field rules: none recorded.");
    else childTable("Field rules", ["Source", "Target", "Transform", "Required", "Default", "Notes"], fieldRules.map((r) => [
      typed(r.source_field, r.source_type), typed(r.target_field, r.target_type),
      text(r.transform_args) ? `${text(r.transform)} ${text(r.transform_args)}` : text(r.transform),
      yesNo(r.required), text(r.default_if_empty), text(r.notes),
    ]));
  }

  // 7. Systems of record
  h(1, "Systems of record");
  if (!d.systemsOfRecord.length) none();
  else table(["Entity", "System", "Conflict policy", "Notes"], d.systemsOfRecord.map((r) => [
    text(r.entity), ref(system, r.system_id), enumLabel(r.conflict_policy), text(r.notes),
  ]));

  // 8. Flows
  h(1, "Flows");
  const fConns = byParent(d.flowConnections, "flow_id");
  const fMaps = byParent(d.flowMappings, "flow_id");
  const fDeps = byParent(d.flowDependencies, "flow_id");
  if (!d.flows.length) none();
  for (const f of d.flows) {
    h(3, join(f.stable_id, f.name));
    const epA = ref(endpoint, f.endpoint_a_id);
    const epB = ref(endpoint, f.endpoint_b_id);
    fields([
      ["Endpoint A", epA],
      ["Endpoint B", epB],
      ["Direction", flowDirection(f.direction, epA, epB)],
      ["Trigger", enumLabel(f.trigger_type)],
      ["Schedule (cron)", text(f.trigger_cron)],
      ["Trigger endpoint", ref(endpoint, f.trigger_endpoint_id)],
      ["Operations", Array.isArray(f.operation_types) ? f.operation_types.join(", ") : text(f.operation_types)?.split(",").join(", ") ?? null],
      ["Delete propagation", enumLabel(f.delete_propagation)],
      ["Expected volume", text(f.expected_volume)],
      ["Verified working", fmtDate(f.verified_working_at_UTC)],
      ["Verified by", text(f.verified_by_name)],
    ]);
    longs(f, [["ordering_notes", "Ordering"], ["notes", "Notes"]]);
    const links: Cell[][] = [
      ...fConns(f.id).map((r): Cell[] => ["Connection", text(r.ordinal), ref(connection, r.connection_id)]),
      ...fMaps(f.id).map((r): Cell[] => ["Mapping", text(r.ordinal), ref(mapping, r.mapping_id)]),
      ...fDeps(f.id).map((r): Cell[] => ["Depends on", null, ref(flow, r.depends_on_flow_id)]),
    ];
    childTable("Linked records", ["Link", "Order", "Record"], links);
  }

  // 9. Firewall rules
  h(1, "Firewall rules");
  const fwConns = byParent(d.firewallConnections, "firewall_rule_id");
  const fwFlows = byParent(d.firewallFlows, "firewall_rule_id");
  const fwOverlays = byParent(d.firewallOverlays, "firewall_rule_id");
  if (!d.firewallRules.length) none();
  for (const r of d.firewallRules) {
    h(3, join(r.stable_id, fwTitle(r)));
    fields([
      ["Source host", text(r.source_host)],
      ["Source CIDR", text(r.source_cidr)],
      ["Destination host", text(r.dest_host)],
      ["Destination CIDR", text(r.dest_cidr)],
      ["Ports", text(r.ports)],
      ["Protocol", enumLabel(r.protocol)],
      ["Device", text(r.device)],
      ["Change reference", text(r.change_ref)],
      ["Status", enumLabel(r.status)],
    ]);
    longs(r, [["notes", "Notes"]]);
    childTable("Linked records", ["Link", "Record"], [
      ...fwConns(r.id).map((l): Cell[] => ["Connection", ref(connection, l.connection_id)]),
      ...fwFlows(r.id).map((l): Cell[] => ["Flow", ref(flow, l.flow_id)]),
    ]);
    childTable("Environment status", ["Environment", "Status", "Change reference", "Notes"], fwOverlays(r.id).map((o) => [
      envName(o.environment_id), enumLabel(o.status), text(o.change_ref), text(o.notes),
    ]));
  }

  // 10. Requirements, rules & policies
  h(1, "Requirements, rules & policies");
  h(2, "Functional requirements");
  if (!d.functionalReqs.length) none();
  for (const r of d.functionalReqs) {
    h(3, join(r.stable_id, short(r.statement)));
    fields([["Priority", enumLabel(r.priority)]]);
    longs(r, [["statement", "Statement"], ["acceptance", "Acceptance"], ["notes", "Notes"]]);
  }
  h(2, "Non-functional requirements");
  if (!d.nonFunctionalReqs.length) none();
  for (const r of d.nonFunctionalReqs) {
    h(3, join(r.stable_id, r.category));
    fields([["Category", text(r.category)]]);
    longs(r, [["target", "Target"], ["notes", "Notes"]]);
  }
  h(2, "Business rules");
  if (!d.businessRules.length) none();
  for (const r of d.businessRules) {
    h(3, join(r.stable_id, short(r.rule)));
    fields([["Applies to", text(r.applies_to)], ["Conflict policy", enumLabel(r.conflict_policy)]]);
    longs(r, [["rule", "Rule"], ["notes", "Notes"]]);
  }
  h(2, "Error handling");
  const e = d.errorPolicy;
  if (!e) none();
  else {
    fields([
      ["Max retries", text(e.retry_max)],
      ["Retry backoff", enumLabel(e.retry_backoff)],
      ["Retry base delay (ms)", text(e.retry_base_ms)],
      ["Partial failure", enumLabel(e.partial_failure)],
      ["Dead letter enabled", yesNo(e.dead_letter_enabled)],
      ["Alert threshold", text(e.alert_threshold)],
      ["Notification target", text(e.notification_target)],
    ]);
    longs(e, [["notes", "Notes"]]);
  }

  // 11. Risks, assumptions & open questions
  h(1, "Risks, assumptions & open questions");
  h(2, "Risks");
  if (!d.risks.length) none();
  else table(["Risk", "Likelihood", "Impact", "Mitigation"], d.risks.map((r) => [
    text(r.description), enumLabel(r.likelihood), enumLabel(r.impact), text(r.mitigation),
  ]));
  h(2, "Assumptions");
  if (!d.assumptions.length) none();
  else table(["#", "Assumption"], d.assumptions.map((r, i) => [String(i + 1), text(r.statement)]));
  h(2, "Open questions");
  if (!d.openQuestions.length) none();
  else table(["Question", "Status", "Answer"], d.openQuestions.map((r) => [text(r.question), enumLabel(r.status), text(r.answer)]));

  // 12. Glossary
  h(1, "Glossary");
  if (!d.glossary.length) none();
  else table(["Term", "Definition"], d.glossary.map((r) => [text(r.term), text(r.definition)]));

  const subtitle: string[] = [];
  if (p.client_name) subtitle.push(`Client: ${join(p.client_code, p.client_name)}`);
  subtitle.push(`Status: ${enumLabel(p.status) ?? "Unknown"} · ${lockState}`);
  subtitle.push(`Exported ${fmtDate(now)}`);
  return {
    title: `${text(p.stable_id) ?? ""} ${text(p.name) ?? ""}`.trim(),
    subtitle,
    headerText: `${text(p.stable_id) ?? ""} · ${text(p.name) ?? ""}`,
    blocks: out,
  };
}
