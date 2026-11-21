#!/usr/bin/env bun
// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import mysql from "mysql2/promise";

const MIGRATIONS_DIR = new URL("../src/db/migrations/", import.meta.url).pathname;

async function ensureMigrationsTable(conn: mysql.Connection): Promise<void> {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name           VARCHAR(255) PRIMARY KEY,
      applied_at_UTC DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
    ) ENGINE=InnoDB
  `);
}

async function appliedSet(conn: mysql.Connection): Promise<Set<string>> {
  const [rows] = await conn.query<mysql.RowDataPacket[]>("SELECT name FROM schema_migrations");
  return new Set(rows.map((r) => String(r.name)));
}

// Statement splitter. Handles `-- ` / `#` line comments, `/* */` block
// comments, and '…' "…" `…` quoted text including backslash escapes and
// doubled-quote escapes ('it''s'). No DELIMITER / stored-program support —
// migrations must not define procedures or triggers.
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "";
  let quote: "'" | '"' | "`" | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (quote) {
      buf += c;
      if (c === "\\" && quote !== "`" && i + 1 < sql.length) {
        buf += sql[++i];
        continue;
      }
      if (c === quote) {
        if (next === quote) { buf += next; i++; continue; } // doubled-quote escape
        quote = null;
      }
      continue;
    }
    if ((c === "-" && next === "-" && (sql[i + 2] === undefined || /\s/.test(sql[i + 2]!))) || c === "#") {
      while (i < sql.length && sql[i] !== "\n") i++;
      buf += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close === -1 ? sql.length : close + 1;
      buf += " ";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      quote = c;
      buf += c;
      continue;
    }
    if (c === ";") {
      const stmt = buf.trim();
      if (stmt.length > 0) out.push(stmt);
      buf = "";
      continue;
    }
    buf += c;
  }
  if (quote) throw new Error(`unterminated ${quote} quote in migration`);
  const tail = buf.trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (v == null || v === "") throw new Error(`missing required environment variable ${name}`);
  return v;
}

async function main(): Promise<void> {
  const conn = await mysql.createConnection({
    host: process.env.IMP_DB_HOST ?? "localhost",
    port: Number(process.env.IMP_DB_PORT ?? 3306),
    user: requiredEnv("IMP_DB_USER"),
    password: requiredEnv("IMP_DB_PASSWORD"),
    database: requiredEnv("IMP_DB_NAME"),
    multipleStatements: false,
    timezone: "Z",
  });
  await conn.query("SET time_zone = '+00:00'");
  await ensureMigrationsTable(conn);
  const applied = await appliedSet(conn);

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    if (applied.has(file)) {
      console.log(`[migrate] skip ${file} (already applied)`);
      continue;
    }
    console.log(`[migrate] apply ${file}`);
    const sql = await readFile(join(MIGRATIONS_DIR, file), "utf8");
    const stmts = splitStatements(sql);
    // MariaDB DDL is non-transactional: every CREATE/ALTER commits implicitly,
    // so a failed migration cannot be rolled back. On failure we record
    // nothing in schema_migrations and exit non-zero; fix the cause (and any
    // partially applied statements) before re-running.
    for (const stmt of stmts) {
      try {
        await conn.query(stmt);
      } catch (err) {
        console.error(`[migrate] FAILED in ${file} on statement:\n${stmt.slice(0, 400)}\n`, err);
        await conn.end();
        process.exit(1);
      }
    }
    await conn.query("INSERT INTO schema_migrations (name, applied_at_UTC) VALUES (?, UTC_TIMESTAMP(6))", [file]);
    console.log(`[migrate] ok ${file}`);
  }
  await conn.end();
}

if (import.meta.main) main().catch((err) => {
  console.error("[migrate] fatal", err);
  process.exit(1);
});
