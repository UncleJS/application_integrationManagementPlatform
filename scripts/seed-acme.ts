#!/usr/bin/env bun
// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { ImpClient } from "../src/seed/client.ts";

// Shape of a created row as returned by the API (only the fields used here).
interface Created { id: number; stable_id?: string; [k: string]: unknown }

// Seeds the sample "ACME Sync" project by calling the public REST API only.
// Idempotent-ish: re-running creates a new project, which is fine for demo.
// In tests we wipe the DB first.
//
// --backfill: create nothing; fill the demo hostnames/IPs into ACME projects
// seeded before migration 0007 (only empty fields, or hosts still holding an
// old seed value). Safe to re-run.

const USAGE = `Usage: bun run scripts/seed-acme.ts [--backfill]
  (no args)    create a new "ACME Sync <timestamp>" sample project
  --backfill   fill demo hostnames/IPs into existing ACME Sync projects
  -h, --help   show this help`;
const ARGS = process.argv.slice(2);
if (ARGS.includes("-h") || ARGS.includes("--help")) { console.log(USAGE); process.exit(0); }
const unknownArg = ARGS.find((a) => a !== "--backfill");
if (unknownArg) { console.error(`[seed] unknown option: ${unknownArg}\n${USAGE}`); process.exit(2); }
const BACKFILL = ARGS.includes("--backfill");

const BASE = process.env.IMP_PUBLIC_API_BASE_URL ?? "http://localhost:28601";
const EMAIL = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL ?? "admin@example.com";
const PASS = process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD;
if (!PASS) {
  console.error("[seed] IMP_BOOTSTRAP_ADMIN_PASSWORD must be set (no default password)");
  process.exit(1);
}
const CRM_URL = process.env.IMP_STUB_CRM_URL ?? "http://localhost:28602";
const BILLING_URL = process.env.IMP_STUB_BILLING_URL ?? "http://localhost:28603";

// Documented network addresses (RFC 1123 hostnames, private IPs). They describe
// the systems for the network docs only; the engine calls baseUrl, not these.
const CRM_HOST = "crm.acme.internal";
const CRM_IP = "10.20.1.10";
const BILLING_HOST = "billing.acme.internal";
const BILLING_IP = "10.20.2.10";
const NOTIFY_HOST = "notifier.acme.internal";
const NOTIFY_IP = "10.20.3.10";

const CRM = { host: CRM_HOST, ip: CRM_IP };
const BILLING = { host: BILLING_HOST, ip: BILLING_IP };
const NOTIFY = { host: NOTIFY_HOST, ip: NOTIFY_IP };

// Seeded system name → address (used by create and --backfill).
const SYSTEM_ADDR: Record<string, { host: string; ip: string }> = {
  "ACME CRM": CRM, "ACME Billing": BILLING, "ACME Notifier": NOTIFY,
};
type Side = { host: string; ip: string };
const connAddr = (src: Side, dst: Side) => ({ sourceHost: src.host, sourceIp: src.ip, destHost: dst.host, destIp: dst.ip });
// Seeded connection name → source/dest address.
const CONN_ADDR: Record<string, ReturnType<typeof connAddr>> = {
  "CRM → Billing customers": connAddr(CRM, BILLING),
  "Billing → CRM order webhook": connAddr(BILLING, CRM),
  "CRM → Notifier orders": connAddr(CRM, NOTIFY),
};
// Host values written by seeds before 0007; safe to replace.
const OLD_SEED_HOSTS = new Set(["localhost", "nonexistent.acme.test", new URL(CRM_URL).hostname, new URL(BILLING_URL).hostname]);

const blank = (v: unknown) => v == null || v === "";

