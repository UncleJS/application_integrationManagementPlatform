// Thin fetch wrapper around the IMP API. Cookies are sent automatically (same
// origin via the Vite proxy in dev, same host in prod).

export type Json = Record<string, unknown> | unknown[] | string | number | boolean | null;

export interface ApiError extends Error { status: number; details?: unknown; }

async function request<T>(method: string, path: string, body?: Json): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body == null ? {} : { "content-type": "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
    credentials: "include",
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    const e = new Error(typeof data === "object" && data?.error ? data.error : `${method} ${path} → ${r.status}`) as ApiError;
    e.status = r.status; e.details = data;
    throw e;
  }
  return data as T;
}

export const api = {
  get: <T,>(p: string) => request<T>("GET", p),
  post: <T,>(p: string, b?: Json) => request<T>("POST", p, b),
  patch: <T,>(p: string, b?: Json) => request<T>("PATCH", p, b),
};
