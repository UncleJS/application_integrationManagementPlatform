// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Shared contract of the design export (issue 8):
//   load.ts     loadDesign(projectId)   -> Design (plain data from the DB)
//   model.ts    buildDocument(design)   -> DocModel (flat list of Blocks)
//   render.ts   measures each Block     -> MeasuredBlock[]
//   paginate.ts paginate(measured, H)   -> Page[] (fragments with row ranges)
//   render.ts   draws the pages with pdfkit -> PDF bytes

/** One cell value as text; null/empty is shown as "—". */
export type Cell = string | null;

export type Block =
  /** level 1 = section (starts in the contents), 2 = sub-section, 3 = record title,
   *  4 = caption above a child table (kept with the table like any heading). */
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "paragraph"; text: string }
  /** Key/value table for one record. Each row is one field. */
  | { kind: "fields"; rows: { label: string; value: Cell }[] }
  /** Table with a header row that is repeated on every continuation page. */
  | { kind: "table"; columns: string[]; rows: Cell[][] };

export interface DocModel {
  title: string;          // e.g. "PRJ-001 Acme CRM integration"
  subtitle: string[];     // lines on the title page (client, status, export time)
  headerText: string;     // running page header, e.g. "PRJ-001 · Acme CRM integration"
  blocks: Block[];
}

/**
 * Heights in PDF points, measured by the renderer with the real fonts.
 * - heading:   `height` only.
 * - paragraph: `height` and `lineHeights` (one per wrapped line).
 * - fields/table: `height` = headerHeight + sum(rowHeights); `headerHeight`
 *   is 0 for fields blocks, and the table header row height for tables.
 */
export interface MeasuredBlock {
  block: Block;
  height: number;
  /** Space kept above the block (not carried to the top of a new page). */
  spaceBefore: number;
  lineHeights?: number[];
  headerHeight?: number;
  rowHeights?: number[];
}

/**
 * A placed piece of a block.
 * - heading: whole block, from/to unused (0, 0).
 * - paragraph: wrapped lines [from, to).
 * - fields/table: rows [from, to); `repeatHeader` is true for a table
 *   fragment that starts on a continuation page (draw the header again).
 * `y` is the top offset of the fragment within the page's content area
 * (spaceBefore already applied), `height` its drawn height.
 * `clipped` marks a single row taller than a page, cut to the page height.
 */
export interface Fragment {
  index: number;   // index into the MeasuredBlock[] given to paginate
  from: number;
  to: number;
  y: number;
  height: number;
  repeatHeader: boolean;
  clipped?: boolean;
}

export interface Page { fragments: Fragment[] }

export type Paginate = (blocks: MeasuredBlock[], pageHeight: number) => Page[];
