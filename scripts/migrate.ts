#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Applies src/db/migrations/*.sql in name order. PostgreSQL DDL is
// transactional, so each file runs inside one transaction together with its
// schema_migrations row: a failed migration leaves nothing behind.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SQL } from "bun";

const MIGRATIONS_DIR = new URL("../src/db/migrations/", import.meta.url).pathname;

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (v == null || v === "") throw new Error(`missing required environment variable ${name}`);
  return v;
}

async function main(): Promise<void> {
  const sql = new SQL({
    adapter: "postgres",
    hostname: process.env.IMP_DB_HOST ?? "127.0.0.1",
    port: Number(process.env.IMP_DB_PORT ?? 5432),
    username: requiredEnv("IMP_DB_USER"),
    password: requiredEnv("IMP_DB_PASSWORD"),
    database: requiredEnv("IMP_DB_NAME"),
    max: 1,
    prepare: false,
    connection: { TimeZone: "UTC", application_name: "imp-migrate" },
  });
  try {
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name           varchar(255) PRIMARY KEY,
        applied_at_UTC timestamptz NOT NULL DEFAULT now()
      )`);
    const rows = (await sql.unsafe("SELECT name FROM schema_migrations")) as { name: string }[];
    const applied = new Set(rows.map((r) => r.name));

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`[migrate] skip ${file} (already applied)`);
        continue;
      }
      console.log(`[migrate] apply ${file}`);
      const text = await readFile(join(MIGRATIONS_DIR, file), "utf8");
      try {
        await sql.begin(async (tx) => {
          // No parameters, so the file may hold many statements.
          await tx.unsafe(text);
          await tx.unsafe("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        });
      } catch (err) {
        console.error(`[migrate] FAILED in ${file} (rolled back)`, err);
        process.exitCode = 1;
        return;
      }
      console.log(`[migrate] ok ${file}`);
    }
  } finally {
    await sql.close();
  }
}

if (import.meta.main) main().catch((err) => {
  console.error("[migrate] fatal", err);
  process.exit(1);
});
