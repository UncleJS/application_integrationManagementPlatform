// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { db, exec as dbExec, insertReturningId, query, type Row } from "../src/db/client.ts";
import { hashPassword } from "../src/auth/passwords.ts";

// Helpers for the integration tests (files that talk to the test API and the
// test database). Unit tests must NOT import this file.
//
// Every integration test file calls setupIntegrationFile() (resetDb()) in
// beforeAll and then drives everything through the public REST API, so tests
// exercise the same code paths users hit. Direct SQL is used only to create
// users quickly (bypassing the forced password change of /admin/users) and to
// assert on stored state (audit entries, archived rows).

export const API_BASE = process.env.IMP_PUBLIC_API_BASE_URL ?? "http://localhost:28611";
// Placeholder base URLs for the designed systems. IMP never calls them.
const CRM_URL = "https://crm.example.test";
const BILLING_URL = "https://billing.example.test";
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
// TRUNCATEs every table of the *_test database (except schema_migrations), which
// is permitted only here because the data is ephemeral and the test runner owns
// the database. Do NOT copy this pattern into seed/admin scripts or runtime
// code paths. Tables are discovered from pg_tables so new migrations are
// covered automatically. Afterwards the reference rows that 0001_initial.sql
// seeds are restored, so the database looks like a freshly migrated one.
export async function resetDb(): Promise<void> {
  assertTestDb();
  await db.transaction(async (tx) => {
    const [dbRow] = await tx.query<{ db: string }>("SELECT current_database() AS db");
    if (!/_test$/.test(String(dbRow?.db ?? ""))) throw new Error(`connected to '${dbRow?.db}', not a *_test database`);
    const rows = await tx.query<{ t: string }>(
      `SELECT tablename AS t FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename`,
    );
    for (const r of rows) {
      if (!/^[a-z0-9_]+$/.test(r.t)) throw new Error(`unexpected table name '${r.t}'`);
    }
    if (rows.length > 0) {
      // One statement: CASCADE covers foreign keys, RESTART IDENTITY resets ids.
      await tx.exec(`TRUNCATE TABLE ${rows.map((r) => `"${r.t}"`).join(", ")} RESTART IDENTITY CASCADE`);
    }
    await tx.exec(
      "INSERT INTO id_sequence (project_id, entity_type, next_value) VALUES (0, 'project', 1) ON CONFLICT DO NOTHING",
    );
    await tx.exec("INSERT INTO platform_setting (id) VALUES (1) ON CONFLICT DO NOTHING");
  });
  await resetApiCaches();
  await createUser(ADMIN_EMAIL, "admin", ADMIN_PASSWORD);
}

// The test API lives for the whole run while ids restart at 1 after every
// reset, so its in-memory caches and throttles (CI throttles, parsed release
// cache, …) are cleared too. The route exists only with IMP_TEST_HOOKS=1
// (set by scripts/test.sh).
export async function resetApiCaches(): Promise<void> {
  const r = await fetch(`${API_BASE}/api/v1/__test/reset-caches`, { method: "POST" });
  if (!r.ok) {
    throw new Error(`resetting the test API caches failed (${r.status}); start the test API with IMP_TEST_HOOKS=1 (./scripts/test.sh)`);
  }
}

export async function createUser(
  email: string, role: "admin" | "editor" | "viewer" | "none", password = USER_PASSWORD, loginEnabled = true,
): Promise<number> {
  const hash = await hashPassword(password);
  return insertReturningId(
    `INSERT INTO app_user (email, display_name, password_hash, role, login_enabled, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, ?, ?, now(), now())`,
    [email, email.split("@")[0], hash, role, loginEnabled],
  );
}

export interface CallResult<T = any> { status: number; body: T; headers: Headers }

// Minimal REST client with a session cookie. `call` never throws on HTTP
// errors (returns the status); get/post/patch throw on non-2xx.
export class TestClient {
  cookie: string | null = null;
  constructor(public base = API_BASE) {}

  async call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<CallResult<T>> {
    // Browsers send Origin on unsafe requests; the API refuses cookie-
    // authenticated writes without one. Pass `origin: ""` to omit it.
    const h: Record<string, string> = { origin: ALLOWED_ORIGIN, ...headers };
    if (h.origin === "") delete h.origin;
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

// Direct SQL against the test database (PostgreSQL; `?` placeholders).
export async function q<T = Row>(sql: string, args: unknown[] = []): Promise<T[]> {
  return query<T>(sql, args);
}

export async function exec(sql: string, args: unknown[] = []): Promise<{ count: number }> {
  return dbExec(sql, args);
}

export interface BuiltProject {
  projId: number; sysA: any; sysB: any; epA: any; epB: any; conn: any; map: any; flow: any;
  fieldRules: any[];
}

// A complete two-system design (CRM → Billing customer sync) built purely via
// REST. Reused by several test files.
export async function buildProject(c: TestClient, name: string): Promise<BuiltProject> {
  const proj = await c.post("/api/v1/projects", { name });
  const projId = proj.id as number;
  const ada = await c.post(`/api/v1/projects/${projId}/people`, { displayName: "Ada Lovelace", email: "ada@x.test", notes: "Accountable" });
  await c.post(`/api/v1/projects/${projId}/raci`, { workItemType: "project", workItemId: projId, role: "A", userId: ada.id });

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
    direction: "outbound", protocol: "https", ports: "443",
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

export async function setupIntegrationFile(): Promise<void> {
  await waitForApi();
  await resetDb();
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
