// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../src/db/client.ts";
import { hashPassword } from "../src/auth/passwords.ts";

// Helpers for the integration tests (files that talk to the test API and the
// test database). Unit tests must NOT import this file.
//
// Every integration test file calls resetDb() + resetStubs() in beforeAll and
// then drives everything through the public REST API, so tests exercise the
// same code paths users hit. Direct SQL is used only to create users quickly
// (bypassing the forced password change of /admin/users) and to assert on
// engine state.

export const API_BASE = process.env.IMP_PUBLIC_API_BASE_URL ?? "http://localhost:28611";
export const CRM_URL = process.env.IMP_STUB_CRM_URL ?? "http://localhost:28602";
export const BILLING_URL = process.env.IMP_STUB_BILLING_URL ?? "http://localhost:28603";
export const ALLOWED_ORIGIN = (process.env.IMP_CORS_ORIGINS ?? "http://localhost:28600").split(",")[0]!.trim();

export const ADMIN_EMAIL = "admin@test.local";
export const ADMIN_PASSWORD = "test-admin-password";
export const USER_PASSWORD = "test-user-password";

const REQUIRED_DB_ENV = ["IMP_DB_HOST", "IMP_DB_PORT", "IMP_DB_NAME", "IMP_DB_USER", "IMP_DB_PASSWORD"];

// Refuse to touch anything but a *_test database.
export function assertTestDb(): void {
  for (const k of REQUIRED_DB_ENV) {
    if (!process.env[k]) throw new Error(`integration tests require env var ${k}`);
  }
  const db = process.env.IMP_DB_NAME ?? "";
  if (!/_test$/.test(db)) {
    throw new Error(`refusing to reset database '${db}': IMP_DB_NAME must end with _test (run ./scripts/test.sh)`);
  }
  if (!process.env.IMP_PUBLIC_API_BASE_URL) {
    throw new Error("integration tests require IMP_PUBLIC_API_BASE_URL (the test API instance)");
  }
}

// TEST-ONLY. The global standard is archive-only (no hard deletes). This helper
// TRUNCATEs every table of the *_test schema (except schema_migrations), which
// is permitted only here because the data is ephemeral and the test runner owns
// the database. Do NOT copy this pattern into seed/admin scripts or runtime
// code paths. Tables are discovered from information_schema so new migrations
// are covered automatically.
export async function resetDb(): Promise<void> {
  assertTestDb();
  const conn = await rawPool.getConnection();
  try {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS t FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> 'schema_migrations'`,
    );
    const [[dbRow]] = await conn.query<RowDataPacket[]>("SELECT DATABASE() AS db");
    if (!/_test$/.test(String(dbRow?.db ?? ""))) throw new Error(`connected to '${dbRow?.db}', not a *_test database`);
    // FOREIGN_KEY_CHECKS is per session: everything must run on this one connection.
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    try {
      for (const r of rows) await conn.query(`TRUNCATE TABLE \`${String(r.t)}\``);
    } finally {
      await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    }
  } finally {
    conn.release();
  }
  await createUser(ADMIN_EMAIL, "admin", ADMIN_PASSWORD);
}

// Restores the stub services' in-memory state (CRM reseeds c-1001..c-1003,
// Billing is emptied).
export async function resetStubs(): Promise<void> {
  for (const base of [CRM_URL, BILLING_URL]) {
    const r = await fetch(`${base}/__reset`, { method: "POST" });
    if (!r.ok) throw new Error(`stub reset failed for ${base}: ${r.status}`);
  }
}

