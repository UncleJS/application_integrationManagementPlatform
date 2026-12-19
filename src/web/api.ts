// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Thin fetch wrapper around the IMP API. Cookies are sent automatically: the
// API process serves the built UI, so every call is same-origin.
import { useEffect, useState } from "react";

export type Json = Record<string, unknown> | unknown[] | string | number | boolean | null;

export interface ApiError extends Error { status: number; details?: unknown; }

export interface RequestOpts { signal?: AbortSignal }

// Paths that may legitimately answer 401 without meaning "go to the login
// page": the login call itself (wrong password) and the session probe.
const NO_REDIRECT_ON_401 = ["/api/v1/auth/login", "/api/v1/auth/me"];

function redirectToLogin() {
  const loc = window.location;
  if (loc.pathname === "/login") return;
  const next = encodeURIComponent(loc.pathname + loc.search);
  loc.assign(`/login?next=${next}`);
}

// The server refuses everything but me/logout/password until a temporary
// password has been replaced.
function redirectToPasswordChange() {
  if (window.location.pathname === "/account/password") return;
  window.location.assign("/account/password");
}

async function request<T>(method: string, path: string, body?: Json, opts: RequestOpts = {}): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body == null ? {} : { "content-type": "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
    credentials: "include",
    signal: opts.signal,
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    if (r.status === 401 && !NO_REDIRECT_ON_401.some((p) => path.startsWith(p))) redirectToLogin();
    if (r.status === 403 && typeof data === "object" && data?.error === "password_change_required") redirectToPasswordChange();
    const e = new Error(typeof data === "object" && data?.error ? data.error : `${method} ${path} → ${r.status}`) as ApiError;
    e.status = r.status; e.details = data;
    throw e;
  }
  return data as T;
}

export const api = {
  get: <T,>(p: string, o?: RequestOpts) => request<T>("GET", p, undefined, o),
  post: <T,>(p: string, b?: Json, o?: RequestOpts) => request<T>("POST", p, b, o),
  patch: <T,>(p: string, b?: Json, o?: RequestOpts) => request<T>("PATCH", p, b, o),
  put: <T,>(p: string, b?: Json, o?: RequestOpts) => request<T>("PUT", p, b, o),
};

export function isAbortError(e: unknown): boolean {
  return e instanceof DOMException ? e.name === "AbortError" : (e as Error | null)?.name === "AbortError";
}

export function statusOf(e: unknown): number | undefined {
  const s = (e as Partial<ApiError> | null)?.status;
  return typeof s === "number" ? s : undefined;
}

// Human-friendly message for an API error, with a hint for the statuses the
// UI can't fix by itself.
export function errorMessage(e: unknown): string {
  const msg = (e as Error | null)?.message ?? String(e);
  switch (statusOf(e)) {
    case 403: return `You don't have permission to do that (403): ${msg}`;
    case 404: return `Not found (404): ${msg}`;
    case 409: return `Conflict (409): ${msg}`;
    case 422: return `Validation failed (422): ${msg}`;
    default:  return msg;
  }
}

// Append limit/offset to a list URL.
export function withPage(url: string, limit: number, offset: number): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}limit=${limit}&offset=${offset}`;
}

// Only same-origin relative paths are allowed as a post-login target.
export function safeNext(next: string | null | undefined): string {
  if (!next) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next.startsWith("/login")) return "/";
  return next;
}

// The interactive API docs (/docs) are switched on only with IMP_API_DOCS=1 on
// the server. Probed once per page load (HEAD, no body) so the UI shows the
// "API docs" links only when they lead somewhere.
let docsProbe: Promise<boolean> | null = null;
function probeApiDocs(): Promise<boolean> {
  docsProbe ??= fetch("/docs", { method: "HEAD", credentials: "include" })
    .then((r) => r.ok)
    .catch(() => false);
  return docsProbe;
}

export function useApiDocsAvailable(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let alive = true;
    void probeApiDocs().then((v) => { if (alive) setOk(v); });
    return () => { alive = false; };
  }, []);
  return ok;
}
