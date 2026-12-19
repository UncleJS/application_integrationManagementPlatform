// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// PostgreSQL access for IMP, on Bun's built-in SQL client.
//
// The rest of the code base talks to the database only through the small
// Queryable interface below:
//
//   query<T>(sql, params)            -> T[]                rows
//   exec(sql, params)                -> { count }          rows affected
//   insertReturningId(sql, params)   -> number             appends RETURNING id
//   transaction(fn)                  -> runs fn(tx) in BEGIN/COMMIT
//
// SQL text uses `?` placeholders. They are rewritten to PostgreSQL's $1..$n
// just before the query runs, skipping string literals ('…' and E'…' with
// backslash escapes), dollar-quoted bodies ($$…$$, $tag$…$tag$), quoted
// identifiers and comments. `??` is an escaped literal `?`, so the jsonb
// operators are written `??`, `??|` and `??&`. An array parameter expands to a
// comma-separated list, so `id IN (?)` with [[1, 2, 3]] works; an empty array
// becomes NULL (`IN (NULL)` matches nothing). An empty array right after
// `NOT IN (` throws instead, because `NOT IN (NULL)` is never true either and
// would silently match nothing where the caller meant "everything". jsonb
// values are therefore always passed as JSON *strings* (JSON.stringify), never
// as JS arrays.
//
// PostgreSQL folds unquoted identifiers to lower case, so a column declared as
// created_at_UTC is stored as created_at_utc. The only mixed-case identifiers
// in the schema are the `_UTC` suffixes, so result keys ending in `_utc` are
// renamed back to `_UTC`. API and audit JSON keep their documented names.
//
// Type mapping (Bun defaults): int4 -> number, int8/numeric -> string (cast
// COUNT(*) to ::int where the value is used as a number), boolean -> boolean,
// timestamptz -> Date, jsonb -> parsed value.
import { SQL } from "bun";

// Fail closed: never fall back to a default user or an empty password.
function requiredEnv(name: string): string {
  const v = process.env[name];
  if (v == null || v === "") throw new Error(`missing required environment variable ${name}`);
  return v;
}

export type Row = Record<string, any>;
export type Params = readonly unknown[];

export interface Queryable {
  query<T = Row>(sql: string, params?: Params): Promise<T[]>;
  exec(sql: string, params?: Params): Promise<{ count: number }>;
  insertReturningId(sql: string, params?: Params): Promise<number>;
}

export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

// ── Placeholder rewriting ───────────────────────────────────────────────────

function isArrayParam(v: unknown): v is unknown[] {
  return Array.isArray(v);
}

const IDENT_CHAR = /[A-Za-z0-9_$]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
const NOT_IN_OPEN = /\bNOT\s+IN\s*\(\s*$/i;

/** Index just past the closing quote of a '…' literal starting at `start`. */
function skipQuoted(sqlText: string, start: number, backslashEscapes: boolean): number {
  const n = sqlText.length;
  let j = start + 1;
  while (j < n) {
    const ch = sqlText[j];
    if (backslashEscapes && ch === "\\") { j += 2; continue; }
    if (ch === "'") {
      if (sqlText[j + 1] === "'") { j += 2; continue; }
      return j + 1;
    }
    j++;
  }
  return n;
}

/**
 * Rewrite `?` placeholders to $n and flatten array parameters.
 * Exported for unit tests.
 */
export function toPg(sqlText: string, params: Params = []): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  let out = "";
  let p = 0;
  let i = 0;
  const n = sqlText.length;
  while (i < n) {
    const c = sqlText[i]!;
    const next = sqlText[i + 1];
    const prev = i > 0 ? sqlText[i - 1]! : "";
    // '…' string literal ('' is an escaped quote)
    if (c === "'") {
      const end = skipQuoted(sqlText, i, false);
      out += sqlText.slice(i, end);
      i = end;
      continue;
    }
    // E'…' escape string literal (\' and '' are escaped quotes)
    if ((c === "E" || c === "e") && next === "'" && !IDENT_CHAR.test(prev)) {
      const end = skipQuoted(sqlText, i + 1, true);
      out += sqlText.slice(i, end);
      i = end;
      continue;
    }
    // $$…$$ / $tag$…$tag$ dollar-quoted body ($1 is not a tag: tags never start with a digit)
    if (c === "$" && !IDENT_CHAR.test(prev)) {
      const m = DOLLAR_TAG.exec(sqlText.slice(i, i + 66));
      if (m) {
        const tag = m[0];
        const j = sqlText.indexOf(tag, i + tag.length);
        const end = j === -1 ? n : j + tag.length;
        out += sqlText.slice(i, end);
        i = end;
        continue;
      }
    }
    // "…" quoted identifier
    if (c === '"') {
      const j = sqlText.indexOf('"', i + 1);
      const end = j === -1 ? n : j + 1;
      out += sqlText.slice(i, end);
      i = end;
      continue;
    }
    // -- line comment
    if (c === "-" && next === "-") {
      const j = sqlText.indexOf("\n", i);
      const end = j === -1 ? n : j;
      out += sqlText.slice(i, end);
      i = end;
      continue;
    }
    // /* block comment */
    if (c === "/" && next === "*") {
      const j = sqlText.indexOf("*/", i + 2);
      const end = j === -1 ? n : j + 2;
      out += sqlText.slice(i, end);
      i = end;
      continue;
    }
    // ?? is an escaped literal ? (jsonb operators ?, ?| and ?&)
    if (c === "?" && next === "?") {
      out += "?";
      i += 2;
      continue;
    }
    if (c === "?") {
      if (p >= params.length) throw new Error(`SQL has more placeholders than parameters (${params.length})`);
      const v = params[p++];
      if (isArrayParam(v)) {
        if (v.length === 0) {
          if (NOT_IN_OPEN.test(out)) {
            throw new Error("empty array bound to NOT IN (?): NOT IN (NULL) matches no row; handle the empty case in the caller");
          }
          out += "NULL";
        } else {
          out += v.map((x) => { values.push(x === undefined ? null : x); return `$${values.length}`; }).join(", ");
        }
      } else {
        values.push(v === undefined ? null : v);
        out += `$${values.length}`;
      }
      i++;
      continue;
    }
    out += c;
    i++;
  }
  if (p !== params.length) throw new Error(`SQL has ${p} placeholders but ${params.length} parameters`);
  return { text: out, values };
}

