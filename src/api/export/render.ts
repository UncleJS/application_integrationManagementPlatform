// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// PDF renderer of the design export (issue 8): measures every Block with the
// real fonts, lets paginate() place the pieces, then draws the title page,
// the contents and the content pages with pdfkit. Wrapping is done here
// (never by pdfkit) so the measured and the drawn heights are identical.
import PDFDocument from "pdfkit";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { paginate } from "./paginate.ts";
import type { Block, Cell, DocModel, Fragment, MeasuredBlock, Page } from "./types.ts";

type Doc = InstanceType<typeof PDFDocument>;

export const LICENSE_LINE = "© 2026 UncleJS — Licensed under AGPL-3.0-or-later";

// ---- Page geometry (PDF points) ------------------------------------------
const PAGE_W = 595.28;         // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 50;
const HEADER_BAND = 24;        // running header + rule above the content
const FOOTER_BAND = 24;        // rule + page number / license below it
const CONTENT_X = MARGIN;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const CONTENT_TOP = MARGIN + HEADER_BAND;
/** Height of the content area handed to paginate(). */
export const CONTENT_H = PAGE_H - 2 * MARGIN - HEADER_BAND - FOOTER_BAND;

// ---- Typography -----------------------------------------------------------
const HEADING = {
  1: { size: 18, lineHeight: 23, spaceBefore: 20, spaceAfter: 6 },
  2: { size: 14, lineHeight: 18, spaceBefore: 14, spaceAfter: 4 },
  3: { size: 11.5, lineHeight: 15, spaceBefore: 10, spaceAfter: 3 },
  4: { size: 9.5, lineHeight: 13, spaceBefore: 6, spaceAfter: 2 },
} as const;
const PARA = { size: 10, lineHeight: 13.5, spaceBefore: 6 };
const FIELDS = { size: 9.5, lineHeight: 12.5, padX: 5, padY: 3.5, spaceBefore: 4, labelShare: 0.3 };
const TABLE = { size: 9, lineHeight: 11.5, padX: 4, padY: 3, spaceBefore: 6, minCol: 36 };
const TOC = { titleSize: 18, titleHeight: 36, size: 10, lineHeight: 16, indent: 16 };

const COLOR = {
  text: "#1a1d21",
  muted: "#6b7280",
  rule: "#c8ccd2",
  headerFill: "#e5e9f0",
  altFill: "#f5f6f8",
  labelFill: "#eef1f5",
};

const EMPTY = "—";

// ---- Fonts ----------------------------------------------------------------
interface Fonts { regular: string; bold: string }

/** DejaVu Sans from node_modules when present, else the built-in Helvetica. */
function findDejaVu(): { regular: string; bold: string } | null {
  const candidates: string[] = [];
  try {
    const req = createRequire(import.meta.url);
    candidates.push(join(dirname(req.resolve("dejavu-fonts-ttf/package.json")), "ttf"));
  } catch { /* not resolvable; try the working directory */ }
  candidates.push(join(process.cwd(), "node_modules", "dejavu-fonts-ttf", "ttf"));
  for (const dir of candidates) {
    const regular = join(dir, "DejaVuSans.ttf");
    const bold = join(dir, "DejaVuSans-Bold.ttf");
    if (existsSync(regular) && existsSync(bold)) return { regular, bold };
  }
  return null;
}

function setupFonts(doc: Doc): Fonts {
  const dv = findDejaVu();
  if (!dv) return { regular: "Helvetica", bold: "Helvetica-Bold" };
  try {
    doc.registerFont("imp-regular", dv.regular);
    doc.registerFont("imp-bold", dv.bold);
    return { regular: "imp-regular", bold: "imp-bold" };
  } catch {
    return { regular: "Helvetica", bold: "Helvetica-Bold" };
  }
}

