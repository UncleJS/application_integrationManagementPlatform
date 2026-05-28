// Test preload. Confirms required env vars are present so misconfigured runs
// fail loudly instead of dribbling cryptic SQL errors, and re-creates the
// production bootstrap admin AFTER the suite finishes — otherwise the final
// resetDb() leaves only the test admin behind and the UI can't log in until
// the container is restarted.

import { afterAll } from "bun:test";
import { bootstrapAdmin } from "../scripts/bootstrap-admin.ts";

const required = ["IMP_DB_HOST", "IMP_DB_PORT", "IMP_DB_NAME", "IMP_DB_USER", "IMP_DB_PASSWORD"];
for (const k of required) {
  if (!process.env[k]) throw new Error(`tests require env var ${k}`);
}

afterAll(async () => {
  try {
    await bootstrapAdmin();
  } catch (e) {
    console.error("[setup] failed to restore bootstrap admin:", (e as Error).message);
  }
});
