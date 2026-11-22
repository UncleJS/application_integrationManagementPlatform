// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// In-page tabs: one block of a page at a time. The selected tab lives in the
// URL (?tab=<key>) so a reload, the back button and shared links keep it.
// Styled as an underline strip (styles.css .tab-item) so it doesn't look like
// the chip-style section nav in ProjectShell / AdminShell.
import React, { useCallback, useId, useRef } from "react";
import { useSearchParams } from "react-router-dom";

export interface TabDef {
  key: string;
  label: string;
  /** Small chip after the label, e.g. a count. */
  badge?: React.ReactNode;
  /** Leave the tab out (e.g. a section that does not apply yet). */
  hidden?: boolean;
  content: React.ReactNode;
}

/** Read / set the active tab key in the URL. Other search params are kept. */
export function useTab(param = "tab"): [string | null, (key: string) => void] {
  const [params, setParams] = useSearchParams();
  const active = params.get(param);
  const setActive = useCallback((key: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(param, key);
      return next;
    }, { replace: true });
  }, [param, setParams]);
  return [active, setActive];
}

/**
 * `keepMounted` renders every panel and hides the inactive ones, for panels
 * that hold imperative DOM (e.g. a drawn diagram) that must survive a switch.
 */
export function Tabs({ tabs, param = "tab", ariaLabel = "Page sections", keepMounted = false }: {
  tabs: TabDef[]; param?: string; ariaLabel?: string; keepMounted?: boolean;
}): JSX.Element {
  const [requested, setActive] = useTab(param);
  const visible = tabs.filter((t) => !t.hidden);
  const current = visible.find((t) => t.key === requested) ?? visible[0];
  const baseId = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!current) return;
    const i = visible.findIndex((t) => t.key === current.key);
    let j = i;
    if (e.key === "ArrowRight") j = (i + 1) % visible.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + visible.length) % visible.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = visible.length - 1;
    else return;
    e.preventDefault();
    const t = visible[j];
    if (!t) return;
    setActive(t.key);
    refs.current[t.key]?.focus();
  };

  return (
    <div>
      <div role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}
        className="mb-4 flex flex-wrap gap-1 border-b border-border text-sm">
        {visible.map((t) => {
          const selected = t.key === current?.key;
          return (
            <button key={t.key} type="button" role="tab"
              ref={(el) => { refs.current[t.key] = el; }}
              id={`${baseId}-tab-${t.key}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${t.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(t.key)}
              className={`tab-item -mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 ${selected ? "tab-active" : ""}`}>
              {t.label}
              {t.badge != null && <span className="rounded bg-elevated px-1.5 py-0.5 text-xs font-normal tabnum">{t.badge}</span>}
            </button>
          );
        })}
      </div>
      {visible.filter((t) => keepMounted || t.key === current?.key).map((t) => (
        <div key={t.key} role="tabpanel" id={`${baseId}-panel-${t.key}`} aria-labelledby={`${baseId}-tab-${t.key}`}
          hidden={t.key !== current?.key}>
          {t.content}
        </div>
      ))}
    </div>
  );
}
