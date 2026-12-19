// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Unit tests for the PostgreSQL client's placeholder rewriting and key mapping.
// No database needed.
import { describe, expect, test } from "bun:test";
import { fixKeys, toPg } from "../src/db/client.ts";

describe("toPg", () => {
  test("numbers placeholders in order", () => {
    expect(toPg("SELECT * FROM t WHERE a = ? AND b = ?", [1, "x"])).toEqual({
      text: "SELECT * FROM t WHERE a = $1 AND b = $2",
      values: [1, "x"],
    });
  });

  test("expands array parameters", () => {
    expect(toPg("WHERE id IN (?) AND p = ?", [[4, 5, 6], 9])).toEqual({
      text: "WHERE id IN ($1, $2, $3) AND p = $4",
      values: [4, 5, 6, 9],
    });
  });

  test("empty array becomes NULL", () => {
    expect(toPg("WHERE id IN (?)", [[]])).toEqual({ text: "WHERE id IN (NULL)", values: [] });
  });

  test("skips ? in strings, quoted identifiers and comments", () => {
    const sql = `SELECT 'a?b', 'it''s?', "c?d" -- x?\n FROM t /* y? */ WHERE z = ?`;
    const r = toPg(sql, [7]);
    expect(r.values).toEqual([7]);
    expect(r.text).toBe(`SELECT 'a?b', 'it''s?', "c?d" -- x?\n FROM t /* y? */ WHERE z = $1`);
  });

  test("?? is an escaped literal ? (jsonb operators)", () => {
    expect(toPg("WHERE j ?? ? AND j ??| ? AND j ??& ?", ["a", "{b}", "{c}"])).toEqual({
      text: "WHERE j ? $1 AND j ?| $2 AND j ?& $3",
      values: ["a", "{b}", "{c}"],
    });
  });

  test("skips ? in dollar-quoted bodies", () => {
    const sql = "SELECT $$a?b$$, $fn$ c ? 'd' $$ ? $fn$, x FROM t WHERE z = ?";
    expect(toPg(sql, [1])).toEqual({
      text: "SELECT $$a?b$$, $fn$ c ? 'd' $$ ? $fn$, x FROM t WHERE z = $1",
      values: [1],
    });
  });

  test("a $ inside an identifier does not start a dollar quote", () => {
    expect(toPg("SELECT a$b$ FROM t WHERE z = ?", [2]).text).toBe("SELECT a$b$ FROM t WHERE z = $1");
  });

  test("skips ? in E'…' strings with backslash escapes", () => {
    const sql = "SELECT E'it\\'s ?', e'\\\\', name FROM t WHERE z = ?";
    expect(toPg(sql, [3])).toEqual({ text: "SELECT E'it\\'s ?', e'\\\\', name FROM t WHERE z = $1", values: [3] });
  });

  test("an e at the end of an identifier does not start an E string", () => {
    // Lexer-level check (not meaningful SQL): name'a\' is a standard literal
    // after an identifier, so the backslash is literal and the ? is a placeholder.
    expect(toPg("SELECT name'a\\' = ?", [4]).text).toBe("SELECT name'a\\' = $1");
  });

  test("empty array after NOT IN ( throws", () => {
    expect(() => toPg("WHERE id NOT IN (?)", [[]])).toThrow(/NOT IN/);
    expect(() => toPg("WHERE id not in(  ?)", [[]])).toThrow(/NOT IN/);
    expect(toPg("WHERE id NOT IN (?)", [[1]]).text).toBe("WHERE id NOT IN ($1)");
  });

  test("undefined becomes null", () => {
    expect(toPg("VALUES (?)", [undefined]).values).toEqual([null]);
  });

  test("count mismatch throws", () => {
    expect(() => toPg("a = ? AND b = ?", [1])).toThrow();
    expect(() => toPg("a = ?", [1, 2])).toThrow();
  });
});

describe("fixKeys", () => {
  test("renames _utc keys to _UTC and keeps the rest", () => {
    expect(fixKeys([{ id: 1, created_at_utc: "t", name: "n" }])).toEqual([
      { id: 1, created_at_UTC: "t", name: "n" },
    ]);
  });

  test("renames top-level keys only (nested json keeps its keys)", () => {
    expect(fixKeys([{ obj_utc: { inner_utc: 1 } }])).toEqual([{ obj_UTC: { inner_utc: 1 } }]);
  });

  test("returns rows unchanged when no key needs mapping", () => {
    expect(fixKeys([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(fixKeys([])).toEqual([]);
  });
});
