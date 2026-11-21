// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import mysql from "mysql2/promise";

// Fail closed: never fall back to a default user or an empty password.
function requiredEnv(name: string): string {
  const v = process.env[name];
  if (v == null || v === "") throw new Error(`missing required environment variable ${name}`);
  return v;
}

const pool = mysql.createPool({
  host: process.env.IMP_DB_HOST ?? "localhost",
  port: Number(process.env.IMP_DB_PORT ?? 3306),
  user: requiredEnv("IMP_DB_USER"),
  password: requiredEnv("IMP_DB_PASSWORD"),
  database: requiredEnv("IMP_DB_NAME"),
  timezone: "Z",
  dateStrings: false,
  decimalNumbers: true,
  connectionLimit: 20,
  // Bound the waiter queue so a burst surfaces as a clear error rather than
  // hanging requests indefinitely.
  waitForConnections: true,
  queueLimit: 50,
  multipleStatements: false,
});

// Every pooled connection runs in UTC with a strict SQL mode, so UTC_TIMESTAMP()
// / NOW() agree and silent truncation is an error rather than data loss.
//
// The 'connection' event is registered on the underlying callback-style pool
// (pool.pool). It hands over a callback-style connection, so we use the
// callback form of query() — calling .catch() on its return value (as an
// earlier version did) threw on every connection and pegged the CPU.
const SESSION_INIT_SQL =
  "SET time_zone = '+00:00', sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'";

interface CallbackConnection {
  query(sql: string, cb: (err: Error | null) => void): unknown;
}
(pool as unknown as { pool: { on(ev: "connection", fn: (c: CallbackConnection) => void): void } }).pool.on(
  "connection",
  (c) => {
    c.query(SESSION_INIT_SQL, (err) => {
      if (err) console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "db session init failed", error: err.message }));
    });
  },
);

export const rawPool = pool;

export async function ping(): Promise<void> {
  const c = await pool.getConnection();
  try {
    await c.query("SELECT 1");
  } finally {
    c.release();
  }
}
