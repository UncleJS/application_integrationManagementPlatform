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
      },
    },
  },
} satisfies Config;
