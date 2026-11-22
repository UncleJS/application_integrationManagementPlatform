// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { describe, test, expect } from "bun:test";
import {
  compileTransform, coerceValue, isForbiddenKey, KNOWN_TRANSFORMS, parseJsonIfString, readPath,
  type FieldRule, type MappingMeta,
} from "../src/mapping/transform.ts";

// Pure unit tests: compileTransform() does no DB access.

function meta(over: Partial<MappingMeta> = {}): MappingMeta {
  return { id: 1, entity: "Customer", unmapped_field_policy: "ignore", enum_lookups_json: null, ...over };
}
function rule(over: Partial<FieldRule>): FieldRule {
  return {
    source_field: "x", source_type: null, target_field: "x", target_type: null,
    transform: "copy", transform_args: null, required: false, default_if_empty: null, ...over,
  };
}
function run(rules: Partial<FieldRule>[], src: Record<string, unknown>, m: Partial<MappingMeta> = {}) {
  return compileTransform(meta(m), rules.map(rule)).apply(src);
}
function okOut(rules: Partial<FieldRule>[], src: Record<string, unknown>, m: Partial<MappingMeta> = {}) {
  const r = run(rules, src, m);
  if (!r.ok) throw new Error(`expected ok, got errors: ${r.errors.join("; ")}`);
  return r.out;
}
function errs(rules: Partial<FieldRule>[], src: Record<string, unknown>, m: Partial<MappingMeta> = {}): string[] {
  const r = run(rules, src, m);
  if (r.ok) throw new Error(`expected errors, got ${JSON.stringify(r.out)}`);
  return r.errors;
}

describe("KNOWN_TRANSFORMS", () => {
  test("lists exactly the supported operators", () => {
    expect([...KNOWN_TRANSFORMS].sort()).toEqual(
      ["coerce", "concat", "constant", "copy", "enum_lookup", "json_path", "lower", "trim", "upper"],
    );
  });

  test("unknown transform: warning at compile time, value passed through", () => {
    const t = compileTransform(meta(), [rule({ source_field: "a", target_field: "b", transform: "rot13" })]);
    expect(t.warnings.length).toBe(1);
    expect(t.warnings[0]).toContain("rot13");
    expect(t.apply({ a: "hello" })).toEqual({ ok: true, out: { b: "hello" } });
  });

  test("known transforms produce no warnings", () => {
    const t = compileTransform(meta(), KNOWN_TRANSFORMS.map((tr) => rule({ transform: tr, target_field: `t_${tr}` })));
    expect(t.warnings).toEqual([]);
  });
});

describe("string operators", () => {
  test("copy keeps value and type", () => {
    expect(okOut([{ source_field: "a", target_field: "b" }], { a: 42 })).toEqual({ b: 42 });
    expect(okOut([{ source_field: "a", target_field: "b" }], { a: { n: 1 } })).toEqual({ b: { n: 1 } });
  });
  test("trim / upper / lower act on strings only", () => {
    const rules = [
      { source_field: "s", target_field: "t", transform: "trim" },
      { source_field: "s", target_field: "u", transform: "upper" },
      { source_field: "s", target_field: "l", transform: "lower" },
    ];
    expect(okOut(rules, { s: "  MiXeD  " })).toEqual({ t: "MiXeD", u: "  MIXED  ", l: "  mixed  " });
    expect(okOut(rules, { s: 7 })).toEqual({ t: 7, u: 7, l: 7 });
  });
  test("missing source field yields undefined (not an error) unless required", () => {
    const out = okOut([{ source_field: "missing", target_field: "t", transform: "trim" }], {});
    expect("t" in out).toBe(true);
    expect(out.t).toBeUndefined();
  });
});

