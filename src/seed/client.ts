// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS

// Thin REST client used by the seed script and the genericness test. Maintains
// a session cookie across calls.

export class ImpClient {
  private cookie: string | null = null;
  constructor(private baseUrl: string) {}

  async login(email: string, password: string): Promise<void> {
    const r = await fetch(`${this.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!r.ok) throw new Error(`login failed: ${r.status} ${await r.text()}`);
    const setCookie = r.headers.get("set-cookie");
    const match = setCookie?.match(/imp_session=([^;]+)/);
    this.cookie = match ? `imp_session=${match[1]}` : null;
    if (!this.cookie) throw new Error("login did not return a session cookie");
  }

  async req<T = unknown>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    // The API refuses cookie-authenticated writes without an Origin; the
    // request's own origin is always accepted.
    const headers: Record<string, string> = { origin: new URL(this.baseUrl).origin, ...extraHeaders };
    if (body != null) headers["content-type"] = "application/json";
    if (this.cookie) headers["cookie"] = this.cookie;
    const r = await fetch(`${this.baseUrl}${path}`, {
      method, headers, body: body == null ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${text.slice(0, 400)}`);
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { return text as unknown as T; }
  }

  get<T = unknown>(path: string): Promise<T> { return this.req("GET", path); }
  post<T = unknown>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> { return this.req("POST", path, body, headers); }
  patch<T = unknown>(path: string, body?: unknown): Promise<T> { return this.req("PATCH", path, body); }

}