// ---- Wrapping ---------------------------------------------------------------
const cellText = (c: Cell | undefined): string => {
  const t = (c ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
  return t.trim() === "" ? EMPTY : t;
};

/** Word-wraps `text` to `width` with the given font; hard-breaks over-long words. */
function wrap(doc: Doc, text: string, font: string, size: number, width: number): string[] {
  doc.font(font).fontSize(size);
  const w = (s: string) => doc.widthOfString(s);
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n")) {
    const words = para.split(/ +/).filter((x) => x !== "");
    if (words.length === 0) { out.push(""); continue; }
    let line = "";
    for (let word of words) {
      const candidate = line === "" ? word : `${line} ${word}`;
      if (w(candidate) <= width) { line = candidate; continue; }
      if (line !== "") { out.push(line); line = ""; }
      // Word alone too wide: split it by characters.
      while (w(word) > width && word.length > 1) {
        let n = 1;
        while (n < word.length && w(word.slice(0, n + 1)) <= width) n++;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    out.push(line);
  }
  return out.length > 0 ? out : [""];
}

/** One line cut to `width` with an ellipsis. */
function fitLine(doc: Doc, text: string, font: string, size: number, width: number): string {
  doc.font(font).fontSize(size);
  const one = text.replace(/\s+/g, " ").trim();
  if (doc.widthOfString(one) <= width) return one;
  let n = one.length;
  while (n > 0 && doc.widthOfString(`${one.slice(0, n)}…`) > width) n--;
  return `${one.slice(0, n).trimEnd()}…`;
}

// ---- Measuring --------------------------------------------------------------
/** Pre-wrapped lines per block, cached so drawing reuses the measured wrap. */
interface Layout {
  lines?: string[];                     // heading / paragraph
  colWidths?: number[];                 // fields (2) / table (n)
  header?: string[][];                  // table header cells, wrapped
  rows?: string[][][];                  // per row, per cell, wrapped lines
}

function tableColumnWidths(doc: Doc, fonts: Fonts, columns: string[], rows: Cell[][]): number[] {
  const n = Math.max(columns.length, 1);
  const pad = 2 * TABLE.padX;
  const natural: number[] = [];
  for (let i = 0; i < n; i++) {
    doc.font(fonts.bold).fontSize(TABLE.size);
    let best = doc.widthOfString(columns[i] ?? "");
    doc.font(fonts.regular).fontSize(TABLE.size);
    for (const r of rows) {
      for (const part of cellText(r[i]).split("\n")) best = Math.max(best, doc.widthOfString(part));
    }
    natural.push(Math.min(best, CONTENT_W * 0.6) + pad);
  }
  const sum = natural.reduce((a, b) => a + b, 0);
  if (sum <= CONTENT_W) {
    // Everything fits on one line: share the spare width evenly.
    const extra = (CONTENT_W - sum) / n;
    return natural.map((x) => x + extra);
  }
  // Content-weighted, with a floor so short columns stay readable.
  const floor = Math.min(TABLE.minCol + pad, CONTENT_W / n);
  const weights = natural.map((x) => Math.sqrt(x));
  const wsum = weights.reduce((a, b) => a + b, 0);
  let widths = weights.map((x) => Math.max(floor, (CONTENT_W * x) / wsum));
  const total = widths.reduce((a, b) => a + b, 0);
  const over = total - CONTENT_W;
  if (over > 0) {
    const flexible = widths.map((x) => x - floor);
    const fsum = flexible.reduce((a, b) => a + b, 0) || 1;
    widths = widths.map((x, i) => x - (over * (flexible[i] ?? 0)) / fsum);
  }
  return widths;
}

function measureBlock(doc: Doc, fonts: Fonts, block: Block): { m: MeasuredBlock; layout: Layout } {
  switch (block.kind) {
    case "heading": {
      const h = HEADING[block.level];
      const lines = wrap(doc, block.text, fonts.bold, h.size, CONTENT_W);
      return {
        m: { block, height: lines.length * h.lineHeight + h.spaceAfter, spaceBefore: h.spaceBefore },
        layout: { lines },
      };
    }
    case "paragraph": {
      const lines = wrap(doc, block.text, fonts.regular, PARA.size, CONTENT_W);
      const lineHeights = lines.map(() => PARA.lineHeight);
      return {
        m: { block, height: lineHeights.length * PARA.lineHeight, spaceBefore: PARA.spaceBefore, lineHeights },
        layout: { lines },
      };
    }
    case "fields": {
      const labelW = CONTENT_W * FIELDS.labelShare;
      const colWidths = [labelW, CONTENT_W - labelW];
      const inner = colWidths.map((w) => w - 2 * FIELDS.padX);
      const rows = block.rows.map((r) => [
        wrap(doc, r.label, fonts.bold, FIELDS.size, inner[0]!),
        wrap(doc, cellText(r.value), fonts.regular, FIELDS.size, inner[1]!),
      ]);
      const rowHeights = rows.map((cells) =>
        Math.max(...cells.map((c) => c.length)) * FIELDS.lineHeight + 2 * FIELDS.padY);
      return {
        m: {
          block, height: rowHeights.reduce((a, b) => a + b, 0), spaceBefore: FIELDS.spaceBefore,
          headerHeight: 0, rowHeights,
        },
        layout: { colWidths, rows },
      };
    }
    case "table": {
      const colWidths = tableColumnWidths(doc, fonts, block.columns, block.rows);
      const inner = colWidths.map((w) => Math.max(1, w - 2 * TABLE.padX));
      const header = block.columns.map((c, i) => wrap(doc, c, fonts.bold, TABLE.size, inner[i]!));
      const rows = block.rows.map((r) =>
        colWidths.map((_, i) => wrap(doc, cellText(r[i]), fonts.regular, TABLE.size, inner[i]!)));
      const cellsHeight = (cells: string[][]) =>
        Math.max(1, ...cells.map((c) => c.length)) * TABLE.lineHeight + 2 * TABLE.padY;
      const headerHeight = cellsHeight(header);
      const rowHeights = rows.map(cellsHeight);
      return {
        m: {
          block, height: headerHeight + rowHeights.reduce((a, b) => a + b, 0), spaceBefore: TABLE.spaceBefore,
          headerHeight, rowHeights,
        },
        layout: { colWidths, header, rows },
      };
    }
  }
}

// ---- Drawing helpers --------------------------------------------------------
function drawLines(doc: Doc, lines: string[], x: number, y: number, lineHeight: number, font: string, size: number, color = COLOR.text) {
  doc.font(font).fontSize(size).fillColor(color);
  lines.forEach((line, i) => {
    if (line !== "") doc.text(line, x, y + i * lineHeight, { lineBreak: false });
  });
}

function drawRow(doc: Doc, fonts: Fonts, cells: string[][], widths: number[], y: number, height: number,
  spec: { size: number; lineHeight: number; padX: number; padY: number },
  fill: string | null, boldCols: (i: number) => boolean, cellFill?: (i: number) => string | null) {
  let x = CONTENT_X;
  widths.forEach((w, i) => {
    const f = cellFill?.(i) ?? fill;
    if (f) doc.rect(x, y, w, height).fill(f);
    drawLines(doc, cells[i] ?? [], x + spec.padX, y + spec.padY, spec.lineHeight, boldCols(i) ? fonts.bold : fonts.regular, spec.size);
    x += w;
  });
  // Thin borders around every cell.
  doc.lineWidth(0.5).strokeColor(COLOR.rule);
  x = CONTENT_X;
  for (const w of widths) { doc.rect(x, y, w, height).stroke(); x += w; }
}

let destCounter = 0;

function drawFragment(doc: Doc, fonts: Fonts, m: MeasuredBlock, layout: Layout, f: Fragment, headingDest: Map<number, string>) {
  const top = CONTENT_TOP + f.y;
  const block = m.block;
  if (f.clipped) {
    doc.save();
    doc.rect(CONTENT_X - 1, top, CONTENT_W + 2, f.height).clip();
  }
  switch (block.kind) {
    case "heading": {
      const h = HEADING[block.level];
      const dest = headingDest.get(f.index);
      if (dest) (doc as unknown as { addNamedDestination(name: string, type?: string): void }).addNamedDestination(dest, "Fit");
      if (block.level <= 2) doc.outline.addItem(block.text);
      drawLines(doc, layout.lines ?? [], CONTENT_X, top, h.lineHeight, fonts.bold, h.size);
      if (block.level === 1) {
        const yRule = top + (layout.lines?.length ?? 1) * h.lineHeight + 1;
        doc.lineWidth(0.75).strokeColor(COLOR.rule).moveTo(CONTENT_X, yRule).lineTo(CONTENT_X + CONTENT_W, yRule).stroke();
      }
      break;
    }
    case "paragraph": {
      const lines = (layout.lines ?? []).slice(f.from, f.to);
      drawLines(doc, lines, CONTENT_X, top, PARA.lineHeight, fonts.regular, PARA.size);
      break;
    }
    case "fields": {
      const rows = layout.rows ?? [];
      const widths = layout.colWidths ?? [];
      let y = top;
      for (let r = f.from; r < f.to; r++) {
        const h = m.rowHeights?.[r] ?? 0;
        drawRow(doc, fonts, rows[r] ?? [], widths, y, h, FIELDS, null, (i) => i === 0, (i) => (i === 0 ? COLOR.labelFill : null));
        y += h;
      }
      break;
    }
    case "table": {
      const rows = layout.rows ?? [];
      const widths = layout.colWidths ?? [];
      let y = top;
      if (f.from === 0 || f.repeatHeader) {
        const hh = m.headerHeight ?? 0;
        drawRow(doc, fonts, layout.header ?? [], widths, y, hh, TABLE, COLOR.headerFill, () => true);
        y += hh;
      }
      for (let r = f.from; r < f.to; r++) {
        const h = m.rowHeights?.[r] ?? 0;
        drawRow(doc, fonts, rows[r] ?? [], widths, y, h, TABLE, r % 2 === 1 ? COLOR.altFill : null, () => false);
        y += h;
      }
      break;
    }
  }
  if (f.clipped) doc.restore();
}

function drawHeaderFooter(doc: Doc, fonts: Fonts, headerText: string, pageNo: number, total: number) {
  // Header: text above a thin rule.
  const header = fitLine(doc, headerText, fonts.regular, 8, CONTENT_W);
  doc.font(fonts.regular).fontSize(8).fillColor(COLOR.muted).text(header, CONTENT_X, MARGIN, { lineBreak: false });
  const ruleTop = MARGIN + HEADER_BAND - 8;
  doc.lineWidth(0.5).strokeColor(COLOR.rule).moveTo(CONTENT_X, ruleTop).lineTo(CONTENT_X + CONTENT_W, ruleTop).stroke();
  // Footer: rule, license left, page number right.
  const footTop = PAGE_H - MARGIN - FOOTER_BAND + 8;
  doc.lineWidth(0.5).strokeColor(COLOR.rule).moveTo(CONTENT_X, footTop).lineTo(CONTENT_X + CONTENT_W, footTop).stroke();
  const textY = footTop + 6;
  doc.font(fonts.regular).fontSize(8).fillColor(COLOR.muted);
  const num = `Page ${pageNo} of ${total}`;
  const numW = doc.widthOfString(num);
  doc.text(LICENSE_LINE, CONTENT_X, textY, { lineBreak: false });
  doc.text(num, CONTENT_X + CONTENT_W - numW, textY, { lineBreak: false });
}

// ---- Contents -----------------------------------------------------------------
interface TocEntry { level: 1 | 2; text: string; index: number }

/** Entries that fit on contents page `p` (0-based); the first page also holds the title. */
const tocCapacity = (p: number) =>
  Math.max(1, Math.floor((p === 0 ? CONTENT_H - TOC.titleHeight : CONTENT_H) / TOC.lineHeight));

function tocPageCount(entries: number): number {
  if (entries === 0) return 1;
  let pages = 0;
  let left = entries;
  while (left > 0) { left -= tocCapacity(pages); pages++; }
  return pages;
}

function drawToc(doc: Doc, fonts: Fonts, entries: TocEntry[], pageOf: Map<number, number>, dest: Map<number, string>, tocPages: number) {
  let k = 0;
  for (let p = 0; p < tocPages; p++) {
    doc.addPage();
    let y = CONTENT_TOP;
    if (p === 0) {
      doc.outline.addItem("Contents");
      doc.font(fonts.bold).fontSize(TOC.titleSize).fillColor(COLOR.text).text("Contents", CONTENT_X, y, { lineBreak: false });
      y += TOC.titleHeight;
      if (entries.length === 0) {
        doc.font(fonts.regular).fontSize(TOC.size).fillColor(COLOR.muted).text("No sections.", CONTENT_X, y, { lineBreak: false });
      }
    }
    const cap = tocCapacity(p);
    for (let i = 0; i < cap && k < entries.length; i++, k++) {
      const e = entries[k]!;
      const font = e.level === 1 ? fonts.bold : fonts.regular;
      const x = CONTENT_X + (e.level === 2 ? TOC.indent : 0);
      const num = String(pageOf.get(e.index) ?? "");
      doc.font(font).fontSize(TOC.size);
      const numW = doc.widthOfString(num);
      const text = fitLine(doc, e.text, font, TOC.size, CONTENT_X + CONTENT_W - x - numW - 24);
      doc.font(font).fontSize(TOC.size);
      const textW = doc.widthOfString(text);
      const ty = y + (TOC.lineHeight - TOC.size) / 2 - 1;
      doc.fillColor(COLOR.text).text(text, x, ty, { lineBreak: false });
      // Dot leader between the title and the page number.
      doc.font(fonts.regular).fontSize(TOC.size);
      const dotW = doc.widthOfString(". ");
      const leadStart = x + textW + 6;
      const leadEnd = CONTENT_X + CONTENT_W - numW - 6;
      const dots = Math.max(0, Math.floor((leadEnd - leadStart) / dotW));
      if (dots > 0) doc.fillColor(COLOR.muted).text(". ".repeat(dots).trimEnd(), leadEnd - dots * dotW, ty, { lineBreak: false });
      doc.font(font).fontSize(TOC.size).fillColor(COLOR.text).text(num, CONTENT_X + CONTENT_W - numW, ty, { lineBreak: false });
      const name = dest.get(e.index);
      if (name) doc.goTo(x, y, CONTENT_X + CONTENT_W - x, TOC.lineHeight, name);
      y += TOC.lineHeight;
    }
  }
}

// ---- Entry point -----------------------------------------------------------------
export async function renderPdf(model: DocModel): Promise<Uint8Array<ArrayBuffer>> {
  const doc: Doc = new PDFDocument({
    size: "A4",
    layout: "portrait",
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    autoFirstPage: false,
    info: { Title: model.title, Subject: "Integration design export", Creator: "IMP", Producer: "IMP" },
    lang: "en",
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", reject);
  });

  const fonts = setupFonts(doc);

  // 1. Measure with the real fonts, 2. paginate.
  const measured: MeasuredBlock[] = [];
  const layouts: Layout[] = [];
  for (const b of model.blocks) {
    const { m, layout } = measureBlock(doc, fonts, b);
    measured.push(m);
    layouts.push(layout);
  }
  const pages: Page[] = paginate(measured, CONTENT_H);

  // Contents: level-1/2 headings. Its page count depends only on the number
  // of entries (fixed line height), so content page numbers are known now.
  const entries: TocEntry[] = [];
  model.blocks.forEach((b, index) => {
    if (b.kind === "heading" && (b.level === 1 || b.level === 2)) entries.push({ level: b.level, text: b.text, index });
  });
  const tocPages = tocPageCount(entries.length);
  const firstContentPage = 1 + tocPages + 1; // 1-based: title page, contents, content
  const pageOf = new Map<number, number>();
  pages.forEach((p, i) => {
    for (const f of p.fragments) if (!pageOf.has(f.index)) pageOf.set(f.index, firstContentPage + i);
  });
  const dest = new Map<number, string>();
  for (const e of entries) dest.set(e.index, `imp-h${++destCounter}`);

  // Title page.
  doc.addPage();
  {
    let y = PAGE_H * 0.32;
    const titleLines = wrap(doc, model.title, fonts.bold, 26, CONTENT_W);
    drawLines(doc, titleLines, CONTENT_X, y, 32, fonts.bold, 26);
    y += titleLines.length * 32 + 6;
    doc.lineWidth(1.5).strokeColor(COLOR.rule).moveTo(CONTENT_X, y).lineTo(CONTENT_X + 120, y).stroke();
    y += 16;
    for (const s of model.subtitle) {
      const lines = wrap(doc, s, fonts.regular, 12, CONTENT_W);
      drawLines(doc, lines, CONTENT_X, y, 17, fonts.regular, 12, COLOR.muted);
      y += lines.length * 17 + 2;
    }
    doc.font(fonts.regular).fontSize(8).fillColor(COLOR.muted)
      .text(LICENSE_LINE, CONTENT_X, PAGE_H - MARGIN - 10, { lineBreak: false });
  }

  drawToc(doc, fonts, entries, pageOf, dest, tocPages);

  // Content pages.
  for (const p of pages) {
    doc.addPage();
    for (const f of p.fragments) {
      const m = measured[f.index];
      const layout = layouts[f.index];
      if (m && layout) drawFragment(doc, fonts, m, layout, f, dest);
    }
  }

  // Running header/footer on every page but the title page.
  const range = doc.bufferedPageRange();
  for (let i = range.start + 1; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    drawHeaderFooter(doc, fonts, model.headerText, i - range.start + 1, range.count);
  }

  doc.end();
  await done;
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
