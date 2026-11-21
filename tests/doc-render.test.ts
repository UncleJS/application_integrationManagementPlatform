// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// The in-app Documents page (src/web/docRender.ts) renders docs/user-guide.md
// for users: no badges, no links to GitHub or other repo files.
import { describe, test, expect } from "bun:test";
import { renderUserDoc } from "../src/web/docRender.ts";

const guide = await Bun.file(new URL("../docs/user-guide.md", import.meta.url)).text();
const html = renderUserDoc(guide);

describe("user guide on the Documents page", () => {
  test("has no badges and no GitHub or repo-file links", () => {
    expect(html).not.toContain("img.shields.io");
    expect(html).not.toContain("github.com");
    expect(html).not.toMatch(/href="[^"#][^"]*\.md/);
  });
  test("keeps in-page TOC links and headings", () => {
    expect(html).toContain('href="#table-of-contents"');
    expect(html).toContain('id="table-of-contents"');
  });
  test("follows the guide: no Before you start section", () => {
    expect(html).not.toContain("Before you start");
  });
  test("relative doc links become plain text", () => {
    expect(renderUserDoc("see [ops](./operations.md#x) and [top](#a)")).toBe('<p>see ops and <a href="#a">top</a></p>\n');
  });
});
