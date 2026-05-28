import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";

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

export interface BuiltTransform {
  meta: MappingMeta;
  rules: FieldRule[];
  apply(source: Record<string, unknown>): { ok: true; out: Record<string, unknown> } | { ok: false; errors: string[] };
}

export async function buildTransformForMapping(mappingId: number): Promise<BuiltTransform> {
  const [mRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, entity, unmapped_field_policy, enum_lookups_json FROM data_mapping WHERE id = ?", [mappingId],
  );
  const metaMaybe = mRows[0] as MappingMeta | undefined;
  if (!metaMaybe) throw new Error(`mapping #${mappingId} not found`);
  const meta: MappingMeta = metaMaybe;
  const [rRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT source_field, source_type, target_field, target_type, transform, transform_args, required, default_if_empty
       FROM field_rule WHERE mapping_id = ? AND archived_at_UTC IS NULL ORDER BY ordinal, id`, [mappingId],
  );
  // mysql2 returns JSON columns as strings; parse before use. The same for
  // each rule's transform_args.
  const enumLookups: Record<string, Record<string, unknown>> =
    parseJsonIfString<Record<string, Record<string, unknown>>>(meta.enum_lookups_json) ?? {};
  const rules = (rRows as unknown as FieldRule[]).map((r) => ({
    ...r,
    transform_args: parseJsonIfString(r.transform_args),
  }));

  function transformValue(this: { source?: Record<string, unknown> } | undefined, rule: FieldRule, raw: unknown): unknown {
    let v: unknown = raw;
    if ((v === undefined || v === null || v === "") && rule.default_if_empty != null) {
      v = rule.default_if_empty;
    }
    switch (rule.transform) {
      case "copy": break;
      case "trim": if (typeof v === "string") v = v.trim(); break;
      case "upper": if (typeof v === "string") v = v.toUpperCase(); break;
      case "lower": if (typeof v === "string") v = v.toLowerCase(); break;
      case "constant": v = (rule.transform_args as any)?.value ?? null; break;
      case "concat": {
        const parts = ((rule.transform_args as any)?.parts ?? []) as string[];
        v = parts.map((p) => String((this as any).source?.[p] ?? "")).join((rule.transform_args as any)?.sep ?? "");
        break;
      }
      case "coerce": {
        const t = (rule.transform_args as any)?.type ?? rule.target_type ?? "string";
        if (v == null) break;
        if (t === "number") v = Number(v);
        else if (t === "string") v = String(v);
        else if (t === "boolean") v = v === "true" || v === true || v === 1 || v === "1";
        else if (t === "date") v = new Date(String(v)).toISOString();
        break;
      }
      case "enum_lookup": {
        const tableName = (rule.transform_args as any)?.table ?? rule.source_field;
        const table = enumLookups[tableName] ?? {};
        if (v != null && Object.prototype.hasOwnProperty.call(table, String(v))) v = table[String(v)];
        break;
      }
      case "json_path": {
        const path = String((rule.transform_args as any)?.path ?? "");
        v = readPath(raw, path);
        break;
      }
      default:
        // Unknown transform: leave as-is. (Engine logs a warning at run time.)
        break;
    }
    return v;
  }

  function readPath(root: unknown, path: string): unknown {
    if (!path) return root;
    const parts = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
    let cur: any = root;
    for (const p of parts) { if (cur == null) return undefined; cur = cur[p]; }
    return cur;
  }

  function apply(source: Record<string, unknown>): { ok: true; out: Record<string, unknown> } | { ok: false; errors: string[] } {
    const out: Record<string, unknown> = {};
    const errors: string[] = [];
    const ctx = { source };
    for (const rule of rules) {
      const raw = rule.source_field === "*" ? source : (source as any)[rule.source_field];
      const v = transformValue.call(ctx, rule, raw);
      if (rule.required && (v == null || v === "")) {
        errors.push(`required field '${rule.target_field}' is empty`);
      }
      out[rule.target_field] = v;
    }
    if (meta.unmapped_field_policy === "store") {
      const mapped = new Set(rules.map((r) => r.source_field));
      for (const k of Object.keys(source)) {
        if (!mapped.has(k)) out[k] = source[k];
      }
    } else if (meta.unmapped_field_policy === "error") {
      const mapped = new Set(rules.map((r) => r.source_field));
      const extra = Object.keys(source).filter((k) => !mapped.has(k));
      if (extra.length > 0) errors.push(`unmapped fields: ${extra.join(",")}`);
    }
    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, out };
  }

  return { meta, rules, apply };
}

function parseJsonIfString<T = unknown>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v === "string") {
    try { return JSON.parse(v) as T; } catch { return null; }
  }
  return v as T;
}