async function backfill(c: ImpClient): Promise<void> {
  const projects = await c.get<Created[]>("/api/v1/projects?limit=1000");
  const acme = projects.filter((p) => String(p.name ?? "").startsWith("ACME Sync "));
  if (acme.length === 0) { console.log("[seed] backfill: no ACME Sync projects found"); return; }
  let total = 0;
  for (const p of acme) {
    let nSys = 0, nConn = 0;
    try {
      const systems = await c.get<Created[]>(`/api/v1/projects/${p.id}/systems?limit=1000`);
      for (const s of systems) {
        const a = SYSTEM_ADDR[String(s.name)];
        if (!a) continue;
        const patch: Record<string, string> = {};
        if (blank(s.hostname)) patch.hostname = a.host;
        if (blank(s.ip_address)) patch.ipAddress = a.ip;
        if (Object.keys(patch).length === 0) continue;
        await c.patch(`/api/v1/systems/${s.id}`, patch);
        nSys++;
      }
      const conns = await c.get<Created[]>(`/api/v1/projects/${p.id}/connections?limit=1000`);
      for (const cn of conns) {
        const a = CONN_ADDR[String(cn.name)];
        if (!a) continue;
        const patch: Record<string, string> = {};
        const hostStale = (v: unknown) => blank(v) || OLD_SEED_HOSTS.has(String(v));
        if (hostStale(cn.source_host) && cn.source_host !== a.sourceHost) patch.sourceHost = a.sourceHost;
        if (hostStale(cn.dest_host) && cn.dest_host !== a.destHost) patch.destHost = a.destHost;
        if (blank(cn.source_ip)) patch.sourceIp = a.sourceIp;
        if (blank(cn.dest_ip)) patch.destIp = a.destIp;
        if (Object.keys(patch).length === 0) continue;
        await c.patch(`/api/v1/connections/${cn.id}`, patch);
        nConn++;
      }
    } catch (e) {
      console.warn(`[seed] backfill: project #${p.id} (${p.stable_id}) skipped after ${nSys} systems, ${nConn} connections: ${(e as Error).message}`);
      continue;
    }
    total += nSys + nConn;
    console.log(`[seed] backfill: project #${p.id} (${p.stable_id}) — ${nSys} systems, ${nConn} connections updated`);
  }
  console.log(`[seed] backfill done: ${total} rows updated`);
}

