// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Format checks for hostname / IP address fields (systems, connections,
// connection env overlays), pure; and the outbound URL safety checks below
// (the only part that does DNS lookups).
import { lookup } from "node:dns/promises";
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

// ── Outbound URL safety (n8n and Git host API calls) ────────────────────────
//
// Two checks, used by every outbound call IMP makes to an engine or Git host:
//
//   assertTransport()        config time: https, except plain http to loopback
//                            (and, for engines, to a private IP literal).
//   assertOutboundAllowed()  call time: resolve the host name (all addresses)
//                            and refuse link-local (cloud metadata), unspecified,
//                            multicast and reserved addresses, also when written
//                            in IPv4-mapped / NAT64 / 6to4 IPv6 form. Loopback and
//                            private ranges are allowed unless
//                            IMP_OUTBOUND_BLOCK_PRIVATE=1.
//
// URL parsing (WHATWG) already turns decimal, octal and hex IPv4 hosts
// (http://2130706433/, http://0x7f.1/) into dotted quads, so the checks only
// see canonical addresses. The address check runs before fetch(); fetch then
// resolves the name again, so a DNS answer that changes between the two
// (rebinding) is not covered.

export class OutboundBlockedError extends Error {
  constructor(message: string) { super(message); this.name = "OutboundBlockedError"; }
}

/** "blocked" is never allowed; "private" only unless IMP_OUTBOUND_BLOCK_PRIVATE=1. */
export type AddressClass = "public" | "private" | "blocked";

function parseIpv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** 16 bytes for an IPv6 address (brackets and zone id allowed), else null. */
export function parseIpv6(raw: string): number[] | null {
  let s = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  const pct = s.indexOf("%");
  if (pct >= 0) s = s.slice(0, pct);
  if (isIP(s) !== 6) return null;
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  const v4 = parseIpv4(s.slice(lastColon + 1));
  if (v4) {
    tail = v4;
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const [head, rest] = s.includes("::") ? s.split("::") as [string, string] : [s, null];
  const hs = head ? head.split(":") : [];
  const rs = rest ? rest.split(":") : [];
  const fill = rest === null ? 0 : 8 - hs.length - rs.length;
  const groups = [...hs, ...Array(fill).fill("0"), ...rs].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const bytes = groups.flatMap((g) => [g >> 8, g & 0xff]);
  if (v4) bytes.splice(12, 4, ...tail);
  return bytes;
}

function classifyIpv4(b: number[]): AddressClass {
  const [a, c] = [b[0]!, b[1]!];
  if (a === 0) return "blocked";                         // 0.0.0.0/8 "this network"
  if (a === 169 && c === 254) return "blocked";          // link-local, cloud metadata
  if (a >= 224) return "blocked";                        // multicast 224/4, reserved 240/4, broadcast
  if (a === 127) return "private";                       // loopback
  if (a === 10) return "private";
  if (a === 172 && c >= 16 && c <= 31) return "private";
  if (a === 192 && c === 168) return "private";
  if (a === 100 && c >= 64 && c <= 127) return "private"; // carrier-grade NAT
  return "public";
}

function classifyIpv6(b: number[]): AddressClass {
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 16)) return "blocked";                                     // ::
  if (zero(0, 15) && b[15] === 1) return "private";                      // ::1
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return classifyIpv4(b.slice(12)); // ::ffff:a.b.c.d
  if (zero(0, 12)) return classifyIpv4(b.slice(12));                     // ::a.b.c.d (deprecated)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return classifyIpv4(b.slice(12)); // 64:ff9b::/96 NAT64
  if (b[0] === 0x20 && b[1] === 0x02) return classifyIpv4(b.slice(2, 6)); // 2002::/16 6to4
  if (b[0] === 0xff) return "blocked";                                   // multicast
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return "blocked";        // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return "private";        // fec0::/10 site-local (deprecated)
  if ((b[0]! & 0xfe) === 0xfc) return "private";                         // fc00::/7 unique local
  return "public";
}