export async function createUser(
  email: string, role: "admin" | "editor" | "viewer", password = USER_PASSWORD,
): Promise<number> {
  const hash = await hashPassword(password);
  const [res] = await rawPool.query<any>(
    `INSERT INTO app_user (email, display_name, password_hash, role, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
    [email, email.split("@")[0], hash, role],
  );
  return Number(res.insertId);
}

export interface CallResult<T = any> { status: number; body: T; headers: Headers }

// Minimal REST client with a session cookie. `call` never throws on HTTP
// errors (returns the status); get/post/patch throw on non-2xx.
export class TestClient {
  cookie: string | null = null;
  constructor(public base = API_BASE) {}

  async call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<CallResult<T>> {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    if (this.cookie) h["cookie"] = this.cookie;
    const r = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let parsed: unknown = text;
    if (text) { try { parsed = JSON.parse(text); } catch { /* keep text */ } } else parsed = undefined;
    return { status: r.status, body: parsed as T, headers: r.headers };
  }

  async login(email: string, password: string): Promise<CallResult> {
    const r = await this.call("POST", "/api/v1/auth/login", { email, password });
    const m = r.headers.get("set-cookie")?.match(/imp_session=([^;]+)/);
    if (r.status === 200 && m) this.cookie = `imp_session=${m[1]}`;
    return r;
  }

  private async ok<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (r.status < 200 || r.status >= 300) {
      throw new Error(`${method} ${path} → ${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`);
    }
    return r.body;
  }
  get<T = any>(path: string): Promise<T> { return this.ok("GET", path); }
  post<T = any>(path: string, body?: unknown): Promise<T> { return this.ok("POST", path, body ?? {}); }
  patch<T = any>(path: string, body?: unknown): Promise<T> { return this.ok("PATCH", path, body ?? {}); }
  put<T = any>(path: string, body?: unknown): Promise<T> { return this.ok("PUT", path, body ?? {}); }
}

export async function clientFor(email: string, password: string): Promise<TestClient> {
  const c = new TestClient();
  const r = await c.login(email, password);
  if (r.status !== 200) throw new Error(`login as ${email} failed: ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

export function adminClient(): Promise<TestClient> {
  return clientFor(ADMIN_EMAIL, ADMIN_PASSWORD);
}

export async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${API_BASE}/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await Bun.sleep(500);
  }
  throw new Error("API did not become reachable within 30s");
}

// Polls `fn` until it returns a truthy value or the timeout passes.
export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 20_000, label = "condition"): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(200);
  }
}

// Waits until the worker has finished a queued job; returns the job row.
export async function waitForJobDone(jobId: number, timeoutMs = 30_000): Promise<RowDataPacket> {
  return waitFor(async () => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM job_queue WHERE id = ?", [jobId]);
    const j = rows[0];
    return j && (j.status === "done" || j.status === "failed") ? j : null;
  }, timeoutMs, `job #${jobId} to finish`);
}

export async function q<T extends RowDataPacket = RowDataPacket>(sql: string, args: unknown[] = []): Promise<T[]> {
  const [rows] = await rawPool.query<T[]>(sql, args);
  return rows;
}

export async function exec(sql: string, args: unknown[] = []): Promise<ResultSetHeader> {
  const [res] = await rawPool.query<ResultSetHeader>(sql, args);
  return res;
}

export interface BuiltProject {
  projId: number; sysA: any; sysB: any; epA: any; epB: any; conn: any; map: any; flow: any;
  fieldRules: any[];
}

