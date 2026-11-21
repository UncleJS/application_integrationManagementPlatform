// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Shared engine types. The connector interface is intentionally minimal so that
// REST + Webhook today, and SOAP/GraphQL/SFTP/MQ/DB tomorrow, all satisfy it.

export interface SourceRecord {
  sourcePk: string;          // stable source primary key ("" when the item has none)
  payload: Record<string, unknown>;
  version?: string | null;   // source row version / updated_at, when known
  // Set by a connector when the item cannot be processed (e.g. no id). The
  // lifecycle counts it as failed and dead-letters it (not retryable).
  error?: string | null;
}

export interface LoadResult {
  status: "succeeded" | "failed" | "skipped";
  remoteId?: string | null;
  remoteVersion?: string | null;
  error?: string | null;
}

export interface PreflightDetail {
  ok: boolean;
  detail?: string;
}

export interface ResolvedConfig {
  // base URL + auth resolved for an environment
  baseUrl: string | null;
  envVarName: string | null;     // for credential read (validated ^IMP_SYS_[A-Z0-9_]+$)
  pathOrResource: string | null;
  authMethod: string | null;
  paginationModel: string | null;
  mechanism: string;
  rawEndpoint: Record<string, unknown>;
}

export interface ConnectorContext {
  projectId: number;
  flowId: number;
  environmentId: number;
  endpointId: number;
  mappingId: number;
  jobId: number;
  flowRunId: number;
  // The job's own payload (job_queue.payload_json, parsed). Webhook extract
  // reads ONLY this; it is null for scheduled/manual runs.
  payload: unknown | null;
  source: ResolvedConfig;
  target: ResolvedConfig;
}

export interface Connector {
  name: string;
  validateConfig(cfg: ResolvedConfig): Promise<{ ok: boolean; errors: string[] }>;
  preflight(cfg: ResolvedConfig): Promise<PreflightDetail>;
  extract(ctx: ConnectorContext, cursor: string | null): AsyncIterable<SourceRecord>;
  load(ctx: ConnectorContext, record: { sourcePk: string; transformed: Record<string, unknown> }): Promise<LoadResult>;
}
