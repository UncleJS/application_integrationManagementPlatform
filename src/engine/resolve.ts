// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import type { ResolvedConfig } from "./types.ts";

// Centralised "resolve for environment" — used by both preflight and the
// connector engine. Forgetting overlay lookup is one of the named risks in
// the design; everything goes through this helper.

// The engine only ever reads secrets from env vars with this prefix. Anything
// else (IMP_DB_PASSWORD, PATH, HOME, ...) is refused, so an editor cannot point
// a credential location at a platform secret and exfiltrate it.
export const CREDENTIAL_ENV_VAR_RE = /^IMP_SYS_[A-Z0-9_]+$/;

export class CredentialResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialResolutionError";
  }
}

export class ArchivedConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchivedConfigError";
  }
}

export function assertCredentialEnvVarName(name: string): void {
  if (!CREDENTIAL_ENV_VAR_RE.test(name)) {
    throw new CredentialResolutionError(`env var name '${name}' is not allowed (must match ^IMP_SYS_[A-Z0-9_]+$)`);
  }
}

// The single place that reads a secret value from process.env.
export function readCredentialEnv(name: string | null | undefined): string | null {
  if (!name) return null;
  assertCredentialEnvVarName(name);
  const v = process.env[name];
  return v == null || v === "" ? null : v;
}

export async function resolveEndpointForEnv(endpointId: number, environmentId: number): Promise<{
  config: ResolvedConfig;
  systemId: number;
  systemStableId: string;
  endpoint: RowDataPacket;
}> {
  const [epRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT e.*, s.base_url AS system_base_url, s.auth_method AS system_auth_method,
            s.archived_at_UTC AS system_archived_at_UTC
       FROM endpoint e JOIN \`system\` s ON s.id = e.system_id
      WHERE e.id = ?`,
    [endpointId],
  );
  const ep = epRows[0];
  if (!ep) throw new Error(`endpoint #${endpointId} not found`);
  if (ep.archived_at_UTC != null) throw new ArchivedConfigError(`endpoint #${endpointId} is archived`);
  if (ep.system_archived_at_UTC != null) throw new ArchivedConfigError(`system of endpoint #${endpointId} is archived`);
  const [ovRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT base_url FROM endpoint_env_overlay
      WHERE endpoint_id = ? AND environment_id = ? AND archived_at_UTC IS NULL
      ORDER BY id DESC LIMIT 1`,
    [endpointId, environmentId],
  );
  const overlayBaseUrl = (ovRows[0]?.base_url as string | null | undefined) ?? null;
  const config: ResolvedConfig = {
    baseUrl: overlayBaseUrl ?? (ep.system_base_url as string | null) ?? null,
    envVarName: null,
    pathOrResource: ep.path_or_resource as string | null,
    authMethod: (ep.auth_method_override as string | null) ?? (ep.system_auth_method as string | null) ?? null,
    paginationModel: ep.pagination_model as string | null,
    mechanism: String(ep.mechanism),
    rawEndpoint: ep as unknown as Record<string, unknown>,
  };
  return { config, systemId: ep.system_id as number, systemStableId: String(ep.system_stable_id), endpoint: ep };
}

export interface ResolvedCredential {
  envVarName: string | null;
  secretValue: string | null;
  credentialLocationId: number | null;
  scope: "connection+endpoint" | "endpoint" | "connection" | "none";
}

// Credential resolution used by BOTH runs and preflight. Most specific wins,
// with deterministic ordering (lowest id) inside each tier:
//   1. a credential location bound to this connection AND this endpoint;
//   2. a credential location bound to this endpoint only;
//   3. a credential location bound to this connection only.
// Then the per-environment overlay (if any) replaces the env var name. The
// resolved name must match CREDENTIAL_ENV_VAR_RE, otherwise this throws
// CredentialResolutionError.
export async function resolveCredential(args: {
  connectionId: number | null;
  endpointId: number | null;
  environmentId: number;
}): Promise<ResolvedCredential> {
  const { connectionId, endpointId, environmentId } = args;
  const tiers: Array<{ scope: ResolvedCredential["scope"]; sql: string; params: unknown[] }> = [];
  if (connectionId != null && endpointId != null) {
    tiers.push({ scope: "connection+endpoint", sql: "connection_id = ? AND endpoint_id = ?", params: [connectionId, endpointId] });
  }
  if (endpointId != null) {
    tiers.push({ scope: "endpoint", sql: "endpoint_id = ? AND connection_id IS NULL", params: [endpointId] });
  }
  if (connectionId != null) {
    tiers.push({ scope: "connection", sql: "connection_id = ? AND endpoint_id IS NULL", params: [connectionId] });
  }
  let row: RowDataPacket | undefined;
  let scope: ResolvedCredential["scope"] = "none";
  for (const t of tiers) {
    const [rs] = await rawPool.query<RowDataPacket[]>(
      `SELECT id, env_var_name FROM credential_location
        WHERE ${t.sql} AND archived_at_UTC IS NULL ORDER BY id LIMIT 1`,
      t.params,
    );
    if (rs[0]) { row = rs[0]; scope = t.scope; break; }
  }
  if (!row) return { envVarName: null, secretValue: null, credentialLocationId: null, scope: "none" };
  const [ovRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT env_var_name FROM credential_location_env_overlay
      WHERE credential_location_id = ? AND environment_id = ? AND archived_at_UTC IS NULL
      ORDER BY id DESC LIMIT 1`,
    [row.id, environmentId],
  );
  const envVarName = (ovRows[0]?.env_var_name as string | null | undefined) ?? (row.env_var_name as string | null) ?? null;
  const credentialLocationId = row.id as number;
  if (!envVarName) return { envVarName: null, secretValue: null, credentialLocationId, scope };
  if (!CREDENTIAL_ENV_VAR_RE.test(envVarName)) {
    throw new CredentialResolutionError(
      `credential location #${credentialLocationId}: env var name '${envVarName}' is not allowed (must match ^IMP_SYS_[A-Z0-9_]+$)`,
    );
  }
  return { envVarName, secretValue: readCredentialEnv(envVarName), credentialLocationId, scope };
}

