import { describe, test, expect } from "bun:test";
import { computeIdempotencyKey } from "../src/engine/idempotency.ts";

describe("idempotency", () => {
  test("same inputs → same key; any change → different key", () => {
    const a = computeIdempotencyKey({ flowId: 1, sourceSystemId: 2, sourcePk: "p1", sourceVersion: "v1" });
    const b = computeIdempotencyKey({ flowId: 1, sourceSystemId: 2, sourcePk: "p1", sourceVersion: "v1" });
    const c = computeIdempotencyKey({ flowId: 1, sourceSystemId: 2, sourcePk: "p1", sourceVersion: "v2" });
    const d = computeIdempotencyKey({ flowId: 2, sourceSystemId: 2, sourcePk: "p1", sourceVersion: "v1" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