async function main(): Promise<void> {
  const c = new ImpClient(BASE);
  await c.login(EMAIL, PASS!);
  if (BACKFILL) { await backfill(c); return; }

  // Client "ACME" (find or create) with a sample read-only group on it.
  const clients = await c.get<Created[]>("/api/v1/clients?includeArchived=true");
  let client = clients.find((x) => x.code === "ACME");
  if (!client) {
    client = await c.post<Created>("/api/v1/clients", {
      code: "ACME", name: "ACME Corp", description: "Sample client for the ACME CRM → Billing integration.",
    });
    console.log(`[seed] created client #${client.id} (ACME)`);
  } else if (client.archived_at_UTC != null) {
    await c.post(`/api/v1/clients/${client.id}/restore`);
  }
  const groups = await c.get<Created[]>(`/api/v1/admin/groups?q=${encodeURIComponent("ACME viewers")}`);
  let group = groups.find((g) => g.name === "ACME viewers");
  if (!group) {
    group = await c.post<Created>("/api/v1/admin/groups", {
      name: "ACME viewers", description: "Read-only access to every ACME project.",
    });
    console.log(`[seed] created group #${group.id} (ACME viewers)`);
  }
  const clientRoles = await c.get<Created[]>(`/api/v1/clients/${client.id}/roles`);
  if (!clientRoles.some((r) => r.group_id === group!.id)) {
    await c.post(`/api/v1/clients/${client.id}/roles`, { principalType: "group", groupId: group.id, role: "viewer" });
  }

  // A client-wide person role option (inherited by every ACME project).
  const clientRoleOptions = await c.get<Created[]>(`/api/v1/clients/${client.id}/person-role-options`);
  if (!clientRoleOptions.some((o) => o.code === "change_manager" && o.archived_at_UTC == null)) {
    const archived = clientRoleOptions.find((o) => o.code === "change_manager");
    if (archived) await c.post(`/api/v1/clients/${client.id}/person-role-options/${archived.id}/restore`);
    else await c.post(`/api/v1/clients/${client.id}/person-role-options`, { code: "change_manager", label: "Change manager" });
  }

  const project = await c.post<Created>("/api/v1/projects", {
    clientId: client.id,
    name: `ACME Sync ${Date.now()}`,
    status: "draft",
    problemStatement: "Customers in CRM are not synced to Billing; finance manually re-keys.",
    desiredOutcome: "Nightly idempotent sync from CRM → Billing; webhook for new orders.",
    scope: "Customer master + Order events between CRM and Billing.",
    outOfScope: "Anything to do with the marketing system.",
  });

  const projId = project.id as number;
  console.log(`[seed] created project #${projId} (${project.stable_id})`);

  // People
  const people: { fullName: string; role: string; id: number }[] = [];
  for (const p of [
    { fullName: "Ada Sponsor", role: "sponsor", email: "ada.sponsor@acme.test", phone: "+27 21 555 0101", org: "ACME", notes: "Funds the program; ultimate sign-off." },
    { fullName: "Bob Lead",    role: "lead_engineer", email: "bob@acme.test", phone: "+27 21 555 0102", org: "ACME", notes: "End-to-end technical owner." },
    { fullName: "Cara CRM SME", role: "system_sme",   email: "cara@acme.test", org: "ACME", notes: "Owns the CRM side." },
    { fullName: "Dan Billing SME", role: "system_sme", email: "dan@acme.test", phone: "+27 21 555 0104", org: "ACME", notes: "Owns the Billing side." },
    { fullName: "Eve Net Eng", role: "firewall_engineer", email: "eve@acme.test", phone: "+27 21 555 0105", org: "ACME", notes: "Approves FW changes." },
    { fullName: "Frank Sec",   role: "security_approver", email: "frank@acme.test", phone: "+27 21 555 0106", org: "ACME", notes: "Security sign-off." },
  ]) {
    const created = await c.post<Created>(`/api/v1/projects/${projId}/people`, {
      fullName: p.fullName, email: p.email, phone: p.phone, org: p.org, notes: p.notes,
    });
    people.push({ ...p, id: created.id as number });
  }
  console.log(`[seed] created ${people.length} people`);

  // A role option of this project only, next to the built-ins and the
  // client's change_manager.
  await c.post(`/api/v1/projects/${projId}/person-role-options`, { code: "cutover_lead", label: "Cutover lead" });

  // Project-level role bindings. The role must be in the project's allowed
  // list: built-ins + client options + project options.
  for (const p of people) {
    await c.post(`/api/v1/projects/${projId}/project-people`, { personId: p.id, role: p.role });
  }
  const byName = (n: string) => people.find((p) => p.fullName === n)!.id;
  await c.post(`/api/v1/projects/${projId}/project-people`, { personId: byName("Bob Lead"), role: "cutover_lead" });
  await c.post(`/api/v1/projects/${projId}/project-people`, { personId: byName("Frank Sec"), role: "change_manager" });

  // Systems
  const sysCRM = await c.post<Created>(`/api/v1/projects/${projId}/systems`, {
    name: "ACME CRM", role: "source",
    vendor: "ACME Inc.", product: "ACME CRM", version: "2026.5",
    hosting: "saas", authMethod: "api_key",
    baseUrl: CRM_URL, apiDocUrl: "https://acme.test/crm/docs",
    hostname: SYSTEM_ADDR["ACME CRM"]!.host, ipAddress: SYSTEM_ADDR["ACME CRM"]!.ip,
    rateLimitNotes: "60 req/min per token", sandboxAvailable: true,
    sorFor: "Customer",
    notes: "System of record for customer master data.",
  });
  const sysBILL = await c.post<Created>(`/api/v1/projects/${projId}/systems`, {
    name: "ACME Billing", role: "target",
    vendor: "ACME Inc.", product: "ACME Billing", version: "2026.4",
    hosting: "saas", authMethod: "api_key",
    baseUrl: BILLING_URL,
    hostname: SYSTEM_ADDR["ACME Billing"]!.host, ipAddress: SYSTEM_ADDR["ACME Billing"]!.ip,
    sorFor: "Invoice",
    notes: "Receives customer + order events.",
  });
  const sysNOTIFY = await c.post<Created>(`/api/v1/projects/${projId}/systems`, {
    name: "ACME Notifier", role: "target",
    vendor: "ACME Inc.", product: "ACME Notifier", version: "2026.1",
    hosting: "saas", authMethod: "api_key",
    baseUrl: "http://nonexistent.acme.test",  // deliberately broken for the failing flow
    hostname: SYSTEM_ADDR["ACME Notifier"]!.host, ipAddress: SYSTEM_ADDR["ACME Notifier"]!.ip,
    notes: "Sends notifications; intentionally unreachable in this seed to demonstrate dead-letter.",
  });
  console.log(`[seed] systems: ${sysCRM.stable_id} ${sysBILL.stable_id} ${sysNOTIFY.stable_id}`);

  // Per-system people: a manager, an SME and a backup SME per system.
  const person = (name: string) => people.find((p) => p.fullName.startsWith(name))!.id;
  for (const [systemId, pid, resp, notes] of [
    [sysCRM.id, person("Bob"), "manager", "Owns the CRM integration."],
    [sysCRM.id, person("Cara"), "sme", "Per-system technical SME."],
    [sysCRM.id, person("Dan"), "backup_sme", "Covers for Cara."],
    [sysBILL.id, person("Bob"), "manager", "Owns the Billing integration."],
    [sysBILL.id, person("Dan"), "sme", "Per-system technical SME."],
    [sysBILL.id, person("Cara"), "backup_sme", "Covers for Dan."],
  ] as const) {
    await c.post(`/api/v1/systems/${systemId}/people`, { personId: pid, responsibility: resp, notes });
  }

  // Endpoints
  const epCRMcustomers = await c.post<Created>(`/api/v1/systems/${sysCRM.id}/endpoints`, {
    name: "List customers", mechanism: "rest", operation: "GET", pathOrResource: "/customers",
    paginationModel: "none", deltaSupported: false,
  });
  const epCRMorderWebhook = await c.post<Created>(`/api/v1/systems/${sysCRM.id}/endpoints`, {
    name: "Order webhook in", mechanism: "webhook", operation: "SUBSCRIBE", pathOrResource: "/webhooks/orders",
    idempotencyKeyJsonpath: "$.id",
    webhookSecretEnvVar: "IMP_WEBHOOK_SHARED_SECRET",
    notes: "Receives order-created webhooks from Billing.",
  });
  const epBILLcustomers = await c.post<Created>(`/api/v1/systems/${sysBILL.id}/endpoints`, {
    name: "Upsert customer", mechanism: "rest", operation: "POST", pathOrResource: "/customers",
  });
  const epBILLorders = await c.post<Created>(`/api/v1/systems/${sysBILL.id}/endpoints`, {
    name: "Upsert order", mechanism: "rest", operation: "POST", pathOrResource: "/orders",
  });
  const epNOTIFYorders = await c.post<Created>(`/api/v1/systems/${sysNOTIFY.id}/endpoints`, {
    name: "Notify order", mechanism: "rest", operation: "POST", pathOrResource: "/orders",
  });
  console.log(`[seed] endpoints created`);

  // Connections
  const connCRMtoBILL = await c.post<Created>(`/api/v1/projects/${projId}/connections`, {
    name: "CRM → Billing customers",
    sourceEndpointId: epCRMcustomers.id, destEndpointId: epBILLcustomers.id,
    ...CONN_ADDR["CRM → Billing customers"],
    ports: "28603", protocol: "https", direction: "outbound",
    notes: "Used by FLOW-01 (nightly Customer sync).",
  });
  const connBILLtoCRM = await c.post<Created>(`/api/v1/projects/${projId}/connections`, {
    name: "Billing → CRM order webhook",
    sourceEndpointId: epBILLorders.id, destEndpointId: epCRMorderWebhook.id,
    ...CONN_ADDR["Billing → CRM order webhook"],
    ports: "28601", protocol: "https", direction: "inbound",
    notes: "Inbound webhook into IMP, then forwarded to CRM. Demonstrates inbound direction.",
  });
  const connCRMtoNOTIFY = await c.post<Created>(`/api/v1/projects/${projId}/connections`, {
    name: "CRM → Notifier orders",
    sourceEndpointId: epCRMcustomers.id, destEndpointId: epNOTIFYorders.id,
    ...CONN_ADDR["CRM → Notifier orders"],
    ports: "443", protocol: "https", direction: "outbound",
    notes: "Used by FLOW-03 (intentionally failing).",
  });

  // Attach people to connections
  await c.post(`/api/v1/connections/${connCRMtoBILL.id}/people`, {
    personId: people.find((p) => p.fullName.includes("Eve"))!.id,
    responsibility: "firewall_engineer", side: "network", notes: "Owns the egress allow-list.",
  });
  await c.post(`/api/v1/connections/${connCRMtoBILL.id}/people`, {
    personId: people.find((p) => p.fullName.includes("Frank"))!.id,
    responsibility: "security_approver", side: "both", notes: "Approves cross-system change.",
  });
  await c.post(`/api/v1/connections/${connCRMtoBILL.id}/people`, {
    personId: people.find((p) => p.fullName.includes("Cara"))!.id,
    responsibility: "source_sme", side: "source", notes: "Owns the CRM endpoint.",
  });
  await c.post(`/api/v1/connections/${connCRMtoBILL.id}/people`, {
    personId: people.find((p) => p.fullName.includes("Dan"))!.id,
    responsibility: "destination_sme", side: "destination", notes: "Owns the Billing endpoint.",
  });

  // Credential locations (env var names only, never values)
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    connectionId: connCRMtoBILL.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_A_API_KEY", envVarName: "IMP_SYS_A_API_KEY",
    rotationCadence: "90 days", notes: "CRM API key (source).",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    connectionId: connCRMtoBILL.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_B_API_KEY", envVarName: "IMP_SYS_B_API_KEY",
    rotationCadence: "90 days", notes: "Billing API key (target).",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    connectionId: connBILLtoCRM.id, secretType: "shared_secret",
    // Inbound webhook secret: verified by the API via endpoint.webhook_secret_env_var,
    // never read by the outbound engine, so no env_var_name (which must be IMP_SYS_*).
    storeLocation: "env:IMP_WEBHOOK_SHARED_SECRET",
  });

  // Per-endpoint env vars used by the engine's resolveCredentialForConnection
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epCRMcustomers.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_A_API_KEY", envVarName: "IMP_SYS_A_API_KEY",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epBILLcustomers.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_B_API_KEY", envVarName: "IMP_SYS_B_API_KEY",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epBILLorders.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_B_API_KEY", envVarName: "IMP_SYS_B_API_KEY",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epCRMorderWebhook.id, secretType: "shared_secret",
    // Inbound webhook secret: verified by the API via endpoint.webhook_secret_env_var,
    // never read by the outbound engine, so no env_var_name (which must be IMP_SYS_*).
    storeLocation: "env:IMP_WEBHOOK_SHARED_SECRET",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epNOTIFYorders.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_C_API_KEY", envVarName: "IMP_SYS_C_API_KEY",
  });

  // Firewall rule
  const fw01 = await c.post<Created>(`/api/v1/projects/${projId}/firewall-rules`, {
    sourceHost: CRM_HOST, destHost: BILLING_HOST,
    ports: "28603", protocol: "tcp", device: "edge-fw-01", status: "verified",
    notes: "Allow egress CRM → Billing.",
  });
  await c.post(`/api/v1/firewall-rules/${fw01.id}/connections`, { connectionId: connCRMtoBILL.id });

  // SoR
  await c.post(`/api/v1/projects/${projId}/sor-entries`, {
    entity: "Customer", systemId: sysCRM.id, conflictPolicy: "source_wins",
    notes: "CRM is the canonical source of customer master data.",
  });
  await c.post(`/api/v1/projects/${projId}/sor-entries`, {
    entity: "Order", systemId: sysBILL.id, conflictPolicy: "source_wins",
    notes: "Billing is the canonical source for orders; CRM mirrors them.",
  });

  // Mapping (Customer)
  const mapCustomer = await c.post<Created>(`/api/v1/projects/${projId}/mappings`, {
    entity: "Customer",
    sourceEndpointId: epCRMcustomers.id, targetEndpointId: epBILLcustomers.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    unmappedFieldPolicy: "ignore",
    enumLookupsJson: { status: { A: "active", I: "inactive" } },
    notes: "Customer master data CRM → Billing.",
  });
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy", required: true },
    { ordinal: 2, sourceField: "email", targetField: "email", transform: "trim" },
    { ordinal: 3, sourceField: "fullName", targetField: "fullName", transform: "trim" },
    { ordinal: 4, sourceField: "status", targetField: "status", transform: "enum_lookup",
      transformArgs: { table: "status" }, defaultIfEmpty: "active" },
  ]) {
    await c.post(`/api/v1/mappings/${mapCustomer.id}/field-rules`, fr);
  }

  // Mapping for FLOW-02 (Order webhook): payload key is `id`; payload field renames
  const epCRMorderUpsert = await c.post<Created>(`/api/v1/systems/${sysCRM.id}/endpoints`, {
    name: "Upsert order", mechanism: "rest", operation: "POST", pathOrResource: "/orders",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epCRMorderUpsert.id, secretType: "api_key",
    storeLocation: "env:IMP_SYS_A_API_KEY", envVarName: "IMP_SYS_A_API_KEY",
  });
  const mapOrder = await c.post<Created>(`/api/v1/projects/${projId}/mappings`, {
    entity: "Order",
    sourceEndpointId: epCRMorderWebhook.id, targetEndpointId: epCRMorderUpsert.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    unmappedFieldPolicy: "ignore",
    notes: "Inbound order webhook → CRM order upsert.",
  });
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "id", transform: "copy", required: true },
    { ordinal: 2, sourceField: "customerId", targetField: "customerId", transform: "copy" },
    { ordinal: 3, sourceField: "total", targetField: "total", transform: "coerce", transformArgs: { type: "number" } },
    { ordinal: 4, sourceField: "currency", targetField: "currency", transform: "upper" },
    { ordinal: 5, sourceField: "status", targetField: "status", transform: "copy" },
  ]) {
    await c.post(`/api/v1/mappings/${mapOrder.id}/field-rules`, fr);
  }

  // Mapping for failing flow: writes to broken NOTIFY endpoint
  const mapNotify = await c.post<Created>(`/api/v1/projects/${projId}/mappings`, {
    entity: "Customer", sourceEndpointId: epCRMcustomers.id, targetEndpointId: epNOTIFYorders.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
  });
  await c.post(`/api/v1/mappings/${mapNotify.id}/field-rules`, {
    ordinal: 1, sourceField: "id", targetField: "id", transform: "copy", required: true,
  });

  // Flows
  const flow01 = await c.post<Created>(`/api/v1/projects/${projId}/flows`, {
    name: "Nightly Customer sync", direction: "a_to_b", triggerType: "schedule",
    triggerCron: "@daily", operationTypes: "upsert", deletePropagation: "none",
    expectedVolume: 1000, notes: "CRM Customer upsert into Billing.",
  });
  await c.post(`/api/v1/flows/${flow01.id}/mappings`, { id: mapCustomer.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow01.id}/connections`, { id: connCRMtoBILL.id, ordinal: 1 });
  await c.post(`/api/v1/firewall-rules/${fw01.id}/flows`, { flowId: flow01.id });

  const flow02 = await c.post<Created>(`/api/v1/projects/${projId}/flows`, {
    name: "Order webhook", direction: "b_to_a", triggerType: "webhook",
    triggerEndpointId: epCRMorderWebhook.id, operationTypes: "upsert",
    expectedVolume: 10, notes: "Order created in Billing → upsert into CRM.",
  });
  await c.post(`/api/v1/flows/${flow02.id}/mappings`, { id: mapOrder.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow02.id}/connections`, { id: connBILLtoCRM.id, ordinal: 1 });

  const flow03 = await c.post<Created>(`/api/v1/projects/${projId}/flows`, {
    name: "Notify customers (intentionally failing)", direction: "a_to_b", triggerType: "on_demand",
    operationTypes: "upsert", expectedVolume: 3,
    notes: "Targets an unreachable system to populate dead-letter for demo.",
  });
  await c.post(`/api/v1/flows/${flow03.id}/mappings`, { id: mapNotify.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow03.id}/connections`, { id: connCRMtoNOTIFY.id, ordinal: 1 });

  // RACI: Accountable on project, R/A/C/I on FLOW-01
  await c.post(`/api/v1/projects/${projId}/raci`, {
    workItemType: "project", workItemId: projId, role: "A",
    personId: people.find((p) => p.fullName.includes("Ada"))!.id, notes: "Accountable on the program.",
  });
  await c.post(`/api/v1/projects/${projId}/raci`, {
    workItemType: "flow", workItemId: flow01.id, role: "A",
    personId: people.find((p) => p.fullName.includes("Bob"))!.id,
  });
  await c.post(`/api/v1/projects/${projId}/raci`, {
    workItemType: "flow", workItemId: flow01.id, role: "R",
    personId: people.find((p) => p.fullName.includes("Cara"))!.id,
  });
  await c.post(`/api/v1/projects/${projId}/raci`, {
    workItemType: "flow", workItemId: flow01.id, role: "C",
    personId: people.find((p) => p.fullName.includes("Frank"))!.id,
  });

  // Central people: a global contact and an ACME client contact, shared by
  // this project and "ACME Data Platform" through memberships (no copies).
  const findOrCreate = async (listPath: string, fullName: string, body: Record<string, string>): Promise<number> => {
    const rows = await c.get<Created[]>(`${listPath}?includeArchived=true&q=${encodeURIComponent(fullName)}`);
    const hit = rows.find((r) => r.full_name === fullName);
    if (hit) {
      if (hit.archived_at_UTC != null) await c.post(`${listPath}/${hit.id}/restore`);
      return hit.id as number;
    }
    return (await c.post<Created>(listPath, { fullName, ...body })).id as number;
  };
  const vendorId = await findOrCreate("/api/v1/people", "Vera Vendor", {
    email: "vera@billing-vendor.example", org: "Billing Vendor Ltd", department: "Support",
  });
  const procurementId = await findOrCreate(`/api/v1/clients/${client.id}/people`, "Paul Procurement", {
    email: "paul.procurement@acme.example", org: "ACME Corp", department: "Procurement",
  });
  const projects = await c.get<Created[]>("/api/v1/projects?limit=1000");
  let platform = projects.find((p) => p.name === "ACME Data Platform" && p.client_id === client!.id);
  if (!platform) {
    platform = await c.post<Created>("/api/v1/projects", {
      clientId: client.id, name: "ACME Data Platform", status: "draft",
      problemStatement: "ACME reporting pulls from CRM and Billing by hand.",
    });
    console.log(`[seed] created project #${platform.id} (ACME Data Platform)`);
  }
  for (const pid of [projId, platform.id as number]) {
    for (const personId of [vendorId, procurementId]) {
      try {
        await c.post(`/api/v1/projects/${pid}/people/members`, { personId });
      } catch (e) {
        if (!String((e as Error).message).includes("→ 409")) throw e;   // already a member, or locked
      }
    }
  }
  await c.post(`/api/v1/projects/${projId}/raci`, {
    workItemType: "flow", workItemId: flow01.id, role: "I", personId: vendorId, notes: "Billing vendor support.",
  });
  await c.post(`/api/v1/systems/${sysNOTIFY.id}/people`, {
    personId: procurementId, responsibility: "manager", notes: "Owns the Notifier vendor contract.",
  });
  console.log(`[seed] central people: global #${vendorId}, client #${procurementId}, shared with #${platform.id}`);

  // Validate
  const validateReport = await c.post<{ status: string; counts: { errors: number; warnings: number } }>(`/api/v1/projects/${projId}/validate`);
  console.log(`[seed] validate: status=${validateReport.status} errors=${validateReport.counts.errors} warnings=${validateReport.counts.warnings}`);

  console.log(`[seed] ACME project ready: ${project.stable_id} #${projId}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