// Back-compat name.
export async function resolveCredentialForConnection(
  connectionId: number | null,
  endpointId: number | null,
  environmentId: number,
): Promise<ResolvedCredential> {
  return resolveCredential({ connectionId, endpointId, environmentId });
}

// The connection of `flowId` that carries traffic to/from `endpointId`
// (exact source→target pair preferred), or null when none is linked.
export async function flowConnectionForEndpoint(
  flowId: number,
  endpointId: number,
  otherEndpointId: number | null,
): Promise<number | null> {
  const [rows] = await rawPool.query<RowDataPacket[]>(
    `SELECT c.id,
            CASE WHEN (c.source_endpoint_id = ? AND c.dest_endpoint_id = ?)
                   OR (c.dest_endpoint_id = ? AND c.source_endpoint_id = ?) THEN 0 ELSE 1 END AS pair_rank
       FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id
      WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL AND c.archived_at_UTC IS NULL
        AND (c.source_endpoint_id = ? OR c.dest_endpoint_id = ?)
      ORDER BY pair_rank, fc.ordinal, fc.id
      LIMIT 1`,
    [endpointId, otherEndpointId ?? 0, endpointId, otherEndpointId ?? 0, flowId, endpointId, endpointId],
  );
  return (rows[0]?.id as number | undefined) ?? null;
}

// Credential that a run of `flowId` uses for `endpointId`.
export async function resolveCredentialForFlowEndpoint(
  flowId: number,
  endpointId: number,
  otherEndpointId: number | null,
  environmentId: number,
): Promise<ResolvedCredential> {
  const connectionId = await flowConnectionForEndpoint(flowId, endpointId, otherEndpointId);
  return resolveCredential({ connectionId, endpointId, environmentId });
}
