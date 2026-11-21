#!/usr/bin/env bun
// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { rawPool } from "../src/db/client.ts";
import type { RowDataPacket } from "mysql2";
import { hashPassword } from "../src/auth/passwords.ts";

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

// Idempotent: only inserts the bootstrap admin if THAT specific email is
// missing. Scoped this way so a test run that seeds `admin@test.local` doesn't
// suppress creation of the real admin on subsequent startups.
export async function bootstrapAdmin(): Promise<"skipped" | "exists" | "created"> {
  const email = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return "skipped";
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`IMP_BOOTSTRAP_ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`);
  }
  const [rows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id FROM app_user WHERE email = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1",
    [email],
  );
  if (rows[0]) return "exists";
  const hash = await hashPassword(password);
  await rawPool.query(
    `INSERT INTO app_user (email, display_name, password_hash, role, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, ?, 'admin', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
    [email, email.split("@")[0] ?? "admin", hash],
  );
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
