// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Pure unit tests of the export pagination (issue 8): splitting rules for
// paragraphs, fields and tables, heading keep-with-next, spaceBefore at the
// page top, clipping of oversized rows and the page-height invariant.
import { describe, test, expect } from "bun:test";
import { paginate } from "../src/api/export/paginate.ts";
import type { MeasuredBlock, Page } from "../src/api/export/types.ts";

const H = 100; // page content height; H/4 = 25
const total = (a: number[]): number => a.reduce((s, v) => s + v, 0);
const lines = (count: number, h = 10): number[] => Array.from({ length: count }, () => h);

const head = (height = 10, spaceBefore = 0): MeasuredBlock =>
  ({ block: { kind: "heading", level: 2, text: "H" }, height, spaceBefore });
const para = (lineHeights: number[], spaceBefore = 0): MeasuredBlock =>
  ({ block: { kind: "paragraph", text: "p" }, height: total(lineHeights), spaceBefore, lineHeights });
const fields = (rowHeights: number[], spaceBefore = 0): MeasuredBlock => ({
  block: { kind: "fields", rows: rowHeights.map(() => ({ label: "k", value: "v" })) },
  height: total(rowHeights), spaceBefore, headerHeight: 0, rowHeights,
});
const table = (headerHeight: number, rowHeights: number[], spaceBefore = 0): MeasuredBlock => ({
  block: { kind: "table", columns: ["a"], rows: rowHeights.map(() => ["x"]) },
  height: headerHeight + total(rowHeights), spaceBefore, headerHeight, rowHeights,
});

/** Compact view of pages: [index, from, to, y, height] per fragment. */
const view = (pages: Page[]): number[][][] =>
  pages.map((p) => p.fragments.map((f) => [f.index, f.from, f.to, f.y, f.height]));

describe("paginate: basics", () => {
  test("no blocks -> no pages", () => {
    expect(paginate([], H)).toEqual([]);
  });

  test("spaceBefore applies mid-page and is dropped at the top of a page", () => {
    const pages = paginate([para(lines(9), 12), fields([20], 8), fields([20], 8)], H);
    // First block at the page top: no space. Second does not fit (90 + 8 + 20) -> new page, y 0.
    expect(view(pages)).toEqual([
      [[0, 0, 9, 0, 90]],
      [[1, 0, 1, 0, 20], [2, 0, 1, 28, 20]],
    ]);
  });

  test("a heading as the last block is simply placed", () => {
    const pages = paginate([para(lines(9)), head(10)], H);
    expect(view(pages)).toEqual([[[0, 0, 9, 0, 90], [1, 0, 0, 90, 10]]]);
  });
});