describe("constant", () => {
  test("uses args.value, ignoring the source", () => {
    expect(okOut([{ source_field: "a", target_field: "c", transform: "constant", transform_args: { value: "X" } }], { a: "y" }))
      .toEqual({ c: "X" });
  });
  test("missing args.value → null", () => {
    expect(okOut([{ source_field: "a", target_field: "c", transform: "constant" }], {})).toEqual({ c: null });
  });
  test("transform_args stored as a JSON string is parsed", () => {
    expect(okOut([{ source_field: "a", target_field: "c", transform: "constant", transform_args: '{"value":5}' }], {}))
      .toEqual({ c: 5 });
  });
});

describe("concat", () => {
  test("joins parts with sep; missing/null parts become empty strings", () => {
    const r = [{ source_field: "first", target_field: "full", transform: "concat", transform_args: { parts: ["first", "mid", "last"], sep: " " } }];
    expect(okOut(r, { first: "Ada", mid: null, last: "Lovelace" })).toEqual({ full: "Ada  Lovelace" });
  });
  test("no sep → plain join; numbers stringified", () => {
    const r = [{ source_field: "a", target_field: "k", transform: "concat", transform_args: { parts: ["a", "b"] } }];
    expect(okOut(r, { a: 1, b: 2 })).toEqual({ k: "12" });
  });
  test("forbidden part → per-record error, not a throw", () => {
    const r = [{ source_field: "a", target_field: "k", transform: "concat", transform_args: { parts: ["a", "__proto__"] } }];
    expect(errs(r, { a: "x" })[0]).toContain("__proto__");
  });
  test("inherited properties are not read", () => {
    const r = [{ source_field: "a", target_field: "k", transform: "concat", transform_args: { parts: ["toString"] } }];
    expect(okOut(r, { a: 1 })).toEqual({ k: "" });
  });
});

describe("enum_lookup", () => {
  const lookups = { status: { A: "active", I: "inactive" }, tier: { g: "gold" } };
  test("maps via the table named in args.table", () => {
    const r = [{ source_field: "st", target_field: "status", transform: "enum_lookup", transform_args: { table: "status" } }];
    expect(okOut(r, { st: "I" }, { enum_lookups_json: lookups })).toEqual({ status: "inactive" });
  });
  test("defaults the table name to the source field; enum_lookups_json may be a string", () => {
    const r = [{ source_field: "tier", target_field: "tier", transform: "enum_lookup" }];
    expect(okOut(r, { tier: "g" }, { enum_lookups_json: JSON.stringify(lookups) as any })).toEqual({ tier: "gold" });
  });
  test("unknown value or unknown table passes the value through", () => {
    const r = [
      { source_field: "st", target_field: "a", transform: "enum_lookup", transform_args: { table: "status" } },
      { source_field: "st", target_field: "b", transform: "enum_lookup", transform_args: { table: "nope" } },
    ];
    expect(okOut(r, { st: "Z" }, { enum_lookups_json: lookups })).toEqual({ a: "Z", b: "Z" });
  });
  test("prototype keys are never resolved through the lookup table", () => {
    const r = [
      { source_field: "st", target_field: "a", transform: "enum_lookup", transform_args: { table: "status" } },
      { source_field: "st", target_field: "b", transform: "enum_lookup", transform_args: { table: "__proto__" } },
    ];
    const out = okOut(r, { st: "constructor" }, { enum_lookups_json: lookups });
    expect(out).toEqual({ a: "constructor", b: "constructor" });
  });
  test("default_if_empty applies before lookup", () => {
    const r = [{ source_field: "st", target_field: "s", transform: "enum_lookup", transform_args: { table: "status" }, default_if_empty: "A" }];
    expect(okOut(r, { st: "" }, { enum_lookups_json: lookups })).toEqual({ s: "active" });
  });
});

