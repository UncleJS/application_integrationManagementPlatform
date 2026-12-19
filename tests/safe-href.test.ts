// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Unit tests (no database, no API): links built from server data must only
// ever be http(s) URLs, and the Documents page never passes raw HTML through.
import { describe, test, expect } from "bun:test";
import { safeHref } from "../src/web/safeHref.ts";
import { renderUserDoc } from "../src/web/docRender.ts";

describe("safeHref", () => {
  test("keeps http and https URLs", () => {
    expect(safeHref("https://n8n.example.test/workflow/12")).toBe("https://n8n.example.test/workflow/12");
    expect(safeHref("http://127.0.0.1:28604/workflow/3")).toBe("http://127.0.0.1:28604/workflow/3");
    expect(safeHref("  https://git.example.test/o/r/commit/abc  ")).toBe("https://git.example.test/o/r/commit/abc");
    expect(safeHref("HTTPS://Example.test/x")).toBe("https://example.test/x");
  });

  test("drops javascript:, data:, vbscript: and other schemes", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://example.test/x",
      "mailto:a@example.test",
    ]) {
      expect({ bad, out: safeHref(bad) }).toEqual({ bad, out: undefined });
    }
  });

  test("drops mixed case and whitespace / control character tricks", () => {
    for (const bad of [
      "JaVaScRiPt:alert(1)",
      "  javascript:alert(1)",
      "\tjavascript:alert(1)",
      "java\nscript:alert(1)",
      "java\tscript:alert(1)",
      "jav\u0000ascript:alert(1)",
      "DATA:text/html;base64,PHNjcmlwdD4=",
      "VBScript:msgbox(1)",
    ]) {
      expect({ bad, out: safeHref(bad) }).toEqual({ bad, out: undefined });
    }
  });

  test("drops relative, protocol-relative and empty values", () => {
    for (const bad of ["/projects/1", "projects/1", "//evil.example.test/x", "#top", "", "   ", null, undefined]) {
      expect({ bad, out: safeHref(bad) }).toEqual({ bad, out: undefined });
    }
  });
});

describe("docRender raw HTML", () => {
  test("raw HTML blocks and inline tags are shown as text, not rendered", () => {
    const html = renderUserDoc('<script>alert(1)</script>\n\ntext <img src=x onerror="alert(1)"> end\n');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  test("mermaid fences still render as code blocks", () => {
    const html = renderUserDoc("```mermaid\nflowchart LR\n  A --> B\n```\n");
    expect(html).toContain('class="language-mermaid"');
    expect(html).toContain("A --&gt; B");
  });
});