describe("paginate: fields and tables", () => {
  test("short block that does not fit moves whole to the next page", () => {
    // 10 left; any split would leave a 10pt piece (< H/4).
    const pages = paginate([para(lines(9)), fields([10, 10])], H);
    expect(view(pages)).toEqual([[[0, 0, 9, 0, 90]], [[1, 0, 2, 0, 20]]]);
  });

  test("split refused when the piece left on the page would be < H/4", () => {
    // 70 used, spaceBefore 5 -> 25 left: header + 1 row = 20 < 25.
    const pages = paginate([para(lines(7)), table(10, lines(4), 5)], H);
    expect(view(pages)).toEqual([[[0, 0, 7, 0, 70]], [[1, 0, 4, 0, 50]]]);
    expect(pages[1]?.fragments[0]?.repeatHeader).toBe(false);
  });

  test("split lands at the last boundary that fits", () => {
    // 45 used, 55 left: 5 rows (50) fit, tail of 3 rows (30) >= 25.
    const pages = paginate([para(lines(9, 5)), fields(lines(8))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 9, 0, 45], [1, 0, 5, 45, 50]],
      [[1, 5, 8, 0, 30]],
    ]);
  });

  test("split pulls back rows so the remainder is >= H/4", () => {
    // 55 left: 5 rows fit but would leave 20 (< 25); split after 4 rows instead.
    const pages = paginate([para(lines(9, 5)), fields(lines(7))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 9, 0, 45], [1, 0, 4, 45, 40]],
      [[1, 4, 7, 0, 30]],
    ]);
  });

  test("table header counts in both pieces of a split", () => {
    // 50 left: header 10 + 4 rows = 50; tail = header 10 + 2 rows = 30 >= 25.
    const pages = paginate([para(lines(5)), table(10, lines(6))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 5, 0, 50], [1, 0, 4, 50, 50]],
      [[1, 4, 6, 0, 30]],
    ]);
    expect(pages[0]?.fragments[1]?.repeatHeader).toBe(false);
    expect(pages[1]?.fragments[0]?.repeatHeader).toBe(true);
  });

  test("table taller than a page splits and repeats the header", () => {
    // header 10 + 10 rows of 20 = 210.
    const pages = paginate([table(10, lines(10, 20))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 4, 0, 90]],
      [[0, 4, 8, 0, 90]],
      [[0, 8, 10, 0, 50]],
    ]);
    expect(pages.map((p) => p.fragments[0]?.repeatHeader)).toEqual([false, true, true]);
  });

  test("tall block avoids a tiny last stub", () => {
    // 21 rows of 10: greedy would end with one 10pt row; pull back to 3 rows (30).
    const pages = paginate([fields(lines(21))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 10, 0, 100]],
      [[0, 10, 18, 0, 80]],
      [[0, 18, 21, 0, 30]],
    ]);
  });

  test("tall block starts on a new page when the piece left here is < H/4", () => {
    const pages = paginate([para(lines(8)), fields(lines(15))], H);
    expect(pages[0]?.fragments.map((f) => f.index)).toEqual([0]);
    expect(view(pages)[1]).toEqual([[1, 0, 10, 0, 100]]);
  });

  test("a single row taller than a page is clipped and alone; the function terminates", () => {
    const pages = paginate([para(lines(2)), table(10, [30, 250, 30])], H);
    expect(view(pages)).toEqual([
      [[0, 0, 2, 0, 20], [1, 0, 1, 20, 40]],
      [[1, 1, 2, 0, 100]],
      [[1, 2, 3, 0, 40]],
    ]);
    expect(pages[1]?.fragments[0]?.clipped).toBe(true);
    expect(pages[1]?.fragments[0]?.repeatHeader).toBe(true);
    expect(pages[2]?.fragments[0]?.clipped).toBeUndefined();
  });

  test("consecutive oversized rows each get their own clipped page", () => {
    const pages = paginate([fields([500, 500])], H);
    expect(view(pages)).toEqual([[[0, 0, 1, 0, 100]], [[0, 1, 2, 0, 100]]]);
    expect(pages.every((p) => p.fragments[0]?.clipped === true)).toBe(true);
  });
});

describe("paginate: paragraphs", () => {
  test("split keeps at least 2 lines on each side", () => {
    // 30 left: 3 lines fit, but 4-line paragraph would leave 1 -> split 2/2.
    const pages = paginate([para(lines(7)), para(lines(4))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 7, 0, 70], [1, 0, 2, 70, 20]],
      [[1, 2, 4, 0, 20]],
    ]);
  });

  test("moves whole when fewer than 2 lines would stay", () => {
    const pages = paginate([para(lines(9)), para(lines(5))], H);
    expect(view(pages)).toEqual([[[0, 0, 9, 0, 90]], [[1, 0, 5, 0, 50]]]);
  });

  test("paragraph taller than a page splits across pages", () => {
    const pages = paginate([para(lines(25))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 10, 0, 100]],
      [[0, 10, 20, 0, 100]],
      [[0, 20, 25, 0, 50]],
    ]);
  });

  test("a single line taller than a page is clipped", () => {
    const pages = paginate([para([150, 10, 10])], H);
    expect(view(pages)).toEqual([[[0, 0, 1, 0, 100]], [[0, 1, 3, 0, 20]]]);
    expect(pages[0]?.fragments[0]?.clipped).toBe(true);
  });
});