describe("json_path", () => {
  test("source_field '*' reads from the whole record", () => {
    const r = [{ source_field: "*", target_field: "city", transform: "json_path", transform_args: { path: "$.address.city" } }];
    expect(okOut(r, { address: { city: "London" } })).toEqual({ city: "London" });
  });
  test("named source field reads relative to that field", () => {
    const r = [{ source_field: "meta", target_field: "v", transform: "json_path", transform_args: { path: "a.b" } }];
    expect(okOut(r, { meta: { a: { b: 3 } } })).toEqual({ v: 3 });
  });
  test("missing path → undefined; empty path → the value itself", () => {
    const r = [
      { source_field: "*", target_field: "m", transform: "json_path", transform_args: { path: "$.no.such" } },
      { source_field: "meta", target_field: "all", transform: "json_path", transform_args: { path: "" } },
    ];
    const out = okOut(r, { meta: { a: 1 } });
    expect(out.m).toBeUndefined();
    expect(out.all).toEqual({ a: 1 });
  });
  test("prototype-reaching segments are rejected per record", () => {
    for (const path of ["$.__proto__", "$.a.constructor", "$.prototype.x"]) {
      const r = [{ source_field: "*", target_field: "v", transform: "json_path", transform_args: { path } }];
      expect(errs(r, { a: {} })[0]).toContain("not allowed");
    }
  });
  test("does not read inherited properties", () => {
    const r = [{ source_field: "*", target_field: "v", transform: "json_path", transform_args: { path: "$.toString" } }];
    expect(okOut(r, {}).v).toBeUndefined();
  });
  test("default_if_empty applies to the extracted value (missing, null, empty string)", () => {
    const r = [
      { source_field: "*", target_field: "city", transform: "json_path", transform_args: { path: "$.address.city" }, default_if_empty: "Unknown" },
      { source_field: "meta", target_field: "v", transform: "json_path", transform_args: { path: "a.b" }, default_if_empty: "dflt" },
    ];
    expect(okOut(r, { address: {}, meta: { a: {} } })).toEqual({ city: "Unknown", v: "dflt" });
    expect(okOut(r, { address: { city: null }, meta: { a: { b: "" } } })).toEqual({ city: "Unknown", v: "dflt" });
    expect(okOut(r, { address: { city: "Paris" }, meta: { a: { b: 0 } } })).toEqual({ city: "Paris", v: 0 });
    // A required rule with a default is satisfied by the default.
    const req = [{ source_field: "*", target_field: "city", transform: "json_path", transform_args: { path: "$.city" }, default_if_empty: "X", required: true }];
    expect(okOut(req, {})).toEqual({ city: "X" });
  });
});

