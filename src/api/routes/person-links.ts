// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Everything one person is linked to inside a project: project roles,
// systems, connections and RACI assignments. Read-only; the People tab shows
// it as summary lines under each person. Only active links to active records.
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { personOnProject } from "../../repo/scope.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";

// One linked record. `tab` is the path under /projects/:id that opens it
// (same convention as the relationship map); null when nothing can open it.
export interface PersonLinkItem {
  linkId: number;
  targetId: number;
  stableId: string | null;
  label: string;
  tab: string | null;
}
export interface PersonLinks {
  projectRoles: { linkId: number; role: string; notes: string | null }[];
  systems: (PersonLinkItem & { responsibility: string })[];
  connections: (PersonLinkItem & { responsibility: string; side: string })[];
  raci: (PersonLinkItem & { role: string; workItemType: string })[];
}

const short = (s: unknown, n = 70) => {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
};
const open = (tab: string, id: unknown) => `${tab}/${Number(id)}`;
const arrow = (a: unknown, b: unknown) => `${a || "?"} → ${b || "?"}`;

interface TypeDef {
  table: string;
  cols: string;                                   // extra columns besides id
  stableId: (r: RowDataPacket) => string | null;
  label: (r: RowDataPacket) => string;
  tab: (r: RowDataPacket) => string | null;
}

// RACI work_item_type → how to name and open the record it points at.
const WORK_ITEMS: Record<string, TypeDef> = {
  project: { table: "project", cols: "stable_id, name", stableId: (r) => r.stable_id, label: (r) => r.name, tab: () => "" },
  system: { table: "system", cols: "stable_id, name", stableId: (r) => r.stable_id, label: (r) => r.name, tab: (r) => open("systems", r.id) },
  endpoint: {
    table: "endpoint", cols: "stable_id_dotted, name, system_id", stableId: (r) => r.stable_id_dotted, label: (r) => r.name,
    tab: (r) => `systems?system=${Number(r.system_id)}&endpoint=${Number(r.id)}`,
  },
  connection: {
    table: "connection", cols: "stable_id, name, source_host, dest_host", stableId: (r) => r.stable_id,
    label: (r) => r.name || arrow(r.source_host, r.dest_host), tab: (r) => open("connections", r.id),
  },
  flow: { table: "flow", cols: "stable_id, name", stableId: (r) => r.stable_id, label: (r) => r.name, tab: (r) => `flows/${Number(r.id)}` },
  data_mapping: { table: "data_mapping", cols: "stable_id, entity", stableId: (r) => r.stable_id, label: (r) => r.entity, tab: (r) => open("mappings", r.id) },
  firewall_rule: {
    table: "firewall_rule", cols: "stable_id, source_host, source_cidr, dest_host, dest_cidr, ports", stableId: (r) => r.stable_id,
    label: (r) => arrow(r.source_host || r.source_cidr, [r.dest_host || r.dest_cidr, r.ports].filter(Boolean).join(":")),
    tab: (r) => open("firewall-rules", r.id),
  },
  credential_location: {
    table: "credential_location", cols: "secret_type, store_location", stableId: () => null,
    label: (r) => `${r.secret_type} @ ${r.store_location}`, tab: (r) => open("credential-locations", r.id),
  },
  functional_req: { table: "functional_req", cols: "stable_id, statement", stableId: (r) => r.stable_id, label: (r) => r.statement, tab: (r) => open("functional-reqs", r.id) },
  non_functional_req: {
    table: "non_functional_req", cols: "stable_id, category, target", stableId: (r) => r.stable_id,
    label: (r) => [r.category, r.target].filter(Boolean).join(": "), tab: (r) => open("non-functional-reqs", r.id),
  },
  business_rule: { table: "business_rule", cols: "stable_id, rule", stableId: (r) => r.stable_id, label: (r) => r.rule, tab: (r) => open("business-rules", r.id) },
  // No tab edits these; the project RACI tab lists them.
  open_question: { table: "open_question", cols: "question", stableId: () => null, label: (r) => r.question, tab: () => "raci" },
  assumption: { table: "assumption", cols: "statement", stableId: () => null, label: (r) => r.statement, tab: () => "raci" },
  risk: { table: "risk", cols: "description", stableId: () => null, label: (r) => r.description, tab: () => "raci" },
};
WORK_ITEMS.mapping = WORK_ITEMS.data_mapping!;

