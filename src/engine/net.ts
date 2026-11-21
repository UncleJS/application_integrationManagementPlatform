// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// Outbound HTTP for connectors. Every request the engine makes to a
// customer-configured URL goes through safeFetch so that:
//   - only http/https are allowed;
//   - the hostname is resolved first and EVERY resolved address must be a
//     public unicast address (loopback, RFC1918, link-local, unique-local,
//     CGNAT, metadata, multicast, reserved and IPv4-in-IPv6 forms of those are
//     refused) unless `host:port` is listed in IMP_OUTBOUND_ALLOWLIST;
//   - redirects are followed manually (max 5) and every hop is re-checked;
//     credentials headers are dropped when a redirect changes origin;
//   - the whole exchange (DNS + connect + body) is bounded by a timeout;
//   - the response body is stream-read with a byte cap.
// Known limit: the check happens before fetch() re-resolves the name, so a DNS
// rebinding attacker with a very low TTL could still race it. The allow-list
// plus network egress policy remain the primary control for production.

export type OutboundErrorCategory =
  | "invalid_url" | "blocked" | "dns" | "timeout" | "network" | "too_large" | "redirect";

export class OutboundError extends Error {
  constructor(public category: OutboundErrorCategory, message: string) {
    super(message);
    this.name = "OutboundError";
  }
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const SENSITIVE_HEADERS = ["authorization", "x-api-key", "cookie", "proxy-authorization"];

function envInt(name: string, dflt: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
}

export function outboundDefaults(): { timeoutMs: number; maxBytes: number } {
  return {
    timeoutMs: envInt("IMP_OUTBOUND_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
    maxBytes: envInt("IMP_OUTBOUND_MAX_BYTES", DEFAULT_MAX_BYTES),
  };
}

function allowlist(): Set<string> {
  return new Set(
    String(process.env.IMP_OUTBOUND_ALLOWLIST ?? "")
      .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
}

function hostPortOf(u: URL): { host: string; port: string } {
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  return { host, port };
}

// ───────────────────────── address classification ─────────────────────────

export function parseIPv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

export function parseIPv6(input: string): number[] | null {
  let s = input.split("%")[0] ?? "";
  let tail4: number[] | null = null;
  if (s.includes(".")) {
    const lastColon = s.lastIndexOf(":");
    if (lastColon < 0) return null;
    tail4 = parseIPv4(s.slice(lastColon + 1));
    if (!tail4) return null;
    s = s.slice(0, lastColon + 1) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  }
  const bytes: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push((n >> 8) & 0xff, n & 0xff);
  }
  if (bytes.length !== 16) return null;
  if (tail4) { bytes[12] = tail4[0]!; bytes[13] = tail4[1]!; bytes[14] = tail4[2]!; bytes[15] = tail4[3]!; }
  return bytes;
}

export function isBlockedIPv4(b: number[]): boolean {
  const [a, c] = [b[0]!, b[1]!];
  if (a === 0) return true;                                  // 0.0.0.0/8
  if (a === 10) return true;                                 // 10/8
  if (a === 127) return true;                                // loopback
  if (a === 100 && (c & 0xc0) === 64) return true;           // 100.64/10 CGNAT
  if (a === 169 && c === 254) return true;                   // link-local + metadata
  if (a === 172 && (c & 0xf0) === 16) return true;           // 172.16/12
  if (a === 192 && c === 168) return true;                   // 192.168/16
  if (a === 192 && c === 0 && b[2] === 0) return true;       // 192.0.0/24
  if (a === 198 && (c & 0xfe) === 18) return true;           // 198.18/15 benchmarking
  if (a >= 224) return true;                                 // multicast, reserved, broadcast
  return false;
}

export function isBlockedIPv6(b: number[]): boolean {
  const zeroUpTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeroUpTo(15) && (b[15] === 0 || b[15] === 1)) return true;           // :: and ::1
  if (zeroUpTo(10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIPv4(b.slice(12)); // ::ffff:a.b.c.d
  if (zeroUpTo(12)) return isBlockedIPv4(b.slice(12));                       // ::a.b.c.d (compat)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {    // 64:ff9b::/96 NAT64, 64:ff9b:1::/48
    if (b.slice(4, 12).every((x) => x === 0)) return isBlockedIPv4(b.slice(12));
    return true;
  }
  if (b[0] === 0x20 && b[1] === 0x02) return isBlockedIPv4(b.slice(2, 6));   // 2002::/16 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true; // 2001::/32 Teredo
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true; // 100::/64 discard
  if ((b[0]! & 0xfe) === 0xfc) return true;                                  // fc00::/7 unique-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true;                 // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true;                 // fec0::/10 site-local
  if (b[0] === 0xff) return true;                                            // multicast
  return false;
}

export function isBlockedAddress(addr: string): boolean {
  const fam = isIP(addr);
  if (fam === 4) { const b = parseIPv4(addr); return !b || isBlockedIPv4(b); }
  if (fam === 6) { const b = parseIPv6(addr); return !b || isBlockedIPv6(b); }
  return true; // not an IP: refuse
}

async function withTimeout<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new OutboundError("timeout", "timed out");
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new OutboundError("timeout", "timed out"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

export async function assertUrlAllowed(u: URL, signal: AbortSignal): Promise<void> {
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new OutboundError("invalid_url", `scheme ${u.protocol} not allowed`);
  }
  if (u.username || u.password) throw new OutboundError("invalid_url", "credentials in URL not allowed");
  const { host, port } = hostPortOf(u);
  if (allowlist().has(`${host}:${port}`)) return;
  let addrs: string[];
  if (isIP(host)) {
    addrs = [host];
  } else {
    try {
      const res = await withTimeout(lookup(host, { all: true, verbatim: true }), signal);
      addrs = res.map((r) => r.address);
    } catch (e) {
      if (e instanceof OutboundError) throw e;
      throw new OutboundError("dns", "name resolution failed");
    }
  }
  if (addrs.length === 0) throw new OutboundError("dns", "name resolution returned no addresses");
  for (const a of addrs) {
    if (isBlockedAddress(a)) {
      throw new OutboundError("blocked", `destination ${host}:${port} resolves to a non-public address`);
    }
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new OutboundError("too_large", `response exceeds ${maxBytes} bytes`);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new OutboundError("too_large", `response exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

// Returns a fully-buffered Response (body already read under the byte cap), so
// callers can use .json()/.text() as usual without risk of an unbounded read.
export async function safeFetch(url: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const d = outboundDefaults();
  const timeoutMs = opts.timeoutMs ?? d.timeoutMs;
  const maxBytes = opts.maxBytes ?? d.maxBytes;
  const signal = AbortSignal.timeout(timeoutMs);

  let current: URL;
  try { current = new URL(url); } catch { throw new OutboundError("invalid_url", "invalid URL"); }
  let headers = new Headers(init.headers ?? {});
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertUrlAllowed(current, signal);
    let res: Response;
    try {
      res = await fetch(current.toString(), { ...init, method, headers, body, redirect: "manual", signal });
    } catch (e) {
      const name = (e as Error)?.name;
      if (signal.aborted || name === "TimeoutError" || name === "AbortError") {
        throw new OutboundError("timeout", `timed out after ${timeoutMs} ms`);
      }
      throw new OutboundError("network", "connection failed");
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      let next: URL;
      try { next = new URL(res.headers.get("location")!, current); } catch {
        throw new OutboundError("redirect", "invalid redirect location");
      }
      if (next.origin !== current.origin) {
        headers = new Headers(headers);
        for (const h of SENSITIVE_HEADERS) headers.delete(h);
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET"; body = undefined; headers.delete("content-type");
      }
      current = next;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readCapped(res, maxBytes);
    } catch (e) {
      if (e instanceof OutboundError) throw e;
      if (signal.aborted) throw new OutboundError("timeout", `timed out after ${timeoutMs} ms`);
      throw new OutboundError("network", "connection failed while reading body");
    }
    return new Response(bytes as unknown as BodyInit, { status: res.status, statusText: res.statusText, headers: res.headers });
  }
  throw new OutboundError("redirect", `more than ${MAX_REDIRECTS} redirects`);
}

// Short, non-leaky description for reports and dead letters.
export function describeOutboundError(e: unknown): string {
  if (e instanceof OutboundError) {
    if (e.category === "blocked") return "blocked: destination is not a permitted public address";
    if (e.category === "too_large") return `too_large: ${e.message}`;
    if (e.category === "timeout") return "timeout";
    return e.category;
  }
  return "network";
}
