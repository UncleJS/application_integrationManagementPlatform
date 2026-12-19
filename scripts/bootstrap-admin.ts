#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { query } from "../src/db/client.ts";
import { hashPassword } from "../src/auth/passwords.ts";
import { withAudit } from "../src/repo/withAudit.ts";

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

// Idempotent: only inserts the bootstrap admin if THAT specific email has
// never existed. Scoped this way so a test run that seeds `admin@test.local`
// doesn't suppress creation of the real admin on subsequent startups. An
// archived account with the email is left alone: archiving the bootstrap admin
// must not be undone by the next restart (restore it in Admin › Users instead).
export type BootstrapResult = "skipped" | "exists" | "archived" | "created";

export async function bootstrapAdmin(): Promise<BootstrapResult> {
  const email = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return "skipped";
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`IMP_BOOTSTRAP_ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`);
  }
  const rows = await query<{ id: number; archived_at_UTC: string | null }>(
    "SELECT id, archived_at_UTC FROM app_user WHERE lower(email) = lower(?) ORDER BY id DESC",
    [email],
  );
  if (rows.some((r) => r.archived_at_UTC == null)) return "exists";
  if (rows.length > 0) return "archived";
  const hash = await hashPassword(password);
  await withAudit({
    actor: { kind: "system", label: "bootstrap-admin" },
    entityType: "app_user", action: "create", table: "app_user",
    run: async (conn) => ({
      id: await conn.insertReturningId(
        `INSERT INTO app_user (email, display_name, password_hash, role, login_enabled, created_at_UTC, updated_at_UTC)
         VALUES (?, ?, ?, 'admin', true, now(), now())`,
        [email, email.split("@")[0] ?? "admin", hash],
      ),
    }),
  });
  return "created";
}

async function cli(): Promise<void> {
  const email = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL;
  const result = await bootstrapAdmin();
  switch (result) {
    case "skipped":
      console.log("[bootstrap-admin] IMP_BOOTSTRAP_ADMIN_EMAIL / _PASSWORD not set; skipping");
      break;
    case "exists":
      console.log(`[bootstrap-admin] ${email} already exists; not modifying password`);
      break;
    case "archived":
      console.log(`[bootstrap-admin] ${email} exists but is archived; not recreating it (restore it in Admin › Users)`);
      break;
    case "created":
      console.log(`[bootstrap-admin] created admin user ${email}`);
      break;
  }
  process.exit(0);
}

// Run as a script only when invoked directly (bun run scripts/bootstrap-admin.ts),
// not when imported by tests.
if (import.meta.main) {
  cli().catch((err) => { console.error(err); process.exit(1); });
}
