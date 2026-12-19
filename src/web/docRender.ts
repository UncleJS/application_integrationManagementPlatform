// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Renders a repo Markdown doc (docs/user-guide.md) for the in-app Documents
// page. The page is for users: badges are dropped and links to other repo
// files become plain text, so nothing points at GitHub or developer docs.
// Raw HTML is escaped (shown as text), not rendered.
import { Marked } from "marked";

const LICENSE_URL = "https://www.gnu.org/licenses/agpl-3.0.txt";

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** GitHub-style heading slug: lowercase, drop punctuation, each space -> hyphen. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// A line that is nothing but shields.io-style badges: [![alt](img)](link) ...
const BADGE_LINE = /^\s*(\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)\s*)+$/;

export function renderUserDoc(md: string): string {
  const body = md.split("\n").filter((l) => !BADGE_LINE.test(l)).join("\n");
  const seen = new Map<string, number>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      // Raw HTML in the Markdown is shown as text, never passed through: the
      // result goes into innerHTML. Fenced code (```mermaid included) is a
      // code token, not an html token, so diagrams are unaffected.
      html({ text }) {
        return escapeHtml(text);
      },
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const base = slugify(plainText(inner));
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        const id = n === 0 ? base : `${base}-${n}`;
        return `<h${depth} id="${escapeAttr(id)}">${inner}</h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const t = title ? ` title="${escapeAttr(title)}"` : "";
        if (href.startsWith("#")) return `<a href="${escapeAttr(href)}"${t}>${inner}</a>`;
        if (/(^|\/)LICENSE(\.md)?$/i.test(href)) {
          return `<a href="${LICENSE_URL}"${t} target="_blank" rel="noreferrer">${inner}</a>`;
        }
        if (/^https?:\/\//i.test(href) && !/github\.com/i.test(href)) {
          return `<a href="${escapeAttr(href)}"${t} target="_blank" rel="noreferrer">${inner}</a>`;
        }
        // Repo-relative (other docs, package.json, …) or GitHub: plain text.
        return inner;
      },
    },
  });
  return marked.parse(body, { async: false });
}
