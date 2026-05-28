import React, { useEffect, useId, useRef } from "react";

// Accessible modal: role=dialog + aria-modal, focus trap on Tab, ESC + click-
// outside close, focus restoration to the previously-active element. The
// background gets `inert` so screen readers and keyboard nav can't reach it.

const FOCUSABLE_SEL =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SEL))
    .filter((el) => !el.hasAttribute("data-modal-skip"));
}

export function Modal({
  open, onClose, title, children, widthClass = "max-w-5xl",
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  widthClass?: string;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previouslyFocused.current = document.activeElement as HTMLElement | null;

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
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
        if (active === last) { e.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Mark the rest of the document as inert so screen readers + Tab cannot
    // reach the underlying page while the dialog is open.
    const siblings: HTMLElement[] = [];
    for (const c of Array.from(document.body.children)) {
      if (!(c instanceof HTMLElement)) continue;
      if (dialogRef.current && c.contains(dialogRef.current)) continue;
      if (!c.hasAttribute("inert")) {
        siblings.push(c);
        c.setAttribute("inert", "");
        c.setAttribute("aria-hidden", "true");
      }
    }

    // Push initial focus into the dialog.
    queueMicrotask(() => {
      const root = dialogRef.current;
      if (!root) return;
      const items = focusableWithin(root);
      (items[0] ?? root).focus();
    });

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      for (const c of siblings) {
        c.removeAttribute("inert");
        c.removeAttribute("aria-hidden");
      }
      previouslyFocused.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title != null ? titleId : undefined}
        tabIndex={-1}
        className={`mt-12 w-full ${widthClass} rounded-lg border border-border bg-surface text-foreground shadow-xl outline-none`}
        onClick={(e) => e.stopPropagation()}
      >
        {title != null && (
          <div className="flex items-center justify-between border-b border-border p-3 text-foreground">
            <div id={titleId} className="text-foreground">{title}</div>
            <button
              onClick={onClose}
              aria-label="Close"
              className="rounded-md px-2 py-0.5 text-foreground hover:bg-elevated"
            >×</button>
          </div>
        )}
        <div className="p-3 text-foreground">{children}</div>
      </div>
    </div>
  );
}
