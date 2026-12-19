// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS

import { useEffect, useRef, type MouseEvent } from "react";
import guide from "../../../docs/user-guide.md?raw";
import { Card, CardBody, ScreenHeader } from "../components/ui.tsx";
import { renderUserDoc } from "../docRender.ts";

// Renders docs/user-guide.md itself (bundled at build time), so the page always
// matches the guide in the image; rebuild after editing the guide.
const guideHtml = renderUserDoc(guide);

function scrollToId(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  return true;
}

// Unique per page load: render ids must never repeat, even when two renders
// start in the same millisecond (StrictMode runs effects twice).
let mermaidSeq = 0;

// Draw ```mermaid blocks as diagrams (Mermaid is loaded only when there is one).
async function renderMermaidBlocks(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("pre > code.language-mermaid"));
  if (blocks.length === 0) return;
  const mermaid = (await import("mermaid")).default;
  const theme = document.documentElement.getAttribute("data-theme") === "light" ? "default" : "dark";
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme });
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre?.isConnected) continue;
    try {
      const { svg } = await mermaid.render(`doc-mermaid-${++mermaidSeq}`, code.textContent ?? "");
      const fig = document.createElement("div");
      fig.className = "doc-diagram";
      fig.innerHTML = svg;
      pre.replaceWith(fig);
    } catch { /* leave the source visible if it does not parse */ }
  }
}

export function UserGuide(): JSX.Element {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash) scrollToId(decodeURIComponent(hash));
    if (ref.current) void renderMermaidBlocks(ref.current);
  }, []);

  const onClick = (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    const href = a?.getAttribute("href");
    if (!href || !href.startsWith("#")) return;
    e.preventDefault();
    const id = decodeURIComponent(href.slice(1));
    if (scrollToId(id)) {
      // Update the hash without a router navigation; keep router's history state.
      window.history.replaceState(window.history.state, "", href);
    }
  };

  return (
    <div>
      <ScreenHeader title="User guide" description="How to use IMP to design and document integrations." />
      <Card>
        <CardBody className="p-6">
          <article ref={ref} className="doc" onClick={onClick} dangerouslySetInnerHTML={{ __html: guideHtml }} />
        </CardBody>
      </Card>
    </div>
  );
}
