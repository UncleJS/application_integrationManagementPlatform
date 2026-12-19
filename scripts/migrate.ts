#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Applies src/db/migrations/*.sql in name order. PostgreSQL DDL is
// transactional, so each file runs inside one transaction together with its
// schema_migrations row: a failed migration leaves nothing behind.
//
// Safety:
//   - One runner at a time: the whole run holds a session-level advisory lock
//     (pg_advisory_lock) on one dedicated connection, so two runners started
//     together (e.g. two containers booting) never apply a file twice; the
//     second waits and then finds everything applied.
//   - schema_migrations.checksum holds the sha256 of each applied file. A file
//     edited after it was applied stops the run (exit 1) before anything is
//     applied. Rows from before the column existed are backfilled from the
//     current file. An applied name without a file is reported as a warning.
//
// Usable as a module too (tests): runMigrations() throws MigrationError
// instead of exiting.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SQL } from "bun";

const MIGRATIONS_DIR = new URL("../src/db/migrations/", import.meta.url).pathname;

// Advisory lock key of the migration runner (arbitrary, constant, IMP-only).
export const MIGRATE_LOCK_KEY = 4_771_023_901;

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (v == null || v === "") throw new Error(`missing required environment variable ${name}`);
  return v;
}

export class MigrationError extends Error {}

export interface MigrateOptions {
  /** Directory of the *.sql files (default src/db/migrations). */
  dir?: string;
  log?: (msg: string) => void;
  warn?: (msg: string) => void;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
  /** Names in schema_migrations without a file in the directory. */
  missing: string[];
  /** Applied names whose NULL checksum was filled in by this run. */
  backfilled: string[];
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export async function runMigrations(opts: MigrateOptions = {}): Promise<MigrateResult> {
  const dir = opts.dir ?? MIGRATIONS_DIR;
  const log = opts.log ?? ((m: string) => console.log(`[migrate] ${m}`));
  const warn = opts.warn ?? ((m: string) => console.warn(`[migrate] WARNING ${m}`));

  const names = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const files = await Promise.all(names.map(async (name) => {
    const text = await readFile(join(dir, name), "utf8");
    return { name, text, checksum: sha256(text) };
  }));
  const byName = new Map(files.map((f) => [f.name, f] as const));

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
  const result: MigrateResult = { applied: [], skipped: [], missing: [], backfilled: [] };
  try {
    // One dedicated connection for the whole run: the session-level advisory
    // lock below belongs to it, and so do the BEGIN/COMMIT pairs.
    const conn = await sql.reserve();
    let locked = false;
    try {
      await conn.unsafe(`SELECT pg_advisory_lock(${MIGRATE_LOCK_KEY})`);
      locked = true;

      // Everything below runs under the lock, so a concurrent runner sees the
      // state this one leaves behind.
      await conn.unsafe(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name           varchar(255) PRIMARY KEY,
          applied_at_UTC timestamptz NOT NULL DEFAULT now(),
          checksum       text NULL
        )`);
      // Databases migrated before checksums existed.
      await conn.unsafe("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text NULL");

      const rows = (await conn.unsafe("SELECT name, checksum FROM schema_migrations ORDER BY name")) as
        { name: string; checksum: string | null }[];
      const applied = new Map(rows.map((r) => [r.name, r.checksum] as const));

      const mismatched: string[] = [];
      const toBackfill: string[] = [];
      for (const [name, checksum] of applied) {
        const f = byName.get(name);
        if (!f) { result.missing.push(name); continue; }
        if (checksum == null) toBackfill.push(name);
        else if (checksum !== f.checksum) mismatched.push(name);
      }
      for (const name of result.missing) warn(`${name} is recorded as applied but has no file in ${dir}`);
      if (mismatched.length > 0) {
        throw new MigrationError(
          `applied migration file(s) changed since they were applied: ${mismatched.join(", ")}. ` +
          "Never edit an applied migration; restore the original file and add a new migration instead.",
        );
      }
      for (const name of toBackfill) {
        await conn.unsafe("UPDATE schema_migrations SET checksum = $1 WHERE name = $2 AND checksum IS NULL",
          [byName.get(name)!.checksum, name]);
        result.backfilled.push(name);
        log(`recorded checksum of ${name}`);
      }

      for (const f of files) {
        if (applied.has(f.name)) {
          log(`skip ${f.name} (already applied)`);
          result.skipped.push(f.name);
          continue;
        }
        log(`apply ${f.name}`);
        await conn.unsafe("BEGIN");
        try {
          // No parameters, so the file may hold many statements.
          await conn.unsafe(f.text);
          await conn.unsafe("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [f.name, f.checksum]);
          await conn.unsafe("COMMIT");
        } catch (err) {
          await conn.unsafe("ROLLBACK").catch(() => {});
          throw new MigrationError(`FAILED in ${f.name} (rolled back): ${(err as Error)?.message ?? String(err)}`);
        }
        result.applied.push(f.name);
        log(`ok ${f.name}`);
      }
    } finally {
      if (locked) await conn.unsafe(`SELECT pg_advisory_unlock(${MIGRATE_LOCK_KEY})`).catch(() => {});
      conn.release();
    }
  } finally {
    await sql.close();
  }
  return result;
}

if (import.meta.main) {
  runMigrations().then(
    () => {},
    (err) => {
      console.error(`[migrate] ${err instanceof MigrationError ? err.message : "fatal"}`);
      if (!(err instanceof MigrationError)) console.error(err);
      process.exit(1);
    },
  );
}
