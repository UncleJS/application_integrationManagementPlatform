// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Relationship map: every active entity of a project as a node, and every
// link between them (FK columns and link tables) as an edge. Read-only; the
// web Map tab draws it as a Mermaid flowchart.
import { Elysia } from "elysia";
import { db, type Row } from "../../db/client.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";
import { projectIdParams } from "../pagination.ts";

export type MapNodeType =
  | "system" | "endpoint" | "connection" | "data_mapping" | "flow" | "system_of_record"
  | "credential_location" | "firewall_rule" | "path_intermediary" | "person"
  | "functional_req" | "non_functional_req" | "business_rule";

// tab: path under /projects/:id that opens this record, e.g. "connections/12",
// "systems?system=3&endpoint=7" or "flows/4".
export interface MapNode { key: string; type: MapNodeType; id: number; stableId: string | null; label: string; tab: string }
export interface MapEdge { from: string; to: string; label: string }

const SYSTEM_ROLE_LABEL: Record<string, string> = { manager: "Manager", sme: "SME", backup_sme: "Backup SME" };

const key = (type: MapNodeType, id: number | string) => `${type}:${Number(id)}`;
// Path under /projects/:id that opens this one record in its tab.
const open = (tab: string, id: unknown) => `${tab}/${Number(id)}`;
const short = (s: unknown, n = 60) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export async function buildRelationshipMap(projectId: number): Promise<{ nodes: MapNode[]; edges: MapEdge[] }> {
  const q = (sql: string) => db.query(sql, [projectId]);
  const q2 = (sql: string) => db.query(sql, [projectId, projectId]);
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const add = (type: MapNodeType, r: Row, stableId: string | null, label: string, tab: string) =>
    nodes.push({ key: key(type, r.id), type, id: Number(r.id), stableId, label, tab });

  const [
    systems, endpoints, connections, mappings, flows, sors, creds, fws, paths, people,
    frs, nfrs, brs,
  ] = await Promise.all([
    q("SELECT id, stable_id, name FROM system WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, system_id, stable_id_dotted, name FROM endpoint WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id_dotted, id"),
    q("SELECT id, stable_id, name, source_endpoint_id, dest_endpoint_id FROM connection WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, stable_id, entity, source_endpoint_id, target_endpoint_id FROM data_mapping WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, stable_id, name, trigger_endpoint_id FROM flow WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, entity, system_id FROM system_of_record WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY entity, id"),
    q("SELECT id, secret_type, store_location, connection_id, endpoint_id FROM credential_location WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY id"),
    q("SELECT id, stable_id, dest_host, ports FROM firewall_rule WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, component, host FROM path_intermediary WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY id"),
    // Own people and central people with an active membership.
    q2(`SELECT id, full_name FROM person WHERE archived_at_UTC IS NULL AND (
          (scope_type = 'project' AND project_id = ?) OR id IN
          (SELECT person_id FROM project_person_member WHERE project_id = ? AND archived_at_UTC IS NULL))
        ORDER BY full_name, id`),
    q("SELECT id, stable_id, statement FROM functional_req WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, stable_id, category FROM non_functional_req WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
    q("SELECT id, stable_id, rule FROM business_rule WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY stable_id, id"),
  ]);

  for (const r of systems) add("system", r, r.stable_id, short(r.name), open("systems", r.id));
  for (const r of endpoints) {
    add("endpoint", r, r.stable_id_dotted, short(r.name), `systems?system=${Number(r.system_id)}&endpoint=${Number(r.id)}`);
    edges.push({ from: key("system", r.system_id), to: key("endpoint", r.id), label: "exposes" });
  }
  for (const r of connections) {
    add("connection", r, r.stable_id, short(r.name), open("connections", r.id));
    edges.push({ from: key("endpoint", r.source_endpoint_id), to: key("connection", r.id), label: "source" });
    edges.push({ from: key("connection", r.id), to: key("endpoint", r.dest_endpoint_id), label: "destination" });
  }
  for (const r of mappings) {
    add("data_mapping", r, r.stable_id, short(r.entity), open("mappings", r.id));
    edges.push({ from: key("endpoint", r.source_endpoint_id), to: key("data_mapping", r.id), label: "source" });
    edges.push({ from: key("data_mapping", r.id), to: key("endpoint", r.target_endpoint_id), label: "target" });
  }
  for (const r of flows) {
    add("flow", r, r.stable_id, short(r.name), `flows/${Number(r.id)}`);
    if (r.trigger_endpoint_id != null) edges.push({ from: key("endpoint", r.trigger_endpoint_id), to: key("flow", r.id), label: "triggers" });
  }
  for (const r of sors) {
    add("system_of_record", r, null, `SoR: ${short(r.entity)}`, open("sor-entries", r.id));
    edges.push({ from: key("system_of_record", r.id), to: key("system", r.system_id), label: "owned by" });
  }
  for (const r of creds) {
    add("credential_location", r, null, short(`${r.secret_type} @ ${r.store_location}`), open("credential-locations", r.id));
    if (r.connection_id != null) edges.push({ from: key("credential_location", r.id), to: key("connection", r.connection_id), label: "secret for" });
    if (r.endpoint_id != null) edges.push({ from: key("credential_location", r.id), to: key("endpoint", r.endpoint_id), label: "secret for" });
  }
  for (const r of fws) add("firewall_rule", r, r.stable_id, short([r.dest_host, r.ports].filter(Boolean).join(":") || "rule"), open("firewall-rules", r.id));
  for (const r of paths) add("path_intermediary", r, null, short([r.component, r.host].filter(Boolean).join(" ")), open("path-intermediaries", r.id));
  for (const r of people) add("person", r, null, short(r.full_name), open("people", r.id));
  for (const r of frs) add("functional_req", r, r.stable_id, short(r.statement), open("functional-reqs", r.id));
  for (const r of nfrs) add("non_functional_req", r, r.stable_id, short(r.category), open("non-functional-reqs", r.id));
  for (const r of brs) add("business_rule", r, r.stable_id, short(r.rule), open("business-rules", r.id));

  // Link tables, scoped through their parent's project_id.
  const [flowMaps, flowConns, flowDeps, fwConns, fwFlows, pathTargets, sysPeople, connPeople] = await Promise.all([
    q(`SELECT l.flow_id, l.mapping_id, l.ordinal FROM flow_mapping l JOIN flow f ON f.id = l.flow_id
        WHERE f.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.flow_id, l.connection_id, l.ordinal FROM flow_connection l JOIN flow f ON f.id = l.flow_id
        WHERE f.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.flow_id, l.depends_on_flow_id FROM flow_dependency l JOIN flow f ON f.id = l.flow_id
        WHERE f.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.firewall_rule_id, l.connection_id FROM firewall_rule_connection l JOIN firewall_rule f ON f.id = l.firewall_rule_id
        WHERE f.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.firewall_rule_id, l.flow_id FROM firewall_rule_flow l JOIN firewall_rule f ON f.id = l.firewall_rule_id
        WHERE f.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.path_intermediary_id, l.target_type, l.target_id FROM path_intermediary_target l
        JOIN path_intermediary p ON p.id = l.path_intermediary_id WHERE p.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.system_id, l.person_id, l.responsibility FROM system_person l JOIN system s ON s.id = l.system_id
        WHERE s.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
    q(`SELECT l.connection_id, l.person_id, l.responsibility FROM connection_person l JOIN connection c ON c.id = l.connection_id
        WHERE c.project_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.id`),
  ]);

  for (const r of flowMaps) edges.push({ from: key("flow", r.flow_id), to: key("data_mapping", r.mapping_id), label: `step ${r.ordinal}` });
  for (const r of flowConns) edges.push({ from: key("flow", r.flow_id), to: key("connection", r.connection_id), label: "uses" });
  for (const r of flowDeps) edges.push({ from: key("flow", r.flow_id), to: key("flow", r.depends_on_flow_id), label: "depends on" });
  for (const r of fwConns) edges.push({ from: key("firewall_rule", r.firewall_rule_id), to: key("connection", r.connection_id), label: "allows" });
  for (const r of fwFlows) edges.push({ from: key("firewall_rule", r.firewall_rule_id), to: key("flow", r.flow_id), label: "allows" });
  for (const r of pathTargets) {
    // target_type is one of ('connection','endpoint','flow'), all node types here.
    edges.push({ from: key("path_intermediary", r.path_intermediary_id), to: key(r.target_type as MapNodeType, r.target_id), label: "on path" });
  }
  for (const r of sysPeople) {
    edges.push({ from: key("person", r.person_id), to: key("system", r.system_id), label: SYSTEM_ROLE_LABEL[r.responsibility] ?? String(r.responsibility) });
  }
  for (const r of connPeople) {
    edges.push({ from: key("person", r.person_id), to: key("connection", r.connection_id), label: String(r.responsibility).replace(/_/g, " ") });
  }

  // Drop edges to archived (or foreign) rows, and exact duplicates.
  const known = new Set(nodes.map((n) => n.key));
  const seen = new Set<string>();
  const kept = edges.filter((e) => {
    if (!known.has(e.from) || !known.has(e.to)) return false;
    const k = `${e.from}>${e.to}>${e.label}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { nodes, edges: kept };
}

export const relationshipMapRoutes = new Elysia({ name: "relationship-map" })
  .use(authPlugin())
  .get("/projects/:projectId/relationship-map", async ({ params, actor }) => {
    await requireProjectRead(actor, params.projectId);
    return buildRelationshipMap(params.projectId);
  }, { params: projectIdParams, detail: { tags: ["projects"], summary: "Relationship map of all active project entities (nodes and edges)" } });