/** Class of an IP address literal (IPv6 with or without brackets); null when not an IP. */
export function classifyAddress(ip: string): AddressClass | null {
  const v4 = parseIpv4(ip);
  if (v4) return classifyIpv4(v4);
  const v6 = parseIpv6(ip);
  return v6 ? classifyIpv6(v6) : null;
}

export function blockPrivateOutbound(): boolean {
  return process.env.IMP_OUTBOUND_BLOCK_PRIVATE === "1";
}

/** Whether an address of this class may be called (honours IMP_OUTBOUND_BLOCK_PRIVATE). */
export function addressAllowed(c: AddressClass, blockPrivate = blockPrivateOutbound()): boolean {
  return c === "public" || (c === "private" && !blockPrivate);
}

/** Loopback host: localhost (and *.localhost), 127/8 or ::1. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  const v4 = parseIpv4(h);
  if (v4) return v4[0] === 127;
  const v6 = parseIpv6(h);
  if (!v6) return false;
  if (v6.slice(0, 15).every((x) => x === 0) && v6[15] === 1) return true;
  return v6.slice(0, 10).every((x) => x === 0) && v6[10] === 0xff && v6[11] === 0xff && v6[12] === 127;
}

/**
 * Config-time transport rule for a base URL that receives a secret (API key or
 * token): https, or plain http to a loopback host. With allowPrivateHttp, http
 * is also accepted for a private (RFC 1918 / ULA) IP literal, for engines on
 * the same LAN or container network. Throws a 422 naming `field`.
 */
export function assertTransport(u: URL, field: string, opts: { allowPrivateHttp?: boolean } = {}): void {
  if (u.protocol === "https:") return;
  if (u.protocol !== "http:") throw new ValidationError(`${field} must use https`, { field });
  if (isLoopbackHost(u.hostname)) return;
  if (opts.allowPrivateHttp && classifyAddress(u.hostname) === "private") return;
  const allowed = opts.allowPrivateHttp ? "a loopback host or a private IP address" : "127.0.0.1 or localhost";
  throw new ValidationError(`${field} must use https (http only for ${allowed})`, { field });
}

type Lookup = (host: string) => Promise<string[]>;
const systemLookup: Lookup = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Call-time check before an outbound request: every address the host resolves
 * to must be allowed. Throws OutboundBlockedError (message safe to show to an
 * admin; it names the host, never the path or query).
 */
export async function assertOutboundAllowed(target: string | URL, resolve: Lookup = systemLookup): Promise<void> {
  let u: URL;
  try { u = typeof target === "string" ? new URL(target) : target; } catch { throw new OutboundBlockedError("the URL cannot be parsed"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new OutboundBlockedError(`scheme ${u.protocol} is not allowed`);
  const host = u.hostname;
  const blockPrivate = blockPrivateOutbound();
  const literal = classifyAddress(host);
  let addresses: string[];
  if (literal) {
    addresses = [host];
  } else if (host.toLowerCase() === "localhost" || host.toLowerCase().endsWith(".localhost")) {
    if (blockPrivate) throw new OutboundBlockedError(`${host} is a loopback address (IMP_OUTBOUND_BLOCK_PRIVATE=1)`);
    return;
  } else {
    try { addresses = await resolve(host); } catch { throw new OutboundBlockedError(`${host} cannot be resolved`); }
    if (addresses.length === 0) throw new OutboundBlockedError(`${host} cannot be resolved`);
  }
  for (const a of addresses) {
    const c = classifyAddress(a);
    if (c == null) throw new OutboundBlockedError(`${host} resolves to an address that cannot be checked`);
    if (!addressAllowed(c, blockPrivate)) {
      const why = c === "blocked" ? "a link-local, multicast or reserved address" : "a private or loopback address (IMP_OUTBOUND_BLOCK_PRIVATE=1)";
      throw new OutboundBlockedError(`${host} resolves to ${why}; outbound calls there are not allowed`);
    }
  }
}

// Peer address of a request accepted by a secondary Bun.serve listener that
// forwards to app.handle(): Elysia's `server` is the primary listener there,
// whose requestIP() does not know the request. The listener records it here.
export const peerIp = new WeakMap<Request, string>();
