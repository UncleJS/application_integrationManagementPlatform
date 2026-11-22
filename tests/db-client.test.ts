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

  test("returns rows unchanged when no key needs mapping", () => {
    expect(fixKeys([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(fixKeys([])).toEqual([]);
  });
});
