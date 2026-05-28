import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import type { ResolvedConfig } from "./types.ts";

// Centralised "resolve for environment" — used by both preflight and the
// connector engine. Forgetting overlay lookup is one of the named risks in
// the design; everything goes through this helper.

export async function resolveEndpointForEnv(endpointId: number, environmentId: number): Promise<{
  config: ResolvedConfig;
  systemId: number;
  systemStableId: string;
  endpoint: RowDataPacket;
}> {
  const [epRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT e.*, s.base_url AS system_base_url, s.auth_method AS system_auth_method FROM endpoint e JOIN `system` s ON s.id = e.system_id WHERE e.id = ?",
    [endpointId],
  );
  const ep = epRows[0];
  if (!ep) throw new Error(`endpoint #${endpointId} not found`);
  const [ovRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT base_url FROM endpoint_env_overlay WHERE endpoint_id = ? AND environment_id = ? AND archived_at_UTC IS NULL",
    [endpointId, environmentId],
  );
  const overlayBaseUrl = ovRows[0]?.base_url as string | undefined;
  const config: ResolvedConfig = {
    baseUrl: (overlayBaseUrl as string | null) ?? (ep.system_base_url as string | null) ?? null,
    envVarName: null,
    pathOrResource: ep.path_or_resource as string | null,
    authMethod: (ep.auth_method_override as string | null) ?? (ep.system_auth_method as string | null) ?? null,
    paginationModel: ep.pagination_model as string | null,
    mechanism: String(ep.mechanism),
    rawEndpoint: ep as unknown as Record<string, unknown>,
  };
  return { config, systemId: ep.system_id as number, systemStableId: String(ep.system_stable_id), endpoint: ep };
}

export async function resolveCredentialForConnection(
  connectionId: number | null,
  endpointId: number | null,
  environmentId: number,
): Promise<{ envVarName: string | null; secretValue: string | null }> {
  let row: RowDataPacket | undefined;
  if (connectionId != null) {
    const [rs] = await rawPool.query<RowDataPacket[]>(
      "SELECT * FROM credential_location WHERE connection_id = ? AND archived_at_UTC IS NULL LIMIT 1", [connectionId],
    );
    row = rs[0];
  }
  if (!row && endpointId != null) {
    const [rs] = await rawPool.query<RowDataPacket[]>(
      "SELECT * FROM credential_location WHERE endpoint_id = ? AND archived_at_UTC IS NULL LIMIT 1", [endpointId],
    );
    row = rs[0];
  }
  if (!row) return { envVarName: null, secretValue: null };
  const [ovRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT env_var_name FROM credential_location_env_overlay WHERE credential_location_id = ? AND environment_id = ? AND archived_at_UTC IS NULL",
    [row.id, environmentId],
  );
  const envVarName = (ovRows[0]?.env_var_name as string | undefined) ?? (row.env_var_name as string | null);
  if (!envVarName) return { envVarName: null, secretValue: null };
  const value = process.env[envVarName] ?? null;
  return { envVarName, secretValue: value };
}
