#!/usr/bin/env bun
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

function splitStatements(sql: string): string[] {
  // Naïve splitter that respects single-line `--` comments and quoted strings.
  const out: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const next = sql[i + 1];
    if (!inSingle && !inDouble && !inBacktick && c === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      buf += "\n";
      continue;
    }
    if (!inDouble && !inBacktick && c === "'") inSingle = !inSingle;
    else if (!inSingle && !inBacktick && c === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && c === "`") inBacktick = !inBacktick;
    if (!inSingle && !inDouble && !inBacktick && c === ";") {
      const stmt = buf.trim();
      if (stmt.length > 0) out.push(stmt);
      buf = "";
    } else {
      buf += c;
    }
  }
  const tail = buf.trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

async function main(): Promise<void> {
  const conn = await mysql.createConnection({
    host: process.env.IMP_DB_HOST ?? "localhost",
    port: Number(process.env.IMP_DB_PORT ?? 3306),
    user: process.env.IMP_DB_USER ?? "imp",
    password: process.env.IMP_DB_PASSWORD ?? "",
    database: process.env.IMP_DB_NAME ?? "imp",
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
    for (const stmt of stmts) {
      try {
        await conn.query(stmt);
      } catch (err) {
        console.error(`[migrate] FAILED in ${file} on statement:\n${stmt.slice(0, 400)}\n`, err);
        await conn.end();
        process.exit(1);
      }
    }
    await conn.query("INSERT INTO schema_migrations (name) VALUES (?)", [file]);
    console.log(`[migrate] ok ${file}`);
  }
  await conn.end();
}

main().catch((err) => {
  console.error("[migrate] fatal", err);
  process.exit(1);
});
