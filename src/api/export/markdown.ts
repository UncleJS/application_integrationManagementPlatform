// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Design export as Markdown: the same DocModel as the PDF (model.ts), written
// as a GitHub-flavoured Markdown document. Committed with every design
// release (Phase 2) as projects/<PROJECT>/docs/design.md. Pure.
import type { Block, Cell, DocModel } from "./types.ts";
import { LICENSE_LINE } from "./render.ts";

const EMPTY = "—";

/** One table cell: no line breaks, pipes escaped, empty shown as an em dash. */
export function mdCell(c: Cell): string {
  if (c == null || c === "") return EMPTY;
  return c.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

/** Paragraph text: Markdown control characters at a line start are escaped. */
function mdText(s: string): string {
  return s
    .split(/\r?\n/)
    .map((l) => l.replace(/^(\s*)([#>+\-*]|\d+\.)(\s)/, "$1\\$2$3").replace(/</g, "&lt;"))
    .join("  \n");
}

function table(columns: string[], rows: Cell[][]): string {
  const head = `| ${columns.map(mdCell).join(" | ")} |`;
  const sep = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${columns.map((_, i) => mdCell(r[i] ?? null)).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

function block(b: Block): string {
  switch (b.kind) {
    case "heading": return `${"#".repeat(b.level + 1)} ${b.text.replace(/\r?\n/g, " ")}`;
    case "paragraph": return mdText(b.text);
    case "fields": return table(["Field", "Value"], b.rows.map((r) => [r.label, r.value]));
    case "table": return table(b.columns, b.rows);
  }
}

export function renderMarkdown(model: DocModel): string {
  const out: string[] = [`# ${model.title}`];
  for (const line of model.subtitle) out.push(mdText(line));
  for (const b of model.blocks) out.push(block(b));
  out.push("---", LICENSE_LINE.replace("AGPL-3.0-or-later", "[AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)"));
  return `${out.join("\n\n")}\n`;
}
