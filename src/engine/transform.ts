// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { log } from "../shared/log.ts";

export interface FieldRule {
  source_field: string;
  source_type: string | null;
  target_field: string;
  target_type: string | null;
  transform: string;
  transform_args: any;
  required: boolean | number;
  default_if_empty: string | null;
}

export interface MappingMeta {
  id: number;
  entity: string;
  unmapped_field_policy: "ignore" | "store" | "error";
  enum_lookups_json: Record<string, Record<string, unknown>> | null;
}

export type TransformResult =
  | { ok: true; out: Record<string, unknown> }
  | { ok: false; errors: string[] };

export interface BuiltTransform {
  meta: MappingMeta;
  rules: FieldRule[];
  warnings: string[];
  apply(source: Record<string, unknown>): TransformResult;
}

export const KNOWN_TRANSFORMS = ["copy", "trim", "upper", "lower", "constant", "concat", "coerce", "enum_lookup", "json_path"] as const;

// Keys that would let a payload reach Object.prototype (or a constructor) if
// used as a property name or path segment.
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isForbiddenKey(k: string): boolean {
  return FORBIDDEN_KEYS.has(k);
}

function hasOwn(o: unknown, k: string): boolean {
  return o != null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
}

class RuleError extends Error {}

function pathSegments(path: string): string[] {
  return path.replace(/^\$\.?/, "").split(".").filter(Boolean);
}

