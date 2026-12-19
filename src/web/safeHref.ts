// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// One check for every link whose address comes from server data (n8n run and
// workflow links, pull requests, commits, tags). Only absolute http(s) URLs
// are rendered as links; anything else (javascript:, data:, vbscript:,
// relative paths, garbage) gives undefined, and the caller shows plain text.

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

export function safeHref(url: string | null | undefined): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  if (trimmed === "") return undefined;
  // Control characters and whitespace inside the scheme are how filters get
  // tricked ("java\tscript:"); refuse them outright.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    // No base URL: relative addresses throw and are refused.
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return undefined;
  return parsed.href;
}