describe("paginate: headings", () => {
  test("heading moves with the first 3 lines of a long paragraph", () => {
    // 30 left: heading 10 + 3 lines 30 = 40 does not fit.
    const pages = paginate([para(lines(7)), head(10), para(lines(5))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 7, 0, 70]],
      [[1, 0, 0, 0, 10], [2, 0, 5, 10, 50]],
    ]);
  });

  test("heading stays when it and 3 lines fit; the paragraph splits after it", () => {
    const pages = paginate([para(lines(6)), head(10), para(lines(5))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 6, 0, 60], [1, 0, 0, 60, 10], [2, 0, 3, 70, 30]],
      [[2, 3, 5, 0, 20]],
    ]);
  });

  test("heading moves with a whole short paragraph", () => {
    const moved = paginate([para(lines(7)), head(10), para(lines(3))], H);
    expect(view(moved)).toEqual([[[0, 0, 7, 0, 70]], [[1, 0, 0, 0, 10], [2, 0, 3, 10, 30]]]);
    const kept = paginate([para(lines(7)), head(10), para(lines(2))], H);
    expect(view(kept)).toEqual([[[0, 0, 7, 0, 70], [1, 0, 0, 70, 10], [2, 0, 2, 80, 20]]]);
  });

  test("heading moves when less than min(table, H/4) of the next table fits", () => {
    // 30 left: heading 10 + 25 > 30.
    const pages = paginate([para(lines(7)), head(10), table(10, lines(8))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 7, 0, 70]],
      [[1, 0, 0, 0, 10], [2, 0, 8, 10, 90]],
    ]);
  });

  test("heading stays above a short table that fits whole", () => {
    // Lead is the whole table (20) because it is smaller than H/4.
    const pages = paginate([para(lines(7)), head(10), table(10, [10])], H);
    expect(view(pages)).toEqual([[[0, 0, 7, 0, 70], [1, 0, 0, 70, 10], [2, 0, 1, 80, 20]]]);
  });

  test("chained headings move together", () => {
    // 40 left: h1 alone + h2 (20) would fit, but h1 + h2 + 3 lines (50) does not.
    const pages = paginate([para(lines(6)), head(10), head(10), para(lines(4))], H);
    expect(view(pages)).toEqual([
      [[0, 0, 6, 0, 60]],
      [[1, 0, 0, 0, 10], [2, 0, 0, 10, 10], [3, 0, 4, 20, 40]],
    ]);
  });

  test("lead counts the next block's spaceBefore", () => {
    // 35 left: heading 10 + spaceBefore 6 + 20 = 36 > 35.
    const pages = paginate([para(lines(13, 5)), head(10), para(lines(2), 6)], H);
    expect(pages).toHaveLength(2);
    expect(pages[1]?.fragments.map((f) => f.index)).toEqual([1, 2]);
  });

  test("heading whose lead cannot fit even on an empty page is placed anyway", () => {
    const pages = paginate([head(90), head(10), para(lines(5))], H);
    expect(view(pages)[0]?.[0]).toEqual([0, 0, 0, 0, 90]);
    expect(pages.length).toBeGreaterThan(0);
  });
});

describe("paginate: invariants", () => {
  // Deterministic PRNG (mulberry32) so failures are reproducible.
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  test("fragments stay inside the page, cover every block in order, no empty pages", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = rng(seed);
      const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
      const blocks: MeasuredBlock[] = Array.from({ length: int(1, 25) }, () => {
        const sb = int(0, 12);
        switch (int(0, 3)) {
          case 0: return head(int(8, 30), sb);
          case 1: return para(Array.from({ length: int(1, 40) }, () => int(8, 14)), sb);
          case 2: return fields(Array.from({ length: int(1, 30) }, () => int(5, rand() < 0.05 ? 160 : 40)), sb);
          default: return table(int(8, 20), Array.from({ length: int(1, 30) }, () => int(5, rand() < 0.05 ? 160 : 40)), sb);
        }
      });
      const pages = paginate(blocks, H);
      const next = blocks.map(() => 0); // next expected `from` per block
      let last = 0;
      for (const p of pages) {
        expect(p.fragments.length).toBeGreaterThan(0);
        for (const f of p.fragments) {
          expect(f.y).toBeGreaterThanOrEqual(0);
          expect(f.y + f.height).toBeLessThanOrEqual(H + 0.01);
          expect(f.index).toBeGreaterThanOrEqual(last);
          last = f.index;
          const b = blocks[f.index]!;
          if (b.block.kind === "heading") {
            expect([f.from, f.to]).toEqual([0, 0]);
            next[f.index] = 1;
          } else {
            expect(f.from).toBe(next[f.index]!);
            expect(f.to).toBeGreaterThan(f.from);
            next[f.index] = f.to;
          }
        }
      }
      blocks.forEach((b, i) => {
        const n = b.block.kind === "heading" ? 1 : (b.lineHeights ?? b.rowHeights ?? []).length;
        expect(next[i]).toBe(n);
      });
    }
  });
});
