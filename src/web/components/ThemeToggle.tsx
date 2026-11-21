// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useState } from "react";

export type Theme = "dark" | "light";
export const THEME_STORAGE_KEY = "imp-theme";

export function currentTheme(): Theme {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

export function applyTheme(t: Theme) {
  document.documentElement.setAttribute("data-theme", t);
  try { localStorage.setItem(THEME_STORAGE_KEY, t); } catch { /* storage blocked: still applies for this page */ }
}

// Visible header toggle. Dark is the default; the inline script in
// index.html applies the saved choice before first paint.
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => { applyTheme(next); setTheme(next); }}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className="theme-toggle rounded-md border border-border bg-elevated px-2 py-1 text-sm text-foreground hover:border-accent"
    >
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
      <span className="ml-1">{theme === "dark" ? "Light" : "Dark"}</span>
    </button>
  );
}
