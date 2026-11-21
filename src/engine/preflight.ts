// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import {
  CredentialResolutionError, resolveCredential, resolveCredentialForFlowEndpoint, resolveEndpointForEnv,
} from "./resolve.ts";
import { connectorFor } from "./connectors/registry.ts";

// Read-only walk: Flow → flow_connection → Connection → (source endpoint, dest
// endpoint) → systems → joined firewall rules (both fw↔conn and fw↔flow) →
// path intermediaries → credential locations (assert env var NAMES are set,
// never read values for output) → RACI for flow + each connection + each
// system. Returns a structured report.
//
// Every active mapping of the flow is checked (not only the first). The
// credential checked for each mapping endpoint is the SAME one a run uses
// (resolveCredentialForFlowEndpoint); per-connection credentialPresence uses
// resolveCredential({connectionId}). Only ^IMP_SYS_* env var names are read.
// Archived flows/mappings/endpoints/systems are rejected or skipped.

export interface PreflightConnectionReport {
  connectionStableId: string;
  direction: "outbound" | "inbound";
  sourceHost: string | null;
  sourceIp: string | null;
  destHost: string | null;
  destIp: string | null;
  ports: string | null;
  firewallRules: Array<{ stableId: string; status: string; ports: string | null }>;
  pathIntermediaries: Array<{ component: string; host: string | null }>;
  credentialPresence: { envVarName: string | null; present: boolean };
  people: Array<{ fullName: string; responsibility: string; side: string; notes: string | null }>;
}

export interface PreflightReport {
  status: "ok" | "warning" | "failed";
  projectId: number;
  flowId: number;
  flowStableId: string;
  environmentCode: string;
  checkedAt: string;
  sourceEndpointStableId: string;
  destEndpointStableId: string;
  sourceConnectorCheck: { mechanism: string; ok: boolean; detail?: string };
  destConnectorCheck: { mechanism: string; ok: boolean; detail?: string };
  connections: PreflightConnectionReport[];
  flowPeople: Array<{ role: "R" | "A" | "C" | "I"; fullName: string }>;
  // One entry per active mapping (additive; the source/dest fields above
  // describe the first mapping for backward compatibility).
  mappingChecks: PreflightMappingReport[];
  warnings: string[];
  errors: string[];
}

export interface PreflightMappingReport {
  mappingStableId: string;
  sourceEndpointStableId: string;
  destEndpointStableId: string;
  sourceConnectorCheck: { mechanism: string; ok: boolean; detail?: string };
  destConnectorCheck: { mechanism: string; ok: boolean; detail?: string };
  sourceCredential: { envVarName: string | null; present: boolean };
  destCredential: { envVarName: string | null; present: boolean };
}

type Check = { mechanism: string; ok: boolean; detail?: string };