// Own-property walk; refuses prototype-reaching segments.
export function readPath(root: unknown, path: string): unknown {
  if (!path) return root;
  let cur: unknown = root;
  for (const p of pathSegments(path)) {
    if (isForbiddenKey(p)) throw new RuleError(`path segment '${p}' is not allowed`);
    if (!hasOwn(cur, p)) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

const TRUE_STR = new Set(["true", "1", "yes"]);
const FALSE_STR = new Set(["false", "0", "no"]);

export function coerceValue(v: unknown, type: string): unknown {
  switch (type) {
    case "string":
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    case "number": {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new RuleError(`not a finite number`);
        return v;
      }
      if (typeof v === "string") {
        const s = v.trim();
        if (s === "") throw new RuleError(`empty string is not a number`);
        const n = Number(s);
        if (!Number.isFinite(n)) throw new RuleError(`'${v.slice(0, 64)}' is not a number`);
        return n;
      }
      throw new RuleError(`${typeof v} is not a number`);
    }
    case "boolean": {
      if (typeof v === "boolean") return v;
      if (typeof v === "number") {
        if (v === 1) return true;
        if (v === 0) return false;
        throw new RuleError(`${v} is not a boolean`);
      }
      if (typeof v === "string") {
        const s = v.trim().toLowerCase();
        if (TRUE_STR.has(s)) return true;
        if (FALSE_STR.has(s)) return false;
        throw new RuleError(`'${v.slice(0, 64)}' is not a boolean`);
      }
      throw new RuleError(`${typeof v} is not a boolean`);
    }
    case "date": {
      if (typeof v !== "string" && typeof v !== "number" && !(v instanceof Date)) {
        throw new RuleError(`${typeof v} is not a date`);
      }
      if (typeof v === "string" && v.trim() === "") throw new RuleError(`empty string is not a date`);
      const d = v instanceof Date ? v : new Date(v);
      if (Number.isNaN(d.getTime())) throw new RuleError(`'${String(v).slice(0, 64)}' is not a valid date`);
      return d.toISOString();
    }
    default:
      throw new RuleError(`unknown coerce type '${type}'`);
  }
}

// Pure: compiles a mapping's rules into an apply() function. No DB access, so
// it can be unit-tested directly.
export function compileTransform(meta: MappingMeta, rulesIn: FieldRule[]): BuiltTransform {
  const enumLookups = (parseJsonIfString<Record<string, Record<string, unknown>>>(meta.enum_lookups_json) ?? {});
  const rules: FieldRule[] = rulesIn.map((r) => ({ ...r, transform_args: parseJsonIfString(r.transform_args) }));
  const warnings: string[] = [];
  for (const r of rules) {
    if (!(KNOWN_TRANSFORMS as readonly string[]).includes(r.transform)) {
      warnings.push(`mapping #${meta.id}: unknown transform '${r.transform}' on target '${r.target_field}' (value passed through unchanged)`);
    }
  }

  // Source fields a rule consumes, for the unmapped-field policy: the source
  // field itself, every concat part, and the root segment of a json_path
  // applied to the whole record.
  const mapped = new Set<string>();
  for (const r of rules) {
    if (r.source_field && r.source_field !== "*") mapped.add(r.source_field);
    const args = (r.transform_args ?? {}) as Record<string, unknown>;
    if (r.transform === "concat" && Array.isArray(args.parts)) {
      for (const p of args.parts) mapped.add(String(p));
    }
    if (r.transform === "json_path" && r.source_field === "*") {
      const root = pathSegments(String(args.path ?? ""))[0];
      if (root) mapped.add(root);
    }
  }

  function transformValue(rule: FieldRule, raw: unknown, source: Record<string, unknown>): unknown {
    let v: unknown = raw;
    if ((v === undefined || v === null || v === "") && rule.default_if_empty != null) {
      v = rule.default_if_empty;
    }
    const args = (rule.transform_args ?? {}) as Record<string, unknown>;
    switch (rule.transform) {
      case "copy": break;
      case "trim": if (typeof v === "string") v = v.trim(); break;
      case "upper": if (typeof v === "string") v = v.toUpperCase(); break;
      case "lower": if (typeof v === "string") v = v.toLowerCase(); break;
      case "constant": v = args.value ?? null; break;
      case "concat": {
        const parts = Array.isArray(args.parts) ? args.parts.map(String) : [];
        v = parts.map((p) => {
          if (isForbiddenKey(p)) throw new RuleError(`concat part '${p}' is not allowed`);
          const pv = hasOwn(source, p) ? source[p] : undefined;
          return pv == null ? "" : String(pv);
        }).join(typeof args.sep === "string" ? args.sep : "");
        break;
      }
      case "coerce": {
        const t = String(args.type ?? rule.target_type ?? "string");
        if (v == null) break;
        v = coerceValue(v, t);
        break;
      }
      case "enum_lookup": {
        const tableName = String(args.table ?? rule.source_field);
        const table = hasOwn(enumLookups, tableName) ? enumLookups[tableName] : undefined;
        if (v != null && table && hasOwn(table, String(v))) v = table[String(v)];
        break;
      }
      case "json_path": {
        // The path is read from the raw value, so default_if_empty is applied
        // to the extracted value (like every other rule's input).
        v = readPath(raw, String(args.path ?? ""));
        if ((v === undefined || v === null || v === "") && rule.default_if_empty != null) v = rule.default_if_empty;
        break;
      }
      default:
        // Unknown transform: pass through (warned once at compile time).
        break;
    }
    return v;
  }

  function apply(source: Record<string, unknown>): TransformResult {
    const errors: string[] = [];
    if (source == null || typeof source !== "object" || Array.isArray(source)) {
      return { ok: false, errors: ["source record is not an object"] };
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const rule of rules) {
      if (isForbiddenKey(rule.target_field)) {
        errors.push(`target field '${rule.target_field}' is not allowed`);
        continue;
      }
      if (rule.source_field !== "*" && isForbiddenKey(rule.source_field)) {
        errors.push(`source field '${rule.source_field}' is not allowed`);
        continue;
      }
      const raw = rule.source_field === "*" ? source : (hasOwn(source, rule.source_field) ? source[rule.source_field] : undefined);
      let v: unknown;
      try {
        v = transformValue(rule, raw, source);
      } catch (e) {
        errors.push(`field '${rule.target_field}' (${rule.transform}): ${(e as Error).message}`);
        continue;
      }
      if (rule.required && (v == null || v === "")) {
        errors.push(`required field '${rule.target_field}' is empty`);
      }
      out[rule.target_field] = v;
    }
    if (meta.unmapped_field_policy === "store") {
      for (const k of Object.keys(source)) {
        if (isForbiddenKey(k) || mapped.has(k) || hasOwn(out, k)) continue;
        out[k] = source[k];
      }
    } else if (meta.unmapped_field_policy === "error") {
      const extra = Object.keys(source).filter((k) => !mapped.has(k));
      if (extra.length > 0) errors.push(`unmapped fields: ${extra.join(",")}`);
    }
    if (errors.length > 0) return { ok: false, errors };
    // Plain object for JSON / connectors (keys are already filtered).
    const plain: Record<string, unknown> = {};
    for (const k of Object.keys(out)) plain[k] = out[k];
    return { ok: true, out: plain };
  }

  return { meta, rules, warnings, apply };
}

export async function buildTransformForMapping(mappingId: number): Promise<BuiltTransform> {
  const [mRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, entity, unmapped_field_policy, enum_lookups_json FROM data_mapping WHERE id = ?", [mappingId],
  );
  const meta = mRows[0] as MappingMeta | undefined;
  if (!meta) throw new Error(`mapping #${mappingId} not found`);
  const [rRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT source_field, source_type, target_field, target_type, transform, transform_args, required, default_if_empty
       FROM field_rule WHERE mapping_id = ? AND archived_at_UTC IS NULL ORDER BY ordinal, id`, [mappingId],
  );
  const built = compileTransform(meta, rRows as unknown as FieldRule[]);
  for (const w of built.warnings) log.warn("transform warning", { mappingId, warning: w });
  return built;
}

// mysql2 returns JSON columns as strings; parse before use.
export function parseJsonIfString<T = unknown>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v === "string") {
    try { return JSON.parse(v) as T; } catch { return null; }
  }
  return v as T;
}
