// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { createHmac } from "node:crypto";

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
    const headers: Record<string, string> = { ...extraHeaders };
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

  // Signed inbound webhook. Signature = HMAC-SHA256(secret, envCode + "." + rawBody),
  // sent as `x-imp-signature: sha256=<hex>` with `x-imp-environment: <envCode>`.
  // No session cookie: webhooks authenticate by signature only.
  async postWebhook<T = unknown>(
    projectId: number,
    endpointId: number,
    body: unknown,
    opts: { env?: string; secret: string },
  ): Promise<T> {
    const env = opts.env ?? "DEV";
    const raw = JSON.stringify(body ?? {});
    const sig = signWebhook(opts.secret, env, raw);
    const path = `/api/v1/webhooks/${projectId}/${endpointId}`;
    const r = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-imp-signature": sig, "x-imp-environment": env },
      body: raw,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`POST ${path} → ${r.status}: ${text.slice(0, 400)}`);
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { return text as unknown as T; }
  }
}

export function signWebhook(secret: string, envCode: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${envCode}.${rawBody}`).digest("hex")}`;
}
