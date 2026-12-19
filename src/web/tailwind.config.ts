// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import type { Config } from "tailwindcss";

export default {
  content: ["./src/web/**/*.{ts,tsx,html}"],
  darkMode: ["selector", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        background: "rgb(var(--bg) / <alpha-value>)",
        surface: "rgb(var(--surface) / <alpha-value>)",
        elevated: "rgb(var(--elevated) / <alpha-value>)",
        border: "rgb(var(--border) / <alpha-value>)",
        foreground: "rgb(var(--fg) / <alpha-value>)",
        accent: "rgb(var(--accent) / <alpha-value>)",
        accentFg: "rgb(var(--accent-fg) / <alpha-value>)",
        success: "rgb(var(--success) / <alpha-value>)",
        warning: "rgb(var(--warning) / <alpha-value>)",
        danger:  "rgb(var(--danger) / <alpha-value>)",
        archived: "rgb(var(--archived) / <alpha-value>)",
        backdrop: "rgb(var(--backdrop) / <alpha-value>)",
        stripe: "rgb(var(--stripe) / <alpha-value>)",
        rowHover: "rgb(var(--row-hover) / <alpha-value>)",
        pillBlue: "rgb(var(--c-blue) / <alpha-value>)",
        pillViolet: "rgb(var(--c-violet) / <alpha-value>)",
        pillTeal: "rgb(var(--c-teal) / <alpha-value>)",
        pillPink: "rgb(var(--c-pink) / <alpha-value>)",
        pillOrange: "rgb(var(--c-orange) / <alpha-value>)",
        pillLime: "rgb(var(--c-lime) / <alpha-value>)",
        pillIndigo: "rgb(var(--c-indigo) / <alpha-value>)",
        pillCyan: "rgb(var(--c-cyan) / <alpha-value>)",
      },
    },
  },
} satisfies Config;
