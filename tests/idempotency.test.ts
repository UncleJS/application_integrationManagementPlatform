// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect } from "bun:test";
import {
  computeIdempotencyKey, IDEMPOTENCY_KEY_VERSION, payloadFingerprint, stableStringify, type IdempotencyKeyParts,
} from "../src/engine/idempotency.ts";

const base: IdempotencyKeyParts = {
  flowId: 1, environmentId: 10, mappingId: 100, targetEndpointId: 1000, sourceSystemId: 2, sourcePk: "p1", sourceVersion: "v1",
};

describe("idempotency key v2", () => {
  test("format: 'v2:' + 64 hex (67 chars), deterministic", () => {
    const k = computeIdempotencyKey(base);
    expect(IDEMPOTENCY_KEY_VERSION).toBe("v2");
    expect(k).toMatch(/^v2:[0-9a-f]{64}$/);
    expect(k.length).toBe(67);
    expect(computeIdempotencyKey({ ...base })).toBe(k);
  });

  test("every part changes the key", () => {
    const k = computeIdempotencyKey(base);
    const variants: Partial<IdempotencyKeyParts>[] = [
      { flowId: 2 }, { environmentId: 11 }, { mappingId: 101 }, { targetEndpointId: 1001 },
      { sourceSystemId: 3 }, { sourcePk: "p2" }, { sourceVersion: "v2" }, { sourceVersion: null },
    ];
    const keys = new Set([k]);
    for (const v of variants) {
      const kv = computeIdempotencyKey({ ...base, ...v });
      expect(kv).not.toBe(k);
      keys.add(kv);
    }
    expect(keys.size).toBe(variants.length + 1);
  });

  test("environment is part of the key (DEV load does not short-circuit PROD)", () => {
    expect(computeIdempotencyKey({ ...base, environmentId: 1 })).not.toBe(computeIdempotencyKey({ ...base, environmentId: 4 }));
  });

  test("fan-out: same record to two targets / mappings gets two keys", () => {
    expect(computeIdempotencyKey({ ...base, targetEndpointId: 7 })).not.toBe(computeIdempotencyKey({ ...base, targetEndpointId: 8 }));
    expect(computeIdempotencyKey({ ...base, mappingId: 7 })).not.toBe(computeIdempotencyKey({ ...base, mappingId: 8 }));
  });

  test("part boundaries cannot collide (v1 '|' join ambiguity is gone)", () => {
    const a = computeIdempotencyKey({ ...base, sourcePk: "a|b", sourceVersion: "c" });
    const b = computeIdempotencyKey({ ...base, sourcePk: "a", sourceVersion: "b|c" });
    expect(a).not.toBe(b);
    const c = computeIdempotencyKey({ ...base, sourcePk: 'x","y', sourceVersion: "z" });
    const d = computeIdempotencyKey({ ...base, sourcePk: "x", sourceVersion: 'y","z' });
    expect(c).not.toBe(d);
  });

  test("null version differs from the string 'null'; undefined equals null", () => {
    expect(computeIdempotencyKey({ ...base, sourceVersion: null })).not.toBe(computeIdempotencyKey({ ...base, sourceVersion: "null" }));
    expect(computeIdempotencyKey({ ...base, sourceVersion: undefined })).toBe(computeIdempotencyKey({ ...base, sourceVersion: null }));
  });
});

describe("payload fingerprint", () => {
  test("key order does not matter; values do", () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
    expect(payloadFingerprint({ a: 1, b: 2 })).toBe(payloadFingerprint({ b: 2, a: 1 }));
    expect(payloadFingerprint({ a: 1 })).not.toBe(payloadFingerprint({ a: 2 }));
    expect(payloadFingerprint({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});
