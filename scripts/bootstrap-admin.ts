#!/usr/bin/env bun
import { rawPool } from "../src/db/client.ts";
import { hashPassword } from "../src/auth/passwords.ts";

async function main(): Promise<void> {
  const email = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) {
    console.log("[bootstrap-admin] IMP_BOOTSTRAP_ADMIN_EMAIL / _PASSWORD not set; skipping");
    process.exit(0);
  }
  const [rows] = await rawPool.query<any[]>("SELECT COUNT(*) AS n FROM app_user WHERE archived_at_UTC IS NULL");
  const n = Number(rows[0]?.n ?? 0);
  if (n > 0) {
    console.log(`[bootstrap-admin] ${n} users already exist; not creating bootstrap admin`);
    process.exit(0);
  }
  const hash = await hashPassword(password);
  await rawPool.query(
    `INSERT INTO app_user (email, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')`,
    [email, email.split("@")[0] ?? "admin", hash],
  );
  console.log(`[bootstrap-admin] created admin user ${email}`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
