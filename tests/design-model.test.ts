// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Pure unit tests of the design export model (issue 8): buildDocument() on a
// hand-made Design, no database.
import { describe, test, expect } from "bun:test";
import type { Design } from "../src/api/export/load.ts";
import { buildDocument, enumLabel, fmtDate, NONE, yesNo } from "../src/api/export/model.ts";
import type { Block } from "../src/api/export/types.ts";

const SECTIONS = [
  "Overview", "People & RACI", "Systems & endpoints", "Connections & network", "Credentials", "Data mappings",
  "Systems of record", "Flows", "Firewall rules", "Requirements, rules & policies",
  "Risks, assumptions & open questions", "Glossary",
];

function emptyDesign(): Design {
  return {
    project: { stable_id: "PROJ-01", name: "Acme CRM", status: "draft", lock_level: null, client_name: null },
    roleLabels: {},
    environments: [], people: [], projectRoles: [], raci: [],
    systems: [], systemPeople: [], endpoints: [], endpointOverlays: [],
    connections: [], connectionOverlays: [], connectionPeople: [], connectivity: [],
    pathIntermediaries: [], pathTargets: [], credentials: [], credentialOverlays: [],
    mappings: [], fieldRules: [], systemsOfRecord: [],
    flows: [], flowConnections: [], flowMappings: [], flowDependencies: [],
    firewallRules: [], firewallConnections: [], firewallFlows: [], firewallOverlays: [],
    functionalReqs: [], nonFunctionalReqs: [], businessRules: [], errorPolicy: null,
    openQuestions: [], assumptions: [], risks: [], glossary: [],
  };
}

// Ids are large, distinctive numbers so a leak is easy to spot.
function fullDesign(): Design {
  const d = emptyDesign();
  d.project = {
    stable_id: "PROJ-01", name: "Acme CRM", status: "in_review", lock_level: "admin",
    locked_UTC: new Date("2026-03-04T05:06:07.123Z"), lock_reason: "Freeze", locked_by_name: "Admin",
    client_code: "ACME", client_name: "Acme Corp", problem_statement: "Data is out of sync.",
    created_at_UTC: "2026-01-02 03:04:05.000000", updated_at_UTC: new Date("2026-02-03T04:05:06Z"),
  };
  d.roleLabels = { custom_role: "Custom role" };
  d.environments = [{ id: 770001, code: "PROD", name: "Production", ordinal: 1, notes: null }];
  d.people = [{ id: 770011, scope_type: "client", full_name: "Ann Smith", email: "ann@x.test", org: "Acme" }];
  d.projectRoles = [{ person_id: 770011, role: "custom_role", notes: null }, { person_id: 770011, role: "sponsor", notes: null }];
  d.systems = [{ id: 770021, stable_id: "SYS-A", name: "CRM", role: "source", hosting: "saas", sandbox_available: 1 }];
  d.systemPeople = [{ system_id: 770021, person_id: 770011, responsibility: "backup_sme", notes: null }];
  d.endpoints = [
    { id: 770031, system_id: 770021, stable_id_dotted: "SYS-A.E1", name: "Customers", mechanism: "rest", delta_supported: 0 },
    { id: 770032, system_id: 770021, stable_id_dotted: "SYS-A.E2", name: "Hook", mechanism: "webhook", delta_supported: 0 },
  ];
  d.endpointOverlays = [{ endpoint_id: 770031, environment_id: 770001, base_url: "https://prod.example", notes: null }];
  d.connections = [{ id: 770041, stable_id: "CONN-01", name: "CRM to ERP", source_endpoint_id: 770031, dest_endpoint_id: 770032,
    protocol: "https", direction: "outbound", ports: "443" }];
  d.raci = [{ work_item_type: "system", work_item_id: 770021, role: "A", person_id: 770011, notes: null }];
  d.mappings = [{ id: 770051, stable_id: "MAP-01", entity: "Customer", source_endpoint_id: 770031, target_endpoint_id: 770032,
    direction: "one_way", unique_key_strategy: "source_field", unmapped_field_policy: "ignore" }];
  d.fieldRules = [{ mapping_id: 770051, ordinal: 1, source_field: "name", target_field: "full_name", transform: "trim", required: 1 }];
  d.flows = [{ id: 770061, stable_id: "FLOW-01", name: "Sync", direction: "a_to_b", trigger_type: "schedule",
    operation_types: "create,update", verified_working_at_UTC: new Date("2026-05-06T07:08:09Z") }];
  d.flowConnections = [{ flow_id: 770061, connection_id: 770041, ordinal: 1 }];
  d.flowMappings = [{ flow_id: 770061, mapping_id: 770051, ordinal: 2 }];
  d.systemsOfRecord = [{ entity: "Customer", system_id: 770021, conflict_policy: "source_wins", notes: null }];
  d.glossary = [{ term: "SoR", definition: "System of record" }];
  return d;
}