describe("coerce", () => {
  const c = (type: string, v: unknown) => run([{ source_field: "v", target_field: "o", transform: "coerce", transform_args: { type } }], { v });

  test("number", () => {
    expect(c("number", " 42 ")).toEqual({ ok: true, out: { o: 42 } });
    expect(c("number", 3.5)).toEqual({ ok: true, out: { o: 3.5 } });
    expect(c("number", "-1e3")).toEqual({ ok: true, out: { o: -1000 } });
  });
  test("number edge cases are per-record errors, never throws", () => {
    for (const v of ["", "   ", "abc", "12abc", NaN, Infinity, true, { a: 1 }]) {
      const r = c("number", v);
      expect(r.ok).toBe(false);
    }
  });
  test("boolean", () => {
    for (const [v, want] of [[true, true], [false, false], ["true", true], [" Yes ", true], ["1", true],
      ["FALSE", false], ["no", false], ["0", false], [1, true], [0, false]] as const) {
      expect(c("boolean", v)).toEqual({ ok: true, out: { o: want } });
    }
    for (const v of ["maybe", "", 2, -1, { a: 1 }]) expect(c("boolean", v).ok).toBe(false);
  });
  test("date → ISO-8601 UTC", () => {
    expect(c("date", "2026-11-08T14:05:09Z")).toEqual({ ok: true, out: { o: "2026-11-08T14:05:09.000Z" } });
    expect(c("date", 0)).toEqual({ ok: true, out: { o: "1970-01-01T00:00:00.000Z" } });
    for (const v of ["not a date", "", "2026-13-45", { a: 1 }, true]) {
      const r = c("date", v);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors[0]).toContain("field 'o' (coerce)");
    }
  });
  test("string", () => {
    expect(c("string", 12)).toEqual({ ok: true, out: { o: "12" } });
    expect(c("string", { a: 1 })).toEqual({ ok: true, out: { o: '{"a":1}' } });
  });
  test("null / undefined are left alone", () => {
    expect(c("number", null)).toEqual({ ok: true, out: { o: null } });
    expect(okOut([{ source_field: "v", target_field: "o", transform: "coerce", transform_args: { type: "number" } }], {}).o).toBeUndefined();
  });
  test("type falls back to target_type, then string", () => {
    expect(okOut([{ source_field: "v", target_field: "o", transform: "coerce", target_type: "number" }], { v: "7" })).toEqual({ o: 7 });
    expect(okOut([{ source_field: "v", target_field: "o", transform: "coerce" }], { v: 7 })).toEqual({ o: "7" });
  });
  test("unknown coerce type → per-record error", () => {
    expect(c("uuid", "x").ok).toBe(false);
  });
  test("one bad field does not stop the other fields from being checked", () => {
    const r = run([
      { source_field: "a", target_field: "a", transform: "coerce", transform_args: { type: "number" } },
      { source_field: "b", target_field: "b", transform: "coerce", transform_args: { type: "date" } },
    ], { a: "x", b: "y" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBe(2);
  });
  test("coerceValue throws (caught by apply) for invalid input", () => {
    expect(() => coerceValue("abc", "number")).toThrow();
    expect(() => coerceValue("", "date")).toThrow();
    expect(coerceValue("2026-01-02", "date")).toBe("2026-01-02T00:00:00.000Z");
  });
});

describe("defaults and required", () => {
  test("default_if_empty applies to undefined, null and ''", () => {
    const r = [{ source_field: "a", target_field: "a", default_if_empty: "D" }];
    expect(okOut(r, {})).toEqual({ a: "D" });
    expect(okOut(r, { a: null })).toEqual({ a: "D" });
    expect(okOut(r, { a: "" })).toEqual({ a: "D" });
    expect(okOut(r, { a: 0 })).toEqual({ a: 0 });
    expect(okOut(r, { a: false })).toEqual({ a: false });
  });
  test("default is transformed like a source value", () => {
    expect(okOut([{ source_field: "a", target_field: "a", transform: "upper", default_if_empty: "x" }], {})).toEqual({ a: "X" });
    expect(okOut([{ source_field: "a", target_field: "a", transform: "coerce", transform_args: { type: "number" }, default_if_empty: "5" }], {}))
      .toEqual({ a: 5 });
  });
  test("required: empty → error; 0 and false are values", () => {
    const r = [{ source_field: "a", target_field: "a", required: 1 }];
    for (const v of [undefined, null, ""]) expect(errs(r, { a: v })[0]).toContain("required field 'a' is empty");
    expect(okOut(r, { a: 0 })).toEqual({ a: 0 });
    expect(okOut([{ source_field: "a", target_field: "a", required: true }], { a: false })).toEqual({ a: false });
  });
  test("required is satisfied by a default", () => {
    expect(okOut([{ source_field: "a", target_field: "a", required: true, default_if_empty: "d" }], {})).toEqual({ a: "d" });
  });
  test("required checks the transformed value (trim to empty fails)", () => {
    expect(errs([{ source_field: "a", target_field: "a", transform: "trim", required: true }], { a: "   " }).length).toBe(1);
  });
});

describe("unmapped-field policy", () => {
  const src = { id: "1", first: "Ada", last: "L", addr: { city: "X" }, extra: "e" };
  const rules = [
    { source_field: "id", target_field: "externalId" },
    { source_field: "first", target_field: "name", transform: "concat", transform_args: { parts: ["first", "last"], sep: " " } },
    { source_field: "*", target_field: "city", transform: "json_path", transform_args: { path: "$.addr.city" } },
  ];
  test("ignore drops unmapped fields", () => {
    expect(okOut(rules, src)).toEqual({ externalId: "1", name: "Ada L", city: "X" });
  });
  test("store copies only truly unmapped fields (concat parts and json_path roots count as mapped)", () => {
    expect(okOut(rules, src, { unmapped_field_policy: "store" })).toEqual({ externalId: "1", name: "Ada L", city: "X", extra: "e" });
  });
  test("store never overwrites a mapped target", () => {
    const out = okOut([{ source_field: "a", target_field: "b", transform: "upper" }], { a: "x", b: "raw" }, { unmapped_field_policy: "store" });
    expect(out).toEqual({ b: "X" });
  });
  test("error lists only truly unmapped fields", () => {
    const e = errs(rules, src, { unmapped_field_policy: "error" });
    expect(e).toEqual(["unmapped fields: extra"]);
  });
  test("error policy passes when every field is consumed", () => {
    const { extra: _drop, ...rest } = src;
    expect(run(rules, rest, { unmapped_field_policy: "error" }).ok).toBe(true);
  });
});

describe("prototype-pollution safety", () => {
  test("forbidden target / source field names are per-record errors", () => {
    expect(errs([{ source_field: "a", target_field: "__proto__" }], { a: { polluted: 1 } })[0]).toContain("not allowed");
    expect(errs([{ source_field: "constructor", target_field: "c" }], {})[0]).toContain("not allowed");
    expect(errs([{ source_field: "a", target_field: "prototype" }], { a: 1 })[0]).toContain("not allowed");
  });
  test("an own __proto__ key in the source record (from JSON) does not pollute", () => {
    const src = JSON.parse('{"id":"1","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}');
    for (const policy of ["ignore", "store", "error"] as const) {
      const r = run([{ source_field: "id", target_field: "id" }], src, { unmapped_field_policy: policy });
      if (r.ok) {
        expect(Object.prototype.hasOwnProperty.call(r.out, "__proto__")).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(r.out, "constructor")).toBe(false);
        expect(Object.getPrototypeOf(r.out)).toBe(Object.prototype);
      }
    }
    expect(({} as any).polluted).toBeUndefined();
    expect((Object.prototype as any).polluted).toBeUndefined();
  });
  test("output is a plain object", () => {
    const out = okOut([{ source_field: "a", target_field: "a" }], { a: 1 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(JSON.stringify(out)).toBe('{"a":1}');
  });
  test("non-object source record is rejected", () => {
    const t = compileTransform(meta(), [rule({})]);
    expect(t.apply(null as any).ok).toBe(false);
    expect(t.apply([] as any).ok).toBe(false);
    expect(t.apply("x" as any).ok).toBe(false);
  });
  test("isForbiddenKey / readPath", () => {
    expect(isForbiddenKey("__proto__")).toBe(true);
    expect(isForbiddenKey("constructor")).toBe(true);
    expect(isForbiddenKey("prototype")).toBe(true);
    expect(isForbiddenKey("proto")).toBe(false);
    expect(readPath({ a: { b: 1 } }, "$.a.b")).toBe(1);
    expect(readPath({ a: { b: 1 } }, "a.b")).toBe(1);
    expect(readPath({ a: 1 }, "")).toEqual({ a: 1 });
    expect(readPath({ a: 1 }, "$.a.b.c")).toBeUndefined();
    expect(() => readPath({}, "$.__proto__.polluted")).toThrow();
    expect(() => readPath({}, "constructor")).toThrow();
  });
});

describe("parseJsonIfString", () => {
  test("parses strings, passes objects, null on bad JSON or nullish", () => {
    expect(parseJsonIfString('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonIfString({ a: 1 })).toEqual({ a: 1 });
    expect(parseJsonIfString("{bad")).toBeNull();
    expect(parseJsonIfString(null)).toBeNull();
    expect(parseJsonIfString(undefined)).toBeNull();
  });
});
