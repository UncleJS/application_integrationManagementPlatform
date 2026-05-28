import React, { useEffect } from "react";

export function Modal({
  open, onClose, title, children, widthClass = "max-w-5xl",
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  widthClass?: string;
}) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose(); }
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-6"
      onClick={onClose}
    >
      <div
        className={`mt-12 w-full ${widthClass} rounded-lg border border-border bg-surface text-foreground shadow-xl`}
        onClick={(e) => e.stopPropagation()}
      >
        {title != null && (
          <div className="flex items-center justify-between border-b border-border p-3 text-foreground">
            <div className="text-foreground">{title}</div>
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
