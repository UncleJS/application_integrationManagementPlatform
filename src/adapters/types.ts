// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Types shared by the execution adapters (no runtime dependencies, so engine
// implementations can import it without an import cycle).

export const ENGINE_KINDS = ["n8n"] as const;
export type EngineKind = (typeof ENGINE_KINDS)[number];

export interface WorkflowSummary {
  id: string;
  name: string;
  active: boolean | null;
  updatedAtUTC: string | null;
  url: string;
}

/** Normalised run status. Anything an engine reports outside this list is "unknown". */
export const EXECUTION_STATUSES = ["success", "error", "running", "waiting", "canceled", "unknown"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export interface ExecutionSummary {
  id: string;
  status: ExecutionStatus;
  mode: string | null;
  startedAtUTC: string | null;
  finishedAtUTC: string | null;
  errorSummary: string | null;
}

/** A workflow definition for Git (Phase 2), without runtime state or secret values. */
export interface WorkflowExport {
  id: string;
  name: string;
  updatedAtUTC: string | null;
  /** Engine's own version id of the definition, when it reports one. */
  versionId: string | null;
  definition: Record<string, unknown>;
}

/** What a workflow actually does, for the drift check (Phase 3). Normalised facts only: no parameter values, code or secrets. */
export type DriftTriggerKind = "schedule" | "webhook" | "poll" | "manual" | "sub_workflow" | "other";
export interface DriftFacts {
  workflowId: string;
  name: string;
  active: boolean | null;
  versionId: string | null;
  triggers: { kind: DriftTriggerKind; nodeName: string; nodeType: string; cron: string | null; intervalText: string | null; webhookMethod: string | null }[];
  /** Lower-cased host names (or IP literals) the workflow calls. */
  hosts: { host: string; nodeName: string; nodeType: string; source: "url" | "parameter" }[];
  /** Host-carrying parameters that could not be read (built from {{ }} expressions, or not a URL). */
  unresolvedUrls: { nodeName: string; reason: "expression" | "invalid" }[];
  credentials: { type: string; id: string | null; name: string | null; nodeName: string }[];
  /** Field names set or renamed by Set / Edit Fields / Rename Keys nodes. */
  fieldNames: string[];
  /** Identifiers seen in node parameters (code, JSON bodies, expressions), lower-cased; for "mapping covered". */
  textTokens: string[];
  /** True when textTokens hit its cap, so "mapping covered" cannot be decided reliably. */
  tokensTruncated?: boolean;
}

/** A workflow definition to create or update in the engine (Phase 4 deploys). */
export interface WorkflowDefinition {
  name: string;
  nodes: Record<string, unknown>[];
  connections: Record<string, unknown>;
  settings?: Record<string, unknown>;
  staticData?: Record<string, unknown> | null;
}

export interface ExecutionAdapter {
  readonly kind: EngineKind;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  listWorkflows(opts?: { search?: string; cursor?: string; limit?: number }): Promise<{ items: WorkflowSummary[]; nextCursor: string | null }>;
  getWorkflow(id: string): Promise<WorkflowSummary>;
  /** Newest first, without error details (errorSummary is null). */
  /** One page of a workflow's runs, newest first; follow nextCursor for older ones. */
  listExecutions(workflowId: string, opts?: { limit?: number; cursor?: string }): Promise<{ items: ExecutionSummary[]; nextCursor: string | null }>;
  /** One run's current state (no error details), or null when the engine no longer has it. */
  getExecution(executionId: string): Promise<ExecutionSummary | null>;
  /** Short error message of a failed run (one extra call), or null when there is none. */
  executionError(executionId: string): Promise<string | null>;
  /** Workflow definition for a design release (credential references only). */
  exportWorkflow(id: string): Promise<WorkflowExport>;
  /** Normalised facts about a workflow for the drift check. */
  describeForDrift(id: string): Promise<DriftFacts>;
  /** Create a workflow (always inactive) from a definition. */
  createWorkflow(def: WorkflowDefinition): Promise<WorkflowSummary>;
  /** Replace a workflow's definition (name, nodes, connections, settings). */
  updateWorkflow(id: string, def: WorkflowDefinition): Promise<WorkflowSummary>;
  setWorkflowActive(id: string, active: boolean): Promise<void>;
  /** Delete a workflow IMP itself created in this deploy attempt (orphan clean-up only). */
  deleteWorkflow(id: string): Promise<void>;
  /** Link to a workflow in the engine's own UI. */
  workflowUrl(id: string): string;
  executionUrl(workflowId: string, executionId: string): string;
}

/** An engine call failed (unreachable, refused, unexpected answer). The message is safe to show. */
export class AdapterError extends Error {
  /**
   * `publicMessage` is what non-admins see (e.g. in a link's last sync
   * message); `message` may name configuration details such as the secret's
   * variable name and is shown to platform admins only.
   */
  constructor(message: string, public readonly status?: number, public readonly publicMessage: string = message) { super(message); }
}
