// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Drift facts of an n8n workflow (Phase 3): what the workflow actually does,
// reduced to normalised facts the drift check compares with the design.
// Pure: no network, no database. It reads the RAW workflow definition (the Git
// export redacts webhook paths and drops ids) but returns only trigger kinds,
// schedules, host names, credential references, field names and identifier
// tokens. No parameter values, code, URLs with paths or secrets leave here.
import type { DriftFacts, DriftTriggerKind } from "./types.ts";

type Json = Record<string, any>;

const HOST_KEYS = new Set(["url", "baseurl", "host", "hostname"]);
const MAX_TOKENS = 20000;
const MAX_ITEMS = 500;
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

function str(v: unknown, max = 255): string {
  return typeof v === "string" ? v.slice(0, max) : v == null ? "" : String(v).slice(0, max);
}

function shortType(t: string): string {
  const i = t.lastIndexOf(".");
  return i >= 0 ? t.slice(i + 1) : t;
}

/**
 * Host of a URL-ish value. n8n expressions start with "=": a static prefix
 * before the first {{ (e.g. "=https://api.example.com/{{ $json.id }}") still
 * names the host; a value whose host part is itself an expression does not.
 */
export function hostOf(raw: string): { host: string } | { reason: "expression" | "invalid" } | null {
  let v = raw.trim();
  if (v === "") return null;
  let isExpr = false;
  if (v.startsWith("=")) { isExpr = true; v = v.slice(1).trim(); }
  const brace = v.indexOf("{{");
  if (brace >= 0) { isExpr = true; v = v.slice(0, brace); }
  if (v === "") return isExpr ? { reason: "expression" } : null;
  // A relative path ("/api/items") names no host.
  if (v.startsWith("/")) return { reason: "invalid" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `http://${v}`;
  // The host must be complete before the expression starts: "https://api.{{x}}"
  // or "https://{{x}}" cannot be checked.
  const afterScheme = withScheme.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  // Only when an expression follows: "=https://api.example.com" (expression mode,
  // static text) still names its host.
  if (brace >= 0 && !/[/:?#]/.test(afterScheme)) return { reason: "expression" };
  try {
    const u = new URL(withScheme);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!h || h.includes("{") || h.includes("}")) return { reason: isExpr ? "expression" : "invalid" };
    return { host: h };
  } catch {
    return { reason: isExpr ? "expression" : "invalid" };
  }
}

function walk(v: unknown, fn: (key: string, value: unknown) => void, key = "", depth = 0): void {
  if (depth > 12) return;
  if (Array.isArray(v)) { for (const x of v) walk(x, fn, key, depth + 1); return; }
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Json)) {
      fn(k, x);
      walk(x, fn, k, depth + 1);
    }
  }
}

function triggerOf(node: Json): DriftFacts["triggers"][number] | null {
  const type = str(node.type, 128);
  const t = shortType(type).toLowerCase();
  const p: Json = node.parameters && typeof node.parameters === "object" ? node.parameters : {};
  const base = { nodeName: str(node.name), nodeType: type, cron: null as string | null, intervalText: null as string | null, webhookMethod: null as string | null };
  const make = (kind: DriftTriggerKind, extra: Partial<typeof base> = {}) => ({ kind, ...base, ...extra });

  if (t === "scheduletrigger") {
    const rules: Json[] = Array.isArray(p.rule?.interval) ? p.rule.interval : [];
    const crons = rules.filter((r) => r?.field === "cronExpression" && typeof r.expression === "string").map((r) => str(r.expression).trim());
    const others = rules.filter((r) => r?.field !== "cronExpression").map((r) => intervalText(r));
    return make("schedule", {
      cron: crons.length === 1 && others.length === 0 ? crons[0]! : null,
      intervalText: [...crons.map((c) => `cron ${c}`), ...others].join("; ").slice(0, 255) || "every day",
    });
  }
  if (t === "cron") {
    // Legacy Cron node: triggerTimes.item[] with mode + optional cronExpression.
    const items: Json[] = Array.isArray(p.triggerTimes?.item) ? p.triggerTimes.item : [];
    const custom = items.filter((i) => i?.mode === "custom" && typeof i.cronExpression === "string").map((i) => str(i.cronExpression).trim());
    return make("schedule", {
      cron: custom.length === 1 && items.length === 1 ? custom[0]! : null,
      intervalText: items.map((i) => (i?.mode === "custom" ? `cron ${str(i.cronExpression)}` : str(i?.mode, 32))).join("; ").slice(0, 255) || null,
    });
  }
  if (t === "webhook" || t === "formtrigger") {
    return make("webhook", { webhookMethod: t === "webhook" ? str(p.httpMethod || "GET", 16).toUpperCase() : "POST" });
  }
  if (t === "manualtrigger" || t === "start") return make("manual");
  if (t === "executeworkflowtrigger") return make("sub_workflow");
  if (p.pollTimes != null) return make("poll", { intervalText: pollText(p.pollTimes) });
  if (t.endsWith("trigger")) return make("other");
  return null;
}

