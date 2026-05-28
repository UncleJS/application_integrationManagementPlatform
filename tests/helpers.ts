import { rawPool } from "../src/db/client.ts";
import { ImpClient } from "../src/seed/client.ts";
import { hashPassword } from "../src/auth/passwords.ts";

// Test helpers. Each test wipes the DB to a known-clean state and then drives
// everything through the public REST API (no SQL fixtures) so we are testing
// the same code path users hit.

const PUBLIC_TABLES = [
  "outbox_event", "audit_entry",
  "reconciliation_report", "preflight_report",
  "record_sync_log", "dead_letter",
  "flow_run_step", "flow_run", "job_queue",
  "raci_assignment",
  "firewall_rule_env_overlay", "firewall_rule_flow", "firewall_rule_connection", "firewall_rule",
  "flow_dependency", "flow_mapping", "flow_connection", "flow",
  "field_rule", "data_mapping",
  "system_of_record",
  "credential_location_env_overlay", "credential_location",
  "path_intermediary_target", "path_intermediary",
  "connection_person", "connection_env_overlay", "connection",
  "endpoint_env_overlay", "endpoint",
  "system_person", "system",
  "connectivity",
  "open_question", "assumption", "risk", "glossary_term",
  "non_functional_req", "functional_req", "business_rule", "error_handling_policy",
  "project_person", "person",
  "environment", "project",
  "app_session", "app_user",
  "id_sequence",
];

// TEST-ONLY. The global standard is archive-only (no hard deletes). This helper
// uses TRUNCATE to wipe the schema clean between integration tests, which is
// permitted only here because the data is ephemeral and the test runner owns
// the database. Do NOT copy this pattern into seed/admin scripts or runtime
// code paths.
export async function resetDb(): Promise<void> {
  await rawPool.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const t of PUBLIC_TABLES) await rawPool.query(`TRUNCATE TABLE \`${t}\``);
  await rawPool.query("SET FOREIGN_KEY_CHECKS = 1");
  await rawPool.query("INSERT INTO id_sequence (project_id, entity_type, next_value) VALUES (0, 'project', 1)");
  // Bootstrap an admin so login works.
  const hash = await hashPassword("test-admin");
  await rawPool.query(
    `INSERT INTO app_user (email, display_name, password_hash, role) VALUES ('admin@test.local', 'admin', ?, 'admin')`,
    [hash],
  );
}

export async function loggedInClient(): Promise<ImpClient> {
  const BASE = process.env.IMP_PUBLIC_API_BASE_URL ?? "http://localhost:28601";
  const c = new ImpClient(BASE);
  await c.login("admin@test.local", "test-admin");
  return c;
}

export async function waitForApi(): Promise<void> {
  const BASE = process.env.IMP_PUBLIC_API_BASE_URL ?? "http://localhost:28601";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("API did not become reachable within 30s");
}
