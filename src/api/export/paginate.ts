// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Pagination of the design export (issue 8): a pure function that places
// measured blocks top to bottom on pages of content height H and splits
// paragraphs (at lines) and fields/tables (at rows) by these rules:
// - spaceBefore is kept above a block, except at the top of a page.
// - A block that fits is placed whole.
// - fields/table: a split leaves >= H/4 on this page and carries >= H/4 over
//   (header included, it repeats on continuation pages); otherwise the block
//   moves to the next page. Blocks taller than a page split as needed, pulling
//   rows back so the last piece is not a tiny stub when possible.
// - paragraph: a split keeps at least 2 lines on each side.
// - heading: never last on a page; it moves when it and the minimum lead of
//   the next block do not fit.
// - A single row/line taller than a page is placed alone, clipped to the page.
import type { Fragment, MeasuredBlock, Page, Paginate } from "./types.ts";

/** Tolerance for float comparisons of heights (PDF points). */
const EPS = 0.01;

const sum = (a: number[], from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] ?? 0;
  return s;
};

export const paginate: Paginate = (blocks: MeasuredBlock[], H: number): Page[] => {
  const Q = H / 4; // minimum piece of a split table/fields block
  const pages: Page[] = [];
  let cur: Fragment[] = [];
  let y = 0; // used height on the current page

  const newPage = (): void => {
    if (cur.length) pages.push({ fragments: cur });
    cur = [];
    y = 0;
  };
  /** spaceBefore of block i, dropped at the top of a page. */
  const gap = (i: number): number => (cur.length ? (blocks[i]?.spaceBefore ?? 0) : 0);
  /** Height still free for block i on the current page. */
  const room = (i: number): number => H - y - gap(i);
  const put = (i: number, from: number, to: number, height: number, repeatHeader = false, clipped = false): void => {
    const top = y + gap(i);
    const f: Fragment = { index: i, from, to, y: top, height, repeatHeader };
    if (clipped) f.clipped = true;
    cur.push(f);
    y = top + height;
  };
  /** Unsplittable block: here if it fits, else on a new page, clipped if taller than a page. */
  const atomic = (i: number, h: number): void => {
    if (cur.length && h > room(i) + EPS) newPage();
    if (h > H + EPS) put(i, 0, 0, H, false, true);
    else put(i, 0, 0, h);
  };

  /** Minimum height of block j that must fit below a heading placed before it. */
  const lead = (j: number): number => {
    const b = blocks[j];
    if (!b) return 0;
    switch (b.block.kind) {
      case "heading": { // chained headings: this one plus the lead of what follows
        const next = blocks[j + 1];
        return b.height + (next ? next.spaceBefore + lead(j + 1) : 0);
      }
      case "paragraph": { // whole paragraph if <= 3 lines, else its first 3 lines
        const lines = b.lineHeights ?? [];
        return lines.length <= 3 ? b.height : sum(lines, 0, 3);
      }
      default: { // min(block, H/4), rounded up to the next row boundary so a split is allowed
        const rows = b.rowHeights ?? [];
        if (!rows.length) return b.height;
        let s = b.headerHeight ?? 0;
        for (const r of rows) {
          s += r;
          if (s >= Q - EPS) break;
        }
        return Math.min(b.height, s);
      }
    }
  };

  blocks.forEach((b, i) => {
    const kind = b.block.kind;

    if (kind === "heading") {
      const next = blocks[i + 1];
      const need = b.height + (next ? next.spaceBefore + lead(i + 1) : 0);
      // Move to a new page unless heading + lead fit; on an empty page place it anyway.
      if (cur.length && need > room(i) + EPS) newPage();
      atomic(i, b.height);
      return;
    }

    if (kind === "paragraph") {
      const lines = b.lineHeights ?? [];
      const n = lines.length;
      if (!n) return atomic(i, b.height);
      if (b.height <= room(i) + EPS) return put(i, 0, n, b.height);
      let from = 0;
      while (from < n) {
        const r = room(i);
        const rest = sum(lines, from, n);
        if (rest <= r + EPS) { put(i, from, n, rest); break; }
        let k0 = 0; // most lines that fit here
        while (from + k0 < n && sum(lines, from, from + k0 + 1) <= r + EPS) k0++;
        let k = Math.min(k0, n - from - 2); // leave >= 2 lines for the next page
        if (cur.length) {
          if (k < 2) { newPage(); continue; } // fewer than 2 here: move the rest whole
        } else if (k < 2) {
          k = k0; // empty page: the 2-line rule cannot be met, fill the page
        }
        if (k === 0) { // a single line taller than a page
          put(i, from, from + 1, H, false, true);
          from += 1;
        } else {
          put(i, from, from + k, sum(lines, from, from + k));
          from += k;
        }
        newPage();
      }
      return;
    }

    // fields / table: split at row boundaries; tables repeat the header.
    const rows = b.rowHeights ?? [];
    const n = rows.length;
    if (!n) return atomic(i, b.height);
    if (b.height <= room(i) + EPS) return put(i, 0, n, b.height);
    const hh = b.headerHeight ?? 0;
    const table = kind === "table";
    let from = 0;
    while (from < n) {
      const r = room(i);
      const repeat = table && from > 0;
      const rest = hh + sum(rows, from, n);
      if (rest <= r + EPS) { put(i, from, n, rest, repeat); break; }
      let k0 = 0; // most rows that fit here (with the header)
      while (from + k0 < n && hh + sum(rows, from, from + k0 + 1) <= r + EPS) k0++;
      // Pull rows back until the carried-over tail (with header) is >= H/4.
      let k = k0;
      while (k > 0 && hh + sum(rows, from + k, n) < Q - EPS) k--;
      if (cur.length) {
        // Mid-page: the piece left here must be >= H/4, else start on a new page.
        if (k === 0 || hh + sum(rows, from, from + k) < Q - EPS) { newPage(); continue; }
      } else if (k === 0) {
        k = k0; // empty page: the tail rule cannot be met, fill the page
      }
      if (k === 0) { // a single row taller than a page: alone, clipped
        put(i, from, from + 1, H, repeat, true);
        from += 1;
      } else {
        put(i, from, from + k, hh + sum(rows, from, from + k), repeat);
        from += k;
      }
      newPage();
    }
  });

  newPage();
  return pages;
};
