// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Engine-neutral execution adapter (docs/integration-adapters-design.md,
// "Execution adapter"). IMP never runs integrations: an adapter only reads
// what an engine reports. n8n is the first implementation (./n8n.ts).
//
// Phase 1 capabilities: testConnection, listWorkflows, getWorkflow,
// listExecutions. Phase 2 adds exportWorkflow (for Git releases). Later
// phases add describeForDrift and createDraft.
import { ValidationError } from "../shared/errors.ts";
import { assertTransport } from "../shared/net.ts";
import { N8nAdapter } from "./n8n.ts";

export * from "./types.ts";
import { AdapterError, type ExecutionAdapter } from "./types.ts";

// ── Configuration checks ────────────────────────────────────────────────────

export const SECRET_NAME = /^IMP_SECRET_[A-Z0-9_]{1,100}$/;

/**
 * Normalise an engine base URL: https, or plain http only to a loopback host or
 * a private (RFC 1918 / ULA) IP literal, because every call carries the API
 * key. No user:password, query or fragment, no trailing slash. Throws a 422
 * for anything else.
 */
export function normalizeBaseUrl(raw: string, field = "baseUrl"): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ValidationError(`${field} must be an absolute http(s) URL`, { field }); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ValidationError(`${field} must use http or https`, { field });
  assertTransport(u, field, { allowPrivateHttp: true });
  if (u.username || u.password) throw new ValidationError(`${field} must not contain a user name or password`, { field });
  if (u.search || u.hash) throw new ValidationError(`${field} must not contain a query or fragment`, { field });
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

export function assertSecretName(v: string, field = "apiKeySecretName"): void {
  if (!SECRET_NAME.test(v)) {
    throw new ValidationError(`${field} must be an environment variable name starting with IMP_SECRET_ (A-Z, 0-9, _)`, { field });
  }
}

/** The secret's value from the app environment (.env), or null when it is not set. */
export function readSecret(name: string): string | null {
  if (!SECRET_NAME.test(name)) return null;
  const v = process.env[name];
  return v == null || v === "" ? null : v;
}

export interface TargetConfig {
  engine_kind: string;
  base_url: string;
  api_key_secret_name: string;
}

/** Adapter for a target row. A missing secret is an AdapterError (shown as "not configured"). */
export function adapterFor(t: TargetConfig): ExecutionAdapter {
  const key = readSecret(t.api_key_secret_name);
  if (!key) {
    throw new AdapterError(`secret ${t.api_key_secret_name} is not set in the app's .env file`, undefined,
      "the execution target is not configured (ask a platform admin)");
  }
  switch (t.engine_kind) {
    case "n8n": return new N8nAdapter(t.base_url, key);
    default: throw new AdapterError(`engine kind '${t.engine_kind}' is not supported`);
  }
}
