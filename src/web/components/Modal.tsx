// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Accessible modal rendered in a portal on document.body: role=dialog +
// aria-modal, focus trap on Tab, ESC + click-outside close, and focus is
// restored to the element that opened it. Every other child of <body> gets
// `inert` + aria-hidden while the dialog is open, so screen readers and
// keyboard navigation can't reach the page underneath.

const FOCUSABLE_SEL =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Open modals, oldest first. Only the top-most one reacts to Escape and Tab,
// so closing a nested dialog never closes the one underneath as well.
// Ordered by nesting depth (from context), not by effect order: React runs a
// child's effects before its parent's, so a parent and child opened in the
// same commit would otherwise stack the wrong way round.
const openStack: Array<{ depth: number }> = [];
const isTopMost = (token: { depth: number }) => openStack[openStack.length - 1] === token;
const ModalDepth = createContext(0);

function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SEL))
    .filter((el) => !el.hasAttribute("data-modal-skip"));
}

export function Modal({
  open, onClose, title, label, children, widthClass = "max-w-5xl",
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  label?: string;            // accessible name when there is no visible title
  children: React.ReactNode;
  widthClass?: string;
}) {
  const titleId = useId();
  const depth = useContext(ModalDepth);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;

    const host = document.createElement("div");
    host.setAttribute("data-modal-root", "");
    document.body.appendChild(host);
    portalRef.current = host;
    const token = { depth };
    let at = openStack.length;
    while (at > 0 && openStack[at - 1]!.depth > depth) at--;
    openStack.splice(at, 0, token);

    function onKey(e: KeyboardEvent) {
      if (!isTopMost(token)) return;
      if (e.key === "Escape") { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const items = focusableWithin(root);
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) { e.preventDefault(); last.focus(); }
      } else {
        if (active === last || !root.contains(active)) { e.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Mark every sibling of the portal host inert (skip ones that already
    // are, e.g. under another open modal, so we don't un-inert them later).
    const siblings: HTMLElement[] = [];
    for (const c of Array.from(document.body.children)) {
      if (!(c instanceof HTMLElement) || c === host) continue;
      if (!c.hasAttribute("inert")) {
        siblings.push(c);
        c.setAttribute("inert", "");
        c.setAttribute("aria-hidden", "true");
      }
    }
    // Force a render now that the host exists.
    setMounted((n) => n + 1);

    return () => {
      document.removeEventListener("keydown", onKey);
      const idx = openStack.indexOf(token);
      if (idx >= 0) openStack.splice(idx, 1);
      document.body.style.overflow = prevOverflow;
      for (const c of siblings) {
        c.removeAttribute("inert");
        c.removeAttribute("aria-hidden");
      }
      host.remove();
      portalRef.current = null;
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open]);

  // Push initial focus into the dialog once it is in the DOM.
  useEffect(() => {
    if (!open || !mounted) return;
    const root = dialogRef.current;
    if (!root) return;
    if (root.contains(document.activeElement)) return;
    const items = focusableWithin(root);
    (items[0] ?? root).focus();
  }, [open, mounted]);

  if (!open || !portalRef.current) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-backdrop/70 p-6"
      onClick={() => onCloseRef.current()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title != null ? titleId : undefined}
        aria-label={title == null ? (label ?? "Dialog") : undefined}
        tabIndex={-1}
        className={`mt-12 w-full ${widthClass} rounded-lg border border-border bg-surface text-foreground shadow-xl outline-none`}
        onClick={(e) => e.stopPropagation()}
      >
        {title != null && (
          <div className="flex items-center justify-between border-b border-border p-3 text-foreground">
            <div id={titleId} className="text-foreground">{title}</div>
            <button
              type="button"
              onClick={() => onCloseRef.current()}
              aria-label="Close"
              className="btn btn-primary rounded-md bg-accent px-2 py-0.5 text-accentFg"
            ><span aria-hidden="true">×</span></button>
          </div>
        )}
        <div className="p-3 text-foreground">
          <ModalDepth.Provider value={depth + 1}>{children}</ModalDepth.Provider>
        </div>
      </div>
    </div>,
    portalRef.current,
  );
}