const headings = (blocks: Block[], level: 1 | 2 | 3) =>
  blocks.filter((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading" && b.level === level).map((b) => b.text);

/** Every piece of visible text in the document. */
function allText(blocks: Block[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === "heading" || b.kind === "paragraph") out.push(b.text);
    else if (b.kind === "fields") for (const r of b.rows) out.push(r.label, r.value ?? "");
    else { out.push(...b.columns); for (const row of b.rows) for (const c of row) out.push(c ?? ""); }
  }
  return out;
}

/** The fields block right after the level-3 heading `title`. */
function fieldsOf(blocks: Block[], title: string): Record<string, string | null> {
  const i = blocks.findIndex((b) => b.kind === "heading" && b.level === 3 && b.text === title);
  const f = blocks[i + 1];
  if (!f || f.kind !== "fields") throw new Error(`no fields after ${title}`);
  return Object.fromEntries(f.rows.map((r) => [r.label, r.value]));
}

describe("buildDocument", () => {
  test("sections in order; empty sections say None recorded.", () => {
    const doc = buildDocument(emptyDesign(), new Date("2026-11-22T10:11:12Z"));
    expect(headings(doc.blocks, 1)).toEqual(SECTIONS);
    // Every level-1 section of an empty project has at least one "None recorded." before the next section.
    let i = 0;
    for (const name of SECTIONS) {
      const start = doc.blocks.findIndex((b, j) => j >= i && b.kind === "heading" && b.level === 1 && b.text === name);
      const next = doc.blocks.findIndex((b, j) => j > start && b.kind === "heading" && b.level === 1);
      const body = doc.blocks.slice(start + 1, next < 0 ? undefined : next);
      if (name !== "Overview") expect(body.some((b) => b.kind === "paragraph" && b.text === NONE)).toBe(true);
      i = start + 1;
    }
    expect(doc.title).toBe("PROJ-01 Acme CRM");
    expect(doc.headerText).toBe("PROJ-01 · Acme CRM");
    expect(doc.subtitle).toEqual(["Status: Draft · Unlocked", "Exported 2026-11-22 10:11:12 UTC"]);
  });

  test("full design keeps the section order and lists records", () => {
    const doc = buildDocument(fullDesign(), new Date("2026-11-22T10:11:12Z"));
    expect(headings(doc.blocks, 1)).toEqual(SECTIONS);
    const h3 = headings(doc.blocks, 3);
    for (const t of ["SYS-A – CRM", "SYS-A.E1 – Customers", "CONN-01 – CRM to ERP", "MAP-01 – Customer", "FLOW-01 – Sync"]) {
      expect(h3).toContain(t);
    }
    expect(doc.subtitle[0]).toBe("Client: ACME – Acme Corp");
    expect(doc.subtitle[1]).toBe("Status: In review · Locked (admin)");
  });

  test("foreign keys resolve to readable labels", () => {
    const doc = buildDocument(fullDesign());
    const conn = fieldsOf(doc.blocks, "CONN-01 – CRM to ERP");
    expect(conn["Source endpoint"]).toBe("SYS-A.E1 – Customers");
    expect(conn["Destination endpoint"]).toBe("SYS-A.E2 – Hook");
    expect(conn.Protocol).toBe("HTTPS");
    const text = allText(doc.blocks);
    expect(text).toContain("System: SYS-A – CRM");   // RACI work item
    expect(text).toContain("Accountable");
    expect(text).toContain("Ann Smith");
    expect(text).toContain("Custom role\nSponsor");  // person_role_option label + built-in role label, one row
    expect(text).toContain("Backup SME");
    expect(text).toContain("Production");            // environment name in an overlay
    expect(text).toContain("CONN-01 – CRM to ERP");  // flow link
    const sor = doc.blocks.find((b) => b.kind === "table" && b.columns[0] === "Entity");
    expect(sor && sor.kind === "table" ? sor.rows[0] : null).toEqual(["Customer", "SYS-A – CRM", "Source wins", null]);
  });

  test("dates, booleans and enums are formatted", () => {
    const doc = buildDocument(fullDesign());
    const ov = fieldsOf(doc.blocks, "SYS-A – CRM");
    expect(ov["Sandbox available"]).toBe("Yes");
    expect(ov.Hosting).toBe("SaaS");
    const overview = doc.blocks.find((b) => b.kind === "fields");
    const f: Record<string, string | null> =
      overview && overview.kind === "fields" ? Object.fromEntries(overview.rows.map((r) => [r.label, r.value])) : {};
    expect(f["Locked at"]).toBe("2026-03-04 05:06:07 UTC");
    expect(f.Created).toBe("2026-01-02 03:04:05 UTC");
    expect(f["Last updated"]).toBe("2026-02-03 04:05:06 UTC");
    expect(f["Lock reason"]).toBe("Freeze");
    const flow = fieldsOf(doc.blocks, "FLOW-01 – Sync");
    expect(flow["Verified working"]).toBe("2026-05-06 07:08:09 UTC");
    expect(flow.Direction).toBe("A → B");
    expect(flow["Endpoint A"]).toBeNull();
    expect(flow["Endpoint B"]).toBeNull();
    expect(flow.Operations).toBe("create, update");
    expect(flow["Trigger endpoint"]).toBeNull();
    expect(fmtDate(null)).toBeNull();
    expect(fmtDate("2026-07-08")).toBe("2026-07-08 00:00:00 UTC");
    expect(fmtDate("2026-07-08T09:10:11.500+02:00")).toBe("2026-07-08 07:10:11 UTC");
    expect(yesNo(0)).toBe("No");
    expect(enumLabel("on_prem")).toBe("On prem");
    expect(enumLabel("")).toBeNull();
  });

  test("a flow names its endpoints A and B in the direction", () => {
    const d = fullDesign();
    d.flows = [
      { id: 770061, stable_id: "FLOW-01", name: "Sync", direction: "a_to_b", trigger_type: "schedule",
        endpoint_a_id: 770031, endpoint_b_id: 770032 },
      { id: 770062, stable_id: "FLOW-02", name: "Back", direction: "b_to_a", trigger_type: "on_demand",
        endpoint_a_id: 770031, endpoint_b_id: 770032 },
      { id: 770063, stable_id: "FLOW-03", name: "Both", direction: "bidirectional", trigger_type: "on_demand",
        endpoint_a_id: 770031, endpoint_b_id: null },
    ];
    const doc = buildDocument(d);
    const f1 = fieldsOf(doc.blocks, "FLOW-01 – Sync");
    expect(f1["Endpoint A"]).toBe("SYS-A.E1 – Customers");
    expect(f1["Endpoint B"]).toBe("SYS-A.E2 – Hook");
    expect(f1.Direction).toBe("A → B (SYS-A.E1 – Customers → SYS-A.E2 – Hook)");
    expect(fieldsOf(doc.blocks, "FLOW-02 – Back").Direction).toBe("B → A (SYS-A.E2 – Hook → SYS-A.E1 – Customers)");
    expect(fieldsOf(doc.blocks, "FLOW-03 – Both").Direction).toBe("A ↔ B (both ways)");
  });

  test("people are sorted by name and a person's project roles share one row", () => {
    const d = fullDesign();
    d.people = [
      { id: 770012, scope_type: "project", full_name: "zoe Brown" },
      { id: 770011, scope_type: "client", full_name: "Ann Smith" },
      { id: 770013, scope_type: "global", full_name: "Mark Jones" },
    ];
    d.projectRoles = [
      { person_id: 770012, role: "sponsor", notes: null },
      { person_id: 770011, role: "custom_role", notes: "Part time" },
      { person_id: 770013, role: "sponsor", notes: null },
      { person_id: 770011, role: "sponsor", notes: null },
    ];
    const doc = buildDocument(d);
    const tableAfter = (title: string) => {
      const i = doc.blocks.findIndex((b) => b.kind === "heading" && b.level === 2 && b.text === title);
      const b = doc.blocks[i + 1];
      if (!b || b.kind !== "table") throw new Error(`no table after ${title}`);
      return b;
    };
    expect(tableAfter("People").rows.map((r) => r[0])).toEqual(["Ann Smith", "Mark Jones", "zoe Brown"]);
    const roles = tableAfter("Project roles");
    expect(roles.columns).toEqual(["Person", "Roles", "Notes"]);
    expect(roles.rows).toEqual([
      ["Ann Smith", "Custom role\nSponsor", "Custom role: Part time"],
      ["Mark Jones", "Sponsor", null],
      ["zoe Brown", "Sponsor", null],
    ]);
  });

  test("RACI assignments list every project person, also those without a RACI role", () => {
    const raciTable = (doc: ReturnType<typeof buildDocument>) => {
      const i = doc.blocks.findIndex((b) => b.kind === "heading" && b.level === 2 && b.text === "RACI assignments");
      return doc.blocks[i + 1];
    };
    const d = fullDesign();
    d.people = [
      { id: 770012, scope_type: "project", full_name: "zoe Brown" },
      { id: 770011, scope_type: "client", full_name: "Ann Smith" },
      { id: 770013, scope_type: "global", full_name: "Mark Jones" },
    ];
    const t = raciTable(buildDocument(d));
    if (!t || t.kind !== "table") throw new Error("no RACI table");
    expect(t.columns).toEqual(["Work item", "Role", "Person", "Notes"]);
    expect(t.rows).toEqual([
      ["System: SYS-A – CRM", "Accountable", "Ann Smith", null],
      ["(none)", "No RACI role", "Mark Jones", null],
      ["(none)", "No RACI role", "zoe Brown", null],
    ]);

    // People but no assignments at all: a table of everyone, not "None recorded."
    d.raci = [];
    const t2 = raciTable(buildDocument(d));
    if (!t2 || t2.kind !== "table") throw new Error("no RACI table");
    expect(t2.rows.map((r) => [r[1], r[2]])).toEqual([
      ["No RACI role", "Ann Smith"], ["No RACI role", "Mark Jones"], ["No RACI role", "zoe Brown"],
    ]);
  });

  test("no internal numeric ids leak into the document", () => {
    const doc = buildDocument(fullDesign());
    const leaked = allText(doc.blocks).filter((t) => /77\d{4}/.test(t));
    expect(leaked).toEqual([]);
  });
});
