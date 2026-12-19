// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// The API process also serves the built web UI (src/web/dist) and guards
// cookie-authenticated changes with an Origin check. Runs against the test API
// (scripts/test.sh); it only sends HTTP requests and never touches the DB.
import { describe, test, expect } from "bun:test";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { ALLOWED_ORIGIN, API_BASE } from "./helpers.ts";

// The image builds the UI; without a build only the API checks apply.
const HAS_DIST = existsSync(new URL("../src/web/dist/index.html", import.meta.url));
const PKG_MARKER = '"devDependencies"';   // in package.json, never in the UI

// fetch() normalises "..", "%2e%2e" and friends before sending, so the
// traversal checks write the request line by hand.
async function rawGet(path: string, accept = "*/*"): Promise<{ status: number; text: string }> {
  const u = new URL(API_BASE);
  const host = u.hostname === "localhost" ? "127.0.0.1" : u.hostname;
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  return await new Promise((resolve, reject) => {
    let data = "";
    const sock = connect(port, host, () => {
      sock.write(`GET ${path} HTTP/1.1\r\nHost: ${u.host}\r\nAccept: ${accept}\r\nConnection: close\r\n\r\n`);
    });
    sock.setEncoding("utf8");
    sock.setTimeout(10_000, () => { sock.destroy(); reject(new Error(`timeout for ${path}`)); });
    sock.on("data", (c: string) => { data += c; });
    sock.on("end", () => {
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(data);
      resolve({ status: m ? Number(m[1]) : 0, text: data });
    });
    sock.on("error", reject);
  });
}

describe("web UI serving", () => {
  test.skipIf(!HAS_DIST)("GET / returns the UI's index.html with security headers", async () => {
    const r = await fetch(`${API_BASE}/`, { headers: { accept: "text/html" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type") ?? "").toContain("text/html");
    expect(r.headers.get("cache-control")).toBe("no-cache");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy") ?? "").toContain("frame-ancestors 'none'");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
    expect(await r.text()).toContain('<div id="root">');
  });

  test.skipIf(!HAS_DIST)("HEAD / answers without a body", async () => {
    const r = await fetch(`${API_BASE}/`, { method: "HEAD", headers: { accept: "text/html" } });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("");
  });

  test.skipIf(!HAS_DIST)("a client-side route gets index.html (SPA fallback)", async () => {
    const r = await fetch(`${API_BASE}/projects/1`, { headers: { accept: "text/html,application/xhtml+xml" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type") ?? "").toContain("text/html");
    expect(await r.text()).toContain('<div id="root">');
  });

  test.skipIf(!HAS_DIST)("a hashed asset is served with a long immutable cache", async () => {
    const html = await (await fetch(`${API_BASE}/`, { headers: { accept: "text/html" } })).text();
    const m = /(?:src|href)="(\/assets\/[^"]+)"/.exec(html);
    expect(m).not.toBeNull();
    const r = await fetch(`${API_BASE}${m![1]}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("a missing asset is a 404, not index.html", async () => {
    const r = await fetch(`${API_BASE}/assets/does-not-exist.js`, { headers: { accept: "text/html" } });
    expect(r.status).toBe(404);
  });

  test("unknown /api paths keep the JSON 404", async () => {
    const r = await fetch(`${API_BASE}/api/does-not-exist`, { headers: { accept: "text/html" } });
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error?: string }).error).toBe("not_found");
  });

  test("path traversal never returns repo files", async () => {
    for (const path of [
      "/../package.json",
      "/%2e%2e/package.json",
      "/%2E%2E/%2e%2e/package.json",
      "/..%2fpackage.json",
      "/assets/..%2f..%2f..%2f..%2fpackage.json",
      "/%2e%2e%5cpackage.json",
      "/index.html%00.js",
      "/.env",
    ]) {
      for (const accept of ["*/*", "text/html"]) {
        const r = await rawGet(path, accept);
        expect({ path, accept, leaked: r.text.includes(PKG_MARKER) }).toEqual({ path, accept, leaked: false });
        expect({ path, accept, ok: r.status === 200 || r.status === 400 || r.status === 404 })
          .toEqual({ path, accept, ok: true });
      }
    }
  });

  test("Vite's /@fs/ does not expose repo files", async () => {
    for (const accept of ["*/*", "text/html"]) {
      const r = await fetch(`${API_BASE}/@fs/workspace/package.json`, { headers: { accept } });
      expect([200, 404]).toContain(r.status);
      expect(await r.text()).not.toContain(PKG_MARKER);
    }
  });
});

describe("Origin check for cookie-authenticated changes", () => {
  const url = `${API_BASE}/api/v1/auth/logout`;
  const cookie = "imp_session=not-a-real-session";
  const errorOf = async (r: Response): Promise<string | undefined> => {
    try { return ((await r.json()) as { error?: string }).error; } catch { return undefined; }
  };

  test("session cookie without Origin or Referer → 403 origin_required", async () => {
    const r = await fetch(url, { method: "POST", headers: { cookie } });
    expect(r.status).toBe(403);
    expect(await errorOf(r)).toBe("origin_required");
  });

  test("foreign Origin → 403 origin_not_allowed", async () => {
    const r = await fetch(url, { method: "POST", headers: { cookie, origin: "http://evil.example.test" } });
    expect(r.status).toBe(403);
    expect(await errorOf(r)).toBe("origin_not_allowed");
  });

  test("allowed Origin, a same-host Origin or an allowed Referer pass the check", async () => {
    const own = new URL(API_BASE).origin;
    for (const headers of <Record<string, string>[]>[
      { cookie, origin: ALLOWED_ORIGIN },
      { cookie, origin: own },
      { cookie, referer: `${ALLOWED_ORIGIN}/projects` },
    ]) {
      const e = await errorOf(await fetch(url, { method: "POST", headers }));
      expect({ headers, e: e === "origin_required" || e === "origin_not_allowed" }).toEqual({ headers, e: false });
    }
  });

  test("a session cookie needs an Origin even with a Bearer header", async () => {
    const r = await fetch(url, { method: "POST", headers: { cookie, authorization: "Bearer x" } });
    expect(r.status).toBe(403);
    expect(await errorOf(r)).toBe("origin_required");
  });

  test("Bearer requests and requests without a session cookie need no Origin", async () => {
    for (const headers of <Record<string, string>[]>[{ authorization: "Bearer imp_not-a-real-token" }, {}]) {
      const e = await errorOf(await fetch(url, { method: "POST", headers }));
      expect({ headers, e: e === "origin_required" || e === "origin_not_allowed" }).toEqual({ headers, e: false });
    }
  });
});