// ── Result key mapping ──────────────────────────────────────────────────────

const UTC_SUFFIX = /_utc$/;

/**
 * Rename keys ending in `_utc` to `_UTC`. Exported for unit tests.
 *
 * Top-level keys only, and the key set of the first row decides for every row
 * (all rows of one result share their columns). Keys nested inside jsonb
 * values or json_build_object()/to_jsonb() results are NOT renamed: build such
 * objects with the `_UTC` key spelled in a string literal (e.g.
 * json_build_object('created_at_UTC', …)) when the API needs it.
 */
export function fixKeys<T>(rows: readonly Row[]): T[] {
  if (rows.length === 0) return [];
  const keys = Object.keys(rows[0]!);
  if (!keys.some((k) => UTC_SUFFIX.test(k))) return rows.slice() as T[];
  const mapped = keys.map((k) => [k, UTC_SUFFIX.test(k) ? `${k.slice(0, -4)}_UTC` : k] as const);
  return rows.map((r) => {
    const o: Row = {};
    for (const [from, to] of mapped) o[to] = r[from];
    return o as T;
  });
}

// ── Handles ─────────────────────────────────────────────────────────────────

type BunSql = InstanceType<typeof SQL>;

function wrap(h: Pick<BunSql, "unsafe">): Queryable {
  return {
    async query<T = Row>(sqlText: string, params: Params = []): Promise<T[]> {
      const { text, values } = toPg(sqlText, params);
      const rows = (await h.unsafe(text, values)) as Row[];
      return fixKeys<T>(rows);
    },
    async exec(sqlText: string, params: Params = []): Promise<{ count: number }> {
      const { text, values } = toPg(sqlText, params);
      const res = (await h.unsafe(text, values)) as unknown as { count?: number };
      return { count: Number(res.count ?? 0) };
    },
    async insertReturningId(sqlText: string, params: Params = []): Promise<number> {
      const { text, values } = toPg(`${sqlText} RETURNING id`, params);
      const rows = (await h.unsafe(text, values)) as Row[];
      const id = rows[0]?.id;
      if (id == null) throw new Error("INSERT … RETURNING id returned no row");
      return Number(id);
    },
  };
}

/** Connections in the pool. */
export const POOL_MAX = 20;

function connect(): BunSql {
  return new SQL({
    adapter: "postgres",
    hostname: process.env.IMP_DB_HOST ?? "127.0.0.1",
    port: Number(process.env.IMP_DB_PORT ?? 5432),
    username: requiredEnv("IMP_DB_USER"),
    password: requiredEnv("IMP_DB_PASSWORD"),
    database: requiredEnv("IMP_DB_NAME"),
    max: POOL_MAX,
    idleTimeout: 30,
    // Unnamed statements: parameters go over as untyped text and the server
    // casts them. With named prepared statements Bun encodes a JS string bound
    // to a jsonb parameter as a JSON *string* ("{\"a\":1}"), silently
    // double-encoding every JSON column. Verified on Bun 1.4.4 / PostgreSQL 18.
    prepare: false,
    // Every session runs in UTC (the role and the server default are UTC too).
    connection: { TimeZone: "UTC", application_name: "imp" },
  });
}

let pool: BunSql | null = null;
function sql(): BunSql {
  // Lazy, so importing this module (e.g. for types or toPg) needs no env.
  if (!pool) pool = connect();
  return pool;
}

const lazy: Pick<BunSql, "unsafe"> = {
  unsafe: ((text: string, values?: unknown[]) => sql().unsafe(text, values as any[])) as BunSql["unsafe"],
};

export const db: Db = {
  ...wrap(lazy),
  async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return (await sql().begin(async (tx) => fn(wrap(tx)))) as T;
  },
  async ping(): Promise<void> {
    await sql().unsafe("SELECT 1");
  },
  async close(): Promise<void> {
    if (pool) { const p = pool; pool = null; await p.close(); }
  },
};

/** The server's SQLSTATE for a database error (e.g. "23505"), else undefined. */
export function sqlState(e: unknown): string | undefined {
  if (e instanceof SQL.PostgresError) return e.errno;
  return undefined;
}

export const ping = (): Promise<void> => db.ping();

// Shorthands for the pool, so call sites can `import { query } from …`.
export const query = <T = Row>(sqlText: string, params?: Params): Promise<T[]> => db.query<T>(sqlText, params);
export const exec = (sqlText: string, params?: Params): Promise<{ count: number }> => db.exec(sqlText, params);
export const insertReturningId = (sqlText: string, params?: Params): Promise<number> => db.insertReturningId(sqlText, params);
export const transaction = <T>(fn: (tx: Queryable) => Promise<T>): Promise<T> => db.transaction(fn);