// A complete two-system project (CRM → Billing customer sync) built purely via
// REST. Reused by several test files.
export async function buildProject(c: TestClient, name: string): Promise<BuiltProject> {
  const proj = await c.post("/api/v1/projects", { name });
  const projId = proj.id as number;
  const ada = await c.post(`/api/v1/projects/${projId}/people`, { fullName: "Ada Lovelace", email: "ada@x", notes: "Accountable" });
  await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "project", workItemId: projId, role: "A", personId: ada.id });

  const sysA = await c.post(`/api/v1/projects/${projId}/systems`, {
    name: "CRM", role: "source", baseUrl: CRM_URL, authMethod: "api_key", sandboxAvailable: true,
  });
  const sysB = await c.post(`/api/v1/projects/${projId}/systems`, {
    name: "Billing", role: "target", baseUrl: BILLING_URL, authMethod: "api_key",
  });
  const epA = await c.post(`/api/v1/systems/${sysA.id}/endpoints`, {
    name: "List customers", mechanism: "rest", operation: "GET", pathOrResource: "/customers",
  });
  const epB = await c.post(`/api/v1/systems/${sysB.id}/endpoints`, {
    name: "Upsert customer", mechanism: "rest", operation: "POST", pathOrResource: "/customers",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epA.id, secretType: "api_key", storeLocation: "env:IMP_SYS_A_API_KEY", envVarName: "IMP_SYS_A_API_KEY",
  });
  await c.post(`/api/v1/projects/${projId}/credential-locations`, {
    endpointId: epB.id, secretType: "api_key", storeLocation: "env:IMP_SYS_B_API_KEY", envVarName: "IMP_SYS_B_API_KEY",
  });
  const conn = await c.post(`/api/v1/projects/${projId}/connections`, {
    name: "CRM → Billing", sourceEndpointId: epA.id, destEndpointId: epB.id,
    direction: "outbound", protocol: "https", ports: "28603",
    sourceHost: new URL(CRM_URL).hostname, destHost: new URL(BILLING_URL).hostname,
  });
  await c.post(`/api/v1/projects/${projId}/sor-entries`, {
    entity: "Customer", systemId: sysA.id, conflictPolicy: "source_wins",
  });
  const map = await c.post(`/api/v1/projects/${projId}/mappings`, {
    entity: "Customer", sourceEndpointId: epA.id, targetEndpointId: epB.id,
    direction: "one_way", uniqueKeyStrategy: "source_field", sourceUniqueField: "id",
    enumLookupsJson: { status: { A: "active", I: "inactive" } },
  });
  const fieldRules: any[] = [];
  for (const fr of [
    { ordinal: 1, sourceField: "id", targetField: "externalId", transform: "copy", required: true },
    { ordinal: 2, sourceField: "email", targetField: "email", transform: "trim" },
    { ordinal: 3, sourceField: "fullName", targetField: "fullName", transform: "trim" },
    { ordinal: 4, sourceField: "status", targetField: "status", transform: "enum_lookup", transformArgs: { table: "status" }, defaultIfEmpty: "active" },
  ]) {
    fieldRules.push(await c.post(`/api/v1/mappings/${map.id}/field-rules`, fr));
  }
  const flow = await c.post(`/api/v1/projects/${projId}/flows`, {
    name: "Customer sync", direction: "a_to_b", triggerType: "on_demand", operationTypes: "upsert",
  });
  await c.post(`/api/v1/flows/${flow.id}/mappings`, { id: map.id, ordinal: 1 });
  await c.post(`/api/v1/flows/${flow.id}/connections`, { id: conn.id, ordinal: 1 });
  return { projId, sysA, sysB, epA, epB, conn, map, flow, fieldRules };
}

export async function billingCustomers(): Promise<any[]> {
  const r = await fetch(`${BILLING_URL}/customers`);
  return ((await r.json()) as { items: any[] }).items;
}

// Adds/overwrites a customer in the CRM stub (stub's own upsert API).
export async function upsertCrmCustomer(body: Record<string, unknown>): Promise<void> {
  const r = await fetch(`${CRM_URL}/customers/upsert`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`CRM upsert failed: ${r.status}`);
}

export async function setupIntegrationFile(): Promise<void> {
  await waitForApi();
  await resetDb();
  await resetStubs();
}

// Clients, groups and grants via the API (admin client expected).
export async function createClient(admin: TestClient, code: string, name = code): Promise<any> {
  return admin.post("/api/v1/clients", { code, name });
}

export async function createGroup(admin: TestClient, name: string, userIds: number[] = []): Promise<any> {
  const g = await admin.post("/api/v1/admin/groups", { name });
  for (const userId of userIds) await admin.post(`/api/v1/admin/groups/${g.id}/members`, { userId });
  return g;
}

export async function grant(
  c: TestClient, scope: { clientId: number } | { projectId: number },
  principal: { userId: number } | { groupId: number }, role: string,
): Promise<any> {
  const path = "clientId" in scope ? `/api/v1/clients/${scope.clientId}/roles` : `/api/v1/projects/${scope.projectId}/roles`;
  const body = "userId" in principal
    ? { principalType: "user", userId: principal.userId, role }
    : { principalType: "group", groupId: principal.groupId, role };
  return c.post(path, body);
}