export async function runPreflight(projectId: number, flowId: number, environmentId: number): Promise<PreflightReport> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const [flowRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, stable_id, archived_at_UTC FROM flow WHERE id = ?", [flowId],
  );
  if (!flowRows[0]) throw new Error(`flow #${flowId}`);
  const flowStableId = String(flowRows[0].stable_id);
  if (flowRows[0].archived_at_UTC != null) errors.push(`flow ${flowStableId} is archived`);

  const [envRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT code, archived_at_UTC FROM environment WHERE id = ?", [environmentId],
  );
  const envCode = String(envRows[0]?.code ?? "?");
  if (!envRows[0]) errors.push(`environment #${environmentId} does not exist`);
  else if (envRows[0].archived_at_UTC != null) errors.push(`environment ${envCode} is archived`);

  // All active mappings (flow link and mapping both unarchived).
  const [mapRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT m.id, m.stable_id, m.source_endpoint_id, m.target_endpoint_id
       FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
      WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL AND m.archived_at_UTC IS NULL
      ORDER BY fm.ordinal, fm.id`,
    [flowId],
  );
  const mappingChecks: PreflightMappingReport[] = [];
  const probed = new Map<string, Check>();
  const probe = async (cfg: Parameters<ReturnType<typeof connectorFor>["preflight"]>[0], key: string): Promise<Check> => {
    const hit = probed.get(key);
    if (hit) return hit;
    let r: Check;
    try {
      r = { mechanism: cfg.mechanism, ...(await connectorFor(cfg.mechanism).preflight(cfg)) };
    } catch {
      r = { mechanism: cfg.mechanism, ok: false, detail: "connector preflight error" };
    }
    probed.set(key, r);
    return r;
  };

  for (const m of mapRows) {
    const label = String(m.stable_id ?? `#${m.id}`);
    try {
      const src = await resolveEndpointForEnv(m.source_endpoint_id as number, environmentId);
      const dst = await resolveEndpointForEnv(m.target_endpoint_id as number, environmentId);
      const srcId = src.endpoint.id as number;
      const dstId = dst.endpoint.id as number;
      const srcLabel = `${src.systemStableId}.E${src.endpoint.local_seq}`;
      const dstLabel = `${dst.systemStableId}.E${dst.endpoint.local_seq}`;
      const srcCred = src.config.mechanism === "webhook"
        ? { envVarName: null, secretValue: null }
        : await resolveCredentialForFlowEndpoint(flowId, srcId, dstId, environmentId);
      const dstCred = await resolveCredentialForFlowEndpoint(flowId, dstId, srcId, environmentId);
      const srcCheck = await probe({ ...src.config, envVarName: srcCred.envVarName }, `e${srcId}`);
      const dstCheck = await probe({ ...dst.config, envVarName: dstCred.envVarName }, `e${dstId}`);
      if (!srcCheck.ok) errors.push(`mapping ${label}: source endpoint ${srcLabel} preflight: ${srcCheck.detail}`);
      if (!dstCheck.ok) errors.push(`mapping ${label}: dest endpoint ${dstLabel} preflight: ${dstCheck.detail}`);
      if (dst.config.mechanism === "webhook") errors.push(`mapping ${label}: a webhook endpoint cannot be a target`);
      if (srcCred.envVarName && srcCred.secretValue == null) {
        errors.push(`mapping ${label}: env var '${srcCred.envVarName}' for source ${srcLabel} is not set`);
      }
      if (dstCred.envVarName && dstCred.secretValue == null) {
        errors.push(`mapping ${label}: env var '${dstCred.envVarName}' for dest ${dstLabel} is not set`);
      }
      mappingChecks.push({
        mappingStableId: label, sourceEndpointStableId: srcLabel, destEndpointStableId: dstLabel,
        sourceConnectorCheck: srcCheck, destConnectorCheck: dstCheck,
        sourceCredential: { envVarName: srcCred.envVarName, present: srcCred.secretValue != null },
        destCredential: { envVarName: dstCred.envVarName, present: dstCred.secretValue != null },
      });
    } catch (e) {
      // ArchivedConfigError / CredentialResolutionError / missing rows: these
      // messages are produced by our own code (no raw network errors).
      errors.push(`mapping ${label}: ${(e as Error).message}`);
    }
  }
  if (mapRows.length === 0) errors.push("flow has no active mappings; cannot determine endpoints");

  const first = mappingChecks[0];
  const none: Check = { mechanism: "?", ok: false, detail: "no active mapping bound to flow" };
  const sourceEndpointStableId = first?.sourceEndpointStableId ?? "?";
  const destEndpointStableId = first?.destEndpointStableId ?? "?";
  const sourceConnectorCheck: Check = first?.sourceConnectorCheck ?? none;
  const destConnectorCheck: Check = first?.destConnectorCheck ?? none;

  // Connections + their FW rules + path intermediaries + credentials + people
  const [connRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT c.id, c.stable_id, c.direction, c.source_host, c.source_ip, c.dest_host, c.dest_ip, c.ports
       FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id
      WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL AND c.archived_at_UTC IS NULL`,
    [flowId],
  );

  const connections: PreflightConnectionReport[] = [];
  for (const c of connRows) {
    const [overlayRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT source_host, source_ip, dest_host, dest_ip, ports FROM connection_env_overlay WHERE connection_id = ? AND environment_id = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
      [c.id, environmentId],
    );
    const sourceHost = (overlayRows[0]?.source_host as string | undefined) ?? (c.source_host as string | null);
    const destHost = (overlayRows[0]?.dest_host as string | undefined) ?? (c.dest_host as string | null);
    const sourceIp = (overlayRows[0]?.source_ip as string | undefined) ?? (c.source_ip as string | null);
    const destIp = (overlayRows[0]?.dest_ip as string | undefined) ?? (c.dest_ip as string | null);
    const ports = (overlayRows[0]?.ports as string | undefined) ?? (c.ports as string | null);

    const [fwLinks] = await rawPool.query<RowDataPacket[]>(
      `SELECT fr.stable_id, fr.status, fr.ports
         FROM firewall_rule_connection frc
         JOIN firewall_rule fr ON fr.id = frc.firewall_rule_id
        WHERE frc.connection_id = ? AND frc.archived_at_UTC IS NULL AND fr.archived_at_UTC IS NULL`,
      [c.id],
    );
    const [fwFlowLinks] = await rawPool.query<RowDataPacket[]>(
      `SELECT fr.stable_id, fr.status, fr.ports
         FROM firewall_rule_flow frf
         JOIN firewall_rule fr ON fr.id = frf.firewall_rule_id
        WHERE frf.flow_id = ? AND frf.archived_at_UTC IS NULL AND fr.archived_at_UTC IS NULL`,
      [flowId],
    );
    const firewallRules = [...fwLinks, ...fwFlowLinks].map((r) => ({
      stableId: String(r.stable_id), status: String(r.status), ports: (r.ports as string | null) ?? null,
    }));
    for (const r of firewallRules) {
      if (r.status !== "verified") warnings.push(`firewall rule ${r.stableId} on connection ${c.stable_id} is not verified (${r.status})`);
    }

    const [piRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT pi.component, pi.host
         FROM path_intermediary_target pit
         JOIN path_intermediary pi ON pi.id = pit.path_intermediary_id
        WHERE pit.target_type = 'connection' AND pit.target_id = ? AND pit.archived_at_UTC IS NULL AND pi.archived_at_UTC IS NULL`,
      [c.id],
    );

    let cred: { envVarName: string | null; secretValue: string | null } = { envVarName: null, secretValue: null };
    try {
      cred = await resolveCredential({ connectionId: c.id as number, endpointId: null, environmentId });
    } catch (e) {
      if (!(e instanceof CredentialResolutionError)) throw e;
      errors.push(`connection ${c.stable_id}: ${e.message}`);
    }
    if (cred.envVarName && cred.secretValue == null) {
      warnings.push(`connection ${c.stable_id}: env var '${cred.envVarName}' is not set`);
    }
    const [peopleRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT p.full_name, cp.responsibility, cp.side, cp.notes
         FROM connection_person cp JOIN person p ON p.id = cp.person_id
        WHERE cp.connection_id = ? AND cp.archived_at_UTC IS NULL`,
      [c.id],
    );
    connections.push({
      connectionStableId: String(c.stable_id),
      direction: c.direction as "outbound" | "inbound",
      sourceHost: sourceHost ?? null,
      sourceIp: sourceIp ?? null,
      destHost: destHost ?? null,
      destIp: destIp ?? null,
      ports: ports ?? null,
      firewallRules,
      pathIntermediaries: piRows.map((r) => ({ component: String(r.component), host: (r.host as string | null) ?? null })),
      credentialPresence: { envVarName: cred.envVarName, present: cred.secretValue != null },
      people: peopleRows.map((r) => ({
        fullName: String(r.full_name), responsibility: String(r.responsibility),
        side: String(r.side), notes: (r.notes as string | null) ?? null,
      })),
    });
  }

  // Flow-level RACI
  const [flowRaci] = await rawPool.query<RowDataPacket[]>(
    `SELECT ra.role, p.full_name
       FROM raci_assignment ra JOIN person p ON p.id = ra.person_id
      WHERE ra.work_item_type = 'flow' AND ra.work_item_id = ? AND ra.archived_at_UTC IS NULL`,
    [flowId],
  );
  const flowPeople = flowRaci.map((r) => ({ role: String(r.role) as "R" | "A" | "C" | "I", fullName: String(r.full_name) }));
  if (!flowPeople.some((p) => p.role === "A")) warnings.push(`flow ${flowStableId} has no Accountable person`);

  const status: PreflightReport["status"] = errors.length ? "failed" : warnings.length ? "warning" : "ok";

  return {
    status, projectId, flowId, flowStableId, environmentCode: envCode,
    checkedAt: new Date().toISOString(),
    sourceEndpointStableId, destEndpointStableId,
    sourceConnectorCheck, destConnectorCheck,
    mappingChecks,
    connections, flowPeople, warnings, errors,
  };
}