export async function loadPersonLinks(projectId: number, personId: number): Promise<PersonLinks> {
  const q = async (sql: string, args: unknown[]) => (await rawPool.query<RowDataPacket[]>(sql, args))[0];
  const [roles, systems, connections, raci] = await Promise.all([
    q(`SELECT id, role, notes FROM project_person
        WHERE project_id = ? AND person_id = ? AND archived_at_UTC IS NULL ORDER BY role, id`, [projectId, personId]),
    q(`SELECT l.id, l.system_id, l.responsibility, s.stable_id, s.name FROM system_person l
         JOIN \`system\` s ON s.id = l.system_id
        WHERE s.project_id = ? AND l.person_id = ? AND l.archived_at_UTC IS NULL AND s.archived_at_UTC IS NULL
        ORDER BY s.stable_id, l.id`, [projectId, personId]),
    q(`SELECT l.id, l.connection_id, l.responsibility, l.side, c.stable_id, c.name, c.source_host, c.dest_host FROM connection_person l
         JOIN connection c ON c.id = l.connection_id
        WHERE c.project_id = ? AND l.person_id = ? AND l.archived_at_UTC IS NULL AND c.archived_at_UTC IS NULL
        ORDER BY c.stable_id, l.id`, [projectId, personId]),
    q(`SELECT id, role, work_item_type, work_item_id FROM raci_assignment
        WHERE project_id = ? AND person_id = ? AND archived_at_UTC IS NULL ORDER BY work_item_type, work_item_id, role`, [projectId, personId]),
  ]);

  // Resolve RACI targets: one query per table that actually appears.
  const idsByTable = new Map<string, Set<number>>();
  for (const r of raci) {
    const def = WORK_ITEMS[r.work_item_type];
    if (!def) continue;
    if (!idsByTable.has(def.table)) idsByTable.set(def.table, new Set());
    idsByTable.get(def.table)!.add(Number(r.work_item_id));
  }
  const targets = new Map<string, RowDataPacket>(); // `${table}:${id}` → row (active only)
  await Promise.all([...idsByTable].map(async ([table, ids]) => {
    const def = Object.values(WORK_ITEMS).find((d) => d.table === table)!;
    const rows = await q(
      `SELECT id, ${def.cols} FROM \`${table}\`
        WHERE id IN (?) AND ${table === "project" ? "id" : "project_id"} = ? AND archived_at_UTC IS NULL`,
      [[...ids], projectId],
    );
    for (const row of rows) targets.set(`${table}:${Number(row.id)}`, row);
  }));

  const raciItems: PersonLinks["raci"] = [];
  for (const r of raci) {
    const def = WORK_ITEMS[r.work_item_type];
    const row = def ? targets.get(`${def.table}:${Number(r.work_item_id)}`) : undefined;
    if (def && !row) continue; // target archived or gone
    const stableId = row && def ? def.stableId(row) ?? null : null;
    raciItems.push({
      linkId: Number(r.id),
      targetId: Number(r.work_item_id),
      role: r.role,
      workItemType: r.work_item_type === "data_mapping" ? "mapping" : r.work_item_type,
      stableId,
      label: short((row && def ? def.label(row) : "") || stableId || `${r.work_item_type} #${Number(r.work_item_id)}`),
      tab: row && def ? def.tab(row) : "raci",
    });
  }

  return {
    projectRoles: roles.map((r) => ({ linkId: Number(r.id), role: r.role, notes: r.notes ?? null })),
    systems: systems.map((r) => ({
      linkId: Number(r.id), targetId: Number(r.system_id), stableId: r.stable_id ?? null,
      label: short(r.name), tab: open("systems", r.system_id), responsibility: r.responsibility,
    })),
    connections: connections.map((r) => ({
      linkId: Number(r.id), targetId: Number(r.connection_id), stableId: r.stable_id ?? null,
      label: short(r.name || arrow(r.source_host, r.dest_host)), tab: open("connections", r.connection_id),
      responsibility: r.responsibility, side: r.side,
    })),
    raci: raciItems,
  };
}

export const personLinkRoutes = new Elysia({ name: "person-links" })
  .use(authPlugin())
  .get("/projects/:projectId/people/:id/links", async ({ params, actor }) => {
    // 404 for a project the actor can't see, and for a person that is neither
    // owned by the project nor a (current or former) central member of it.
    await requireProjectRead(actor, params.projectId);
    if (!(await personOnProject(rawPool, params.projectId, params.id))) throw new NotFoundError(`person #${params.id} not found`);
    return loadPersonLinks(params.projectId, params.id);
  }, {
    params: t.Object({ projectId: t.Numeric(), id: t.Numeric() }),
    detail: { tags: ["people"], summary: "Everything a person is linked to: project roles, systems, connections, RACI" },
  });
