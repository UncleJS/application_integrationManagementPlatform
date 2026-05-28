import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema/index.ts";

const pool = mysql.createPool({
  host: process.env.IMP_DB_HOST ?? "localhost",
  port: Number(process.env.IMP_DB_PORT ?? 3306),
  user: process.env.IMP_DB_USER ?? "imp",
  password: process.env.IMP_DB_PASSWORD ?? "",
  database: process.env.IMP_DB_NAME ?? "imp",
  timezone: "Z",
  dateStrings: false,
  decimalNumbers: true,
  connectionLimit: 20,
  // Bound the waiter queue so a burst surfaces as a clear error rather than
  // hanging requests indefinitely. waitForConnections=true keeps the normal
  // queueing behaviour up to queueLimit before mysql2 throws.
  waitForConnections: true,
  queueLimit: 50,
  multipleStatements: false,
});

// The pool's `timezone: 'Z'` option above pins date handling to UTC; we
// don't need a per-connection SET because every column is DATETIME(6) and we
// already write UTC values (UTC_TIMESTAMP(6) / Date objects). Earlier
// versions used pool.on('connection', …) for SET time_zone, but the mysql2
// promise wrapper's connection event hands you the non-promise underlying
// connection, which made the .catch() throw and pegged CPU spawning new
// connections.

export const rawPool = pool;
export const db = drizzle(pool, { schema, mode: "default" });
export type Db = typeof db;

export async function ping(): Promise<void> {
  const c = await pool.getConnection();
  try {
    await c.query("SELECT 1");
  } finally {
    c.release();
  }
}
