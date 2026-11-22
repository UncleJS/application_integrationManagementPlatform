// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Guard: every button in the web UI uses the shared look (Button / LinkButton /
// buttonCls in src/web/components/ui.tsx), so none fades into the dark surfaces.
// Static check over the source; needs no API or database.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const WEB = join(import.meta.dir, "..", "src", "web");

// Raw <button> elements that are deliberately styled on their own.
const RAW_BUTTON_ALLOWED = new Set([
  "components/ui.tsx",          // Button itself
  "components/ThemeToggle.tsx", // accent-styled header toggle
  "components/Modal.tsx",       // accent-styled × close
  "components/DateTimeInput.tsx", // picker cells
  "components/Tabs.tsx",        // underline tab strip (styles.css button.tab-item)
]);

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

const files = tsxFiles(WEB).map((p) => ({ rel: relative(WEB, p), src: readFileSync(p, "utf8") }));

describe("web UI buttons", () => {
  test("no raw <button> outside the allowlist (use Button from ui.tsx)", () => {
    const offenders = files.filter((f) => /<button[\s>]/.test(f.src) && !RAW_BUTTON_ALLOWED.has(f.rel)).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  test("no link styled as a low-contrast button (use LinkButton from ui.tsx)", () => {
    const offenders: string[] = [];
    for (const f of files) {
      // Every opening <Link …> / <a …> / <NavLink …> tag, across line breaks.
      for (const m of f.src.matchAll(/<(?:Link|NavLink|a)\s[^>]*>/gs)) {
        const tag = m[0];
        if (/\bbg-elevated\b/.test(tag) && /hover:bg-surface\b/.test(tag)) {
          const line = f.src.slice(0, m.index).split("\n").length;
          offenders.push(`${f.rel}:${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
