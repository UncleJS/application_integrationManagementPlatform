import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { resolveCredentialForConnection, resolveEndpointForEnv } from "./resolve.ts";
import { connectorFor } from "./connectors/registry.ts";

// Read-only walk: Flow → flow_connection → Connection → (source endpoint, dest
// endpoint) → systems → joined firewall rules (both fw↔conn and fw↔flow) →
// path intermediaries → credential locations (assert env var NAMES are set,
// never read values for output) → RACI for flow + each connection + each
// system. Returns a structured report.

export interface PreflightConnectionReport {
  connectionStableId: string;
  direction: "outbound" | "inbound";
  sourceHost: string | null;
  destHost: string | null;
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
  warnings: string[];
  errors: string[];
}

export async function runPreflight(projectId: number, flowId: number, environmentId: number): Promise<PreflightReport> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const [flowRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, stable_id FROM flow WHERE id = ?", [flowId],
  );
  if (!flowRows[0]) throw new Error(`flow #${flowId}`);
  const flowStableId = String(flowRows[0].stable_id);

  const [envRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT code FROM environment WHERE id = ?", [environmentId],
  );
  const envCode = String(envRows[0]?.code ?? "?");

  // Source/target endpoints come from the flow's first mapping.
  const [mapRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT m.source_endpoint_id, m.target_endpoint_id
       FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
      WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL ORDER BY fm.ordinal, fm.id LIMIT 1`,
    [flowId],
  );
  let sourceEndpointStableId = "?";
  let destEndpointStableId = "?";
  let sourceConnectorCheck: { mechanism: string; ok: boolean; detail?: string } = { mechanism: "?", ok: false, detail: "no mapping bound to flow" };
  let destConnectorCheck: { mechanism: string; ok: boolean; detail?: string } = { mechanism: "?", ok: false, detail: "no mapping bound to flow" };

  if (mapRows[0]) {
    const src = await resolveEndpointForEnv(mapRows[0].source_endpoint_id as number, environmentId);
    const dst = await resolveEndpointForEnv(mapRows[0].target_endpoint_id as number, environmentId);
    sourceEndpointStableId = `${src.systemStableId}.E${src.endpoint.local_seq}`;
    destEndpointStableId = `${dst.systemStableId}.E${dst.endpoint.local_seq}`;
    const srcConnector = connectorFor(src.config.mechanism);
    const dstConnector = connectorFor(dst.config.mechanism);
    sourceConnectorCheck = { mechanism: src.config.mechanism, ...(await srcConnector.preflight(src.config)) };
    destConnectorCheck = { mechanism: dst.config.mechanism, ...(await dstConnector.preflight(dst.config)) };
    if (!sourceConnectorCheck.ok) errors.push(`source endpoint ${sourceEndpointStableId} preflight: ${sourceConnectorCheck.detail}`);
    if (!destConnectorCheck.ok) errors.push(`dest endpoint ${destEndpointStableId} preflight: ${destConnectorCheck.detail}`);
  } else {
    errors.push("flow has no mappings; cannot determine endpoints");
  }

  // Connections + their FW rules + path intermediaries + credentials + people
  const [connRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT c.id, c.stable_id, c.direction, c.source_host, c.dest_host, c.ports
       FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id
      WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL AND c.archived_at_UTC IS NULL`,
    [flowId],
  );

  const connections: PreflightConnectionReport[] = [];
  for (const c of connRows) {
    const [overlayRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT source_host, dest_host, ports FROM connection_env_overlay WHERE connection_id = ? AND environment_id = ? AND archived_at_UTC IS NULL",
      [c.id, environmentId],
    );
    const sourceHost = (overlayRows[0]?.source_host as string | undefined) ?? (c.source_host as string | null);
    const destHost = (overlayRows[0]?.dest_host as string | undefined) ?? (c.dest_host as string | null);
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

    const cred = await resolveCredentialForConnection(c.id as number, null, environmentId);
    if (cred.envVarName && cred.secretValue == null) {
      errors.push(`connection ${c.stable_id}: env var '${cred.envVarName}' is not set in process.env`);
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
      destHost: destHost ?? null,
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
    connections, flowPeople, warnings, errors,
  };
}
