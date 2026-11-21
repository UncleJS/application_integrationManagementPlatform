// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { createHash } from "node:crypto";

// Idempotency key v2. A record is "the same load" only when ALL of these are
// equal: flow, environment, mapping, target endpoint, source system, source
// primary key and source version. Including environment stops a DEV load from
// short-circuiting the PROD load; including mapping + target endpoint stops a
// fan-out flow (one source, several targets) from skipping every target after
// the first.
//
// Parts are encoded with JSON.stringify of a fixed-order array, so values that
// contain separators cannot collide (v1 joined with "|"). The key is
// "<version>:<sha256 hex>" (67 chars) so a future scheme can coexist.

export const IDEMPOTENCY_KEY_VERSION = "v2";

export interface IdempotencyKeyParts {
  flowId: number;
  environmentId: number;
  mappingId: number;
  targetEndpointId: number;
  sourceSystemId: number;
  sourcePk: string;
  sourceVersion?: string | null;
}

export function computeIdempotencyKey(p: IdempotencyKeyParts): string {
  const encoded = JSON.stringify([
    IDEMPOTENCY_KEY_VERSION,
    Number(p.flowId),
    Number(p.environmentId),
    Number(p.mappingId),
    Number(p.targetEndpointId),
    Number(p.sourceSystemId),
    String(p.sourcePk),
    p.sourceVersion == null ? null : String(p.sourceVersion),
  ]);
  return `${IDEMPOTENCY_KEY_VERSION}:${createHash("sha256").update(encoded).digest("hex")}`;
}

// Deterministic JSON (sorted keys) used to fingerprint id-less source records.
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

export function payloadFingerprint(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}
