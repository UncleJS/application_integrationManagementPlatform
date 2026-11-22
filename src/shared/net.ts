// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Format checks for hostname / IP address fields (systems, connections,
// connection env overlays). Pure functions, no DNS lookups.
import { isIP } from "node:net";
import { ValidationError } from "./errors.ts";

// IPv4 dotted-quad or IPv6 (no zone id, no CIDR suffix, no brackets).
export function isIp(s: string): boolean {
  return isIP(s) !== 0;
}

const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// RFC 1123 hostname: dot-separated labels of 1-63 letters/digits/hyphens that
// don't start or end with a hyphen, at most 253 chars. One trailing dot is ok.
export function isHostname(s: string): boolean {
  const h = s.endsWith(".") ? s.slice(0, -1) : s;
  if (h.length === 0 || h.length > 253) return false;
  return h.split(".").every((l) => LABEL.test(l));
}

// Throw a 422 for the first malformed field. undefined / null / "" are skipped
// (absent, cleared or empty values are allowed).
export function assertNetFields(
  body: Record<string, unknown>,
  keys: { hostKeys?: string[]; ipKeys?: string[] },
): void {
  for (const k of keys.hostKeys ?? []) {
    const v = body[k];
    if (typeof v === "string" && v !== "" && !isHostname(v)) {
      throw new ValidationError(`${k} must be a valid hostname (letters, digits, hyphens and dots)`, { field: k });
    }
  }
  for (const k of keys.ipKeys ?? []) {
    const v = body[k];
    if (typeof v === "string" && v !== "" && !isIp(v)) {
      throw new ValidationError(`${k} must be a valid IPv4 or IPv6 address`, { field: k });
    }
  }
}