function intervalText(r: Json): string {
  const field = str(r?.field, 32) || "days";
  const n = r?.[`${field}Interval`];
  return n != null ? `every ${n} ${field}` : `every ${field.replace(/s$/, "")}`;
}

function pollText(pt: Json): string | null {
  const items: Json[] = Array.isArray(pt?.item) ? pt.item : [];
  return items.map((i) => str(i?.mode, 32)).filter(Boolean).join("; ").slice(0, 255) || null;
}

/** Field names a node sets or renames (Set v1-v3.4, Rename Keys). */
function fieldNamesOf(node: Json): string[] {
  const p: Json = node.parameters && typeof node.parameters === "object" ? node.parameters : {};
  const out: string[] = [];
  const t = shortType(str(node.type, 128)).toLowerCase();
  if (t === "set") {
    for (const a of p.assignments?.assignments ?? []) if (a?.name) out.push(str(a.name));
    for (const a of p.fields?.values ?? []) if (a?.name) out.push(str(a.name));
    for (const group of Object.values((p.values ?? {}) as Json)) {
      if (Array.isArray(group)) for (const a of group) if (a?.name) out.push(str(a.name));
    }
  }
  if (t === "renamekeys") {
    for (const k of p.keys?.key ?? []) if (k?.newKey) out.push(str(k.newKey));
  }
  return out;
}

export function n8nDriftFacts(raw: Json): DriftFacts {
  const nodes: Json[] = Array.isArray(raw.nodes) ? raw.nodes : [];
  const facts: DriftFacts = {
    workflowId: str(raw.id, 128),
    name: str(raw.name),
    active: typeof raw.active === "boolean" ? raw.active : null,
    versionId: typeof raw.versionId === "string" && raw.versionId ? raw.versionId.slice(0, 128) : null,
    triggers: [], hosts: [], unresolvedUrls: [], credentials: [], fieldNames: [], textTokens: [],
  };
  const tokens = new Set<string>();
  const fields = new Set<string>();
  const hostSeen = new Set<string>();

  for (const node of nodes) {
    if (!node || typeof node !== "object" || node.disabled === true) continue;
    const type = str(node.type, 128);
    const short = shortType(type).toLowerCase();
    if (short === "stickynote") continue;
    const nodeName = str(node.name);

    const trig = triggerOf(node);
    if (trig && facts.triggers.length < MAX_ITEMS) facts.triggers.push(trig);

    // Hosts: any parameter named url / baseUrl / host / hostname.
    walk(node.parameters, (key, value) => {
      if (!HOST_KEYS.has(key.toLowerCase()) || typeof value !== "string") return;
      const h = hostOf(value);
      if (h == null) return;
      if ("host" in h) {
        const k = `${h.host}\u0000${nodeName}`;
        if (!hostSeen.has(k) && facts.hosts.length < MAX_ITEMS) {
          hostSeen.add(k);
          facts.hosts.push({ host: h.host, nodeName, nodeType: type, source: key === "url" && short === "httprequest" ? "url" : "parameter" });
        }
      } else if (facts.unresolvedUrls.length < MAX_ITEMS) {
        facts.unresolvedUrls.push({ nodeName, reason: h.reason });
      }
    });

    // Credential references (never values).
    if (node.credentials && typeof node.credentials === "object") {
      for (const [ctype, ref] of Object.entries(node.credentials as Json)) {
        if (facts.credentials.length >= MAX_ITEMS) break;
        const r = (ref ?? {}) as Json;
        facts.credentials.push({
          type: str(ctype, 128),
          id: r.id != null && r.id !== "" ? str(r.id, 128) : null,
          name: typeof r.name === "string" && r.name ? str(r.name) : null,
          nodeName,
        });
      }
    }

    for (const f of fieldNamesOf(node)) fields.add(f);

    // Identifier tokens from every string parameter (Code, JSON bodies, expressions).
    walk(node.parameters, (_key, value) => {
      if (typeof value !== "string" || tokens.size >= MAX_TOKENS) return;
      for (const m of value.slice(0, 200_000).matchAll(IDENT)) {
        tokens.add(m[0].toLowerCase());
        if (tokens.size >= MAX_TOKENS) break;
      }
    });
  }
  facts.fieldNames = [...fields].slice(0, MAX_ITEMS);
  facts.textTokens = [...tokens];
  if (tokens.size >= MAX_TOKENS) facts.tokensTruncated = true;
  return facts;
}
