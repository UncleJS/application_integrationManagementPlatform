// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Workflow definitions as they are committed to Git with a design release
// (Phase 2). Pure: no network, no DB.
//
// - Only the definition is kept (whitelist): id, name, nodes, connections,
//   settings and tag names. Runtime and volatile fields (active, staticData,
//   pinData, sharing, timestamps, counters) are dropped, so two exports of an
//   unchanged workflow are identical.
// - Credentials stay references ({ id, name }); n8n never returns their
//   values over the public API.
// - Values typed straight into node parameters under a sensitive-looking name
//   (password, token, API key, Authorization header, …) are replaced with
//   REDACTED, and so are sensitive-looking query parameters inside URLs
//   (?api_key=…). Webhook IDs and webhook paths are dropped or redacted,
//   because they form the workflow's public trigger URL. This is a safety
//   net, not a guarantee: secrets belong in n8n credentials, and code typed
//   into Code nodes is committed as it is.
// - Object keys are sorted, so diffs between releases stay small.

export const REDACTED = "[redacted by IMP]";
const SENSITIVE = /password|passwd|secret|token|api[-_ ]?key|authorization|private[-_ ]?key|cookie/i;

// A query parameter whose name looks sensitive, inside any string value.
const SENSITIVE_QUERY = /([?&][^=&#\s"']*(?:password|passwd|secret|token|api[-_]?key|apikey|auth|signature|sig)[^=&#\s"']*=)[^&#\s"']+/gi;

type J = unknown;

function sortKeys(v: J): J {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o: Record<string, J> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = sortKeys((v as Record<string, J>)[k]);
    return o;
  }
  return v;
}

/** Redact sensitive-looking string values in node parameters (recursive). */
export function redactParameters(v: J): J {
  if (Array.isArray(v)) return v.map(redactParameters);
  if (!v || typeof v !== "object") return v;
  const src = v as Record<string, J>;
  const out: Record<string, J> = {};
  // A { name: "Authorization", value: "Bearer …" } pair (headers, query and
  // body parameters in the HTTP Request node).
  const pairName = typeof src.name === "string" && SENSITIVE.test(src.name);
  for (const [k, val] of Object.entries(src)) {
    if (typeof val === "string" && val !== "" && (SENSITIVE.test(k) || (pairName && k === "value"))) {
      out[k] = REDACTED;
    } else if (typeof val === "string") {
      out[k] = val.replace(SENSITIVE_QUERY, `$1${REDACTED}`);
    } else {
      out[k] = redactParameters(val);
    }
  }
  return out;
}

/**
 * Paths of string values that look like secrets (Phase 4 deploy check):
 * a sensitive key, a { name: "Authorization", value } pair or a sensitive
 * query parameter. n8n expressions ("={{ … }}") are not secrets unless a
 * sensitive field embeds a quoted literal; the redaction marker is not one. Credential references may only hold id and name.
 */
const EXPR_LITERAL = /(['"`])[^'"`]{8,}\1/;

export function findSecretLikeValues(v: J, path = "", out: string[] = []): string[] {
  if (out.length >= 20) return out;
  if (Array.isArray(v)) { v.forEach((x, i) => findSecretLikeValues(x, `${path}[${i}]`, out)); return out; }
  if (!v || typeof v !== "object") return out;
  const src = v as Record<string, J>;
  const pairName = typeof src.name === "string" && SENSITIVE.test(src.name);
  for (const [k, val] of Object.entries(src)) {
    const at = path ? `${path}.${k}` : k;
    if (typeof val === "string") {
      if (val === "" || val === REDACTED) continue;
      const sensitive = SENSITIVE.test(k) || (pairName && k === "value");
      if (val.startsWith("=")) {
        // An expression is fine unless a sensitive field embeds a literal ("={{ 'Bearer sk_…' }}").
        if (sensitive && EXPR_LITERAL.test(val)) out.push(at);
        continue;
      }
      if (sensitive) out.push(at);
      else if (new RegExp(SENSITIVE_QUERY.source, "i").test(val)) out.push(at);
    } else {
      findSecretLikeValues(val, at, out);
    }
  }
  return out;
}

/** The committed form of an n8n workflow definition (see the file header). */
export function sanitizeN8nWorkflow(w: Record<string, any>): Record<string, J> {
  const nodes = Array.isArray(w.nodes) ? w.nodes : [];
  const tags = Array.isArray(w.tags)
    ? w.tags.map((t: any) => (typeof t === "string" ? t : t?.name)).filter((t: unknown) => typeof t === "string").sort()
    : [];
  return sortKeys({
    id: w.id == null ? null : String(w.id),
    name: typeof w.name === "string" ? w.name : null,
    nodes: nodes.map((n: Record<string, J>) => {
      // webhookId is the public trigger URL's id; drop it.
      const { parameters, webhookId: _webhookId, ...rest } = n ?? {};
      const params = redactParameters(parameters ?? {}) as Record<string, J>;
      if (typeof rest.type === "string" && /webhook|formtrigger/i.test(rest.type) && typeof params.path === "string" && params.path !== "") {
        params.path = REDACTED;
      }
      return { ...rest, parameters: params };
    }),
    connections: w.connections ?? {},
    settings: w.settings ?? {},
    tags,
  }) as Record<string, J>;
}
