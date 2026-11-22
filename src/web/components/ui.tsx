// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";
import { Link } from "react-router-dom";

// Hand-rolled minimal "shadcn-style" primitives. Every text element uses
// text-foreground per the global standard (never muted/zinc/gray/slate).

type Variant = "primary" | "secondary" | "danger" | "ghost";
// Every non-danger button deliberately shares the solid accent look, so no
// button fades into the dark surfaces. `secondary` / `ghost` are kept as
// names for call sites; only `danger` (red) looks different.
const PRIMARY_LOOK = "btn-primary bg-accent text-accentFg";
const VARIANT: Record<Variant, string> = {
  primary: PRIMARY_LOOK,
  secondary: PRIMARY_LOOK,
  danger: "btn-danger bg-danger text-accentFg",
  ghost: PRIMARY_LOOK,
};

/** The one button look. Use it (via Button / LinkButton) for anything that
 *  should read as a button, so no control fades into the dark surfaces. */
export function buttonCls(variant: Variant = "primary", extra = ""): string {
  return `btn inline-flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${VARIANT[variant]} ${extra}`;
}

export function Button(
  { variant = "primary", className = "", type = "button", ...rest }:
  { variant?: Variant } & React.ButtonHTMLAttributes<HTMLButtonElement>,
) {
  return <button type={type} {...rest} className={buttonCls(variant, className)} />;
}

/** A link that looks like a Button: `to` for in-app routes, `href` for
 *  external / new-tab targets (e.g. the API docs). */
export function LinkButton(
  { variant = "primary", className = "", to, href, ...rest }:
  { variant?: Variant; to?: string; href?: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>,
) {
  const cls = buttonCls(variant, className);
  if (to != null) return <Link to={to} {...rest} className={cls} />;
  return <a href={href} {...rest} className={cls} />;
}

export function Card({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`rounded-lg border border-border bg-surface ${className}`}>{children}</div>;
}
export function CardHeader({ children }: { children: React.ReactNode }) {
  return <div className="border-b border-border p-3 text-foreground">{children}</div>;
}
export function CardBody({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`p-3 text-foreground ${className}`}>{children}</div>;
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-md border border-border bg-elevated px-2 py-1.5 text-sm text-foreground placeholder:text-foreground/60 focus:border-accent ${props.className ?? ""}`}
    />
  );
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      rows={props.rows ?? 3}
      className={`w-full rounded-md border border-border bg-elevated px-2 py-1.5 text-sm text-foreground placeholder:text-foreground/60 focus:border-accent ${props.className ?? ""}`}
    />
  );
}

export function Select({ children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...rest}
      className={`w-full rounded-md border border-border bg-elevated px-2 py-1.5 text-sm text-foreground focus:border-accent ${rest.className ?? ""}`}
    >{children}</select>
  );
}

export type PillColor = "blue" | "violet" | "teal" | "pink" | "orange" | "lime" | "indigo" | "cyan";
export type PillTone = "neutral" | "success" | "warning" | "danger" | "archived" | PillColor;
// Class names are written out in full so Tailwind's scanner picks them up.
const PILL_TONE: Record<PillTone, string> = {
  neutral: "bg-elevated text-foreground border border-border",
  success: "bg-success/25 text-success border border-success/60",
  warning: "bg-warning/25 text-warning border border-warning/60",
  danger:  "bg-danger/25 text-danger border border-danger/60",
  archived:"bg-elevated text-archived border border-border italic",
  blue:    "bg-pillBlue/25 text-pillBlue border border-pillBlue/60",
  violet:  "bg-pillViolet/25 text-pillViolet border border-pillViolet/60",
  teal:    "bg-pillTeal/25 text-pillTeal border border-pillTeal/60",
  pink:    "bg-pillPink/25 text-pillPink border border-pillPink/60",
  orange:  "bg-pillOrange/25 text-pillOrange border border-pillOrange/60",
  lime:    "bg-pillLime/25 text-pillLime border border-pillLime/60",
  indigo:  "bg-pillIndigo/25 text-pillIndigo border border-pillIndigo/60",
  cyan:    "bg-pillCyan/25 text-pillCyan border border-pillCyan/60",
};

const PILL_COLORS: PillColor[] = ["blue", "violet", "teal", "pink", "orange", "lime", "indigo", "cyan"];

// Stable-ID prefixes (src/repo/ids.ts): each entity type keeps one colour everywhere.
const ID_PREFIX_TONE: Record<string, PillColor> = {
  SYS: "blue", FLOW: "violet", CONN: "teal", MAP: "cyan", FW: "orange",
  FR: "lime", NFR: "indigo", BR: "pink", PROJ: "indigo",
};

// Role labels (access.ts ROLE_LABEL, SystemPeoplePanel ROLE_LABEL) and principal types.
const LABEL_TONE: Record<string, PillColor> = {
  "admin": "pink", "client admin": "orange", "integration manager": "violet",
  "editor": "teal", "viewer": "blue",
  "manager": "violet", "sme": "cyan", "backup sme": "lime",
  "user": "cyan", "group": "lime",
};

/** Colour for a pill without an explicit tone, derived from its text. */
export function autoTone(text: string): PillColor {
  const t = text.trim();
  const m = /^([A-Z]+)-/.exec(t);
  const byPrefix = m?.[1] ? ID_PREFIX_TONE[m[1]] : undefined;
  if (byPrefix) return byPrefix;
  const byLabel = LABEL_TONE[t.toLowerCase()];
  if (byLabel) return byLabel;
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return PILL_COLORS[h % PILL_COLORS.length] ?? "blue";
}

export function Pill({ tone, children }: { tone?: PillTone; children: React.ReactNode }) {
  const resolved: PillTone = tone ?? (typeof children === "string" ? autoTone(children) : "neutral");
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${PILL_TONE[resolved]}`}>{children}</span>;
}

/** NavLink className: the selected item is a solid accent chip (styles.css .nav-active). */
export const navItemCls = ({ isActive }: { isActive: boolean }, extra = "") =>
  `nav-item rounded-md px-2 py-1 ${isActive ? "nav-active font-semibold" : `text-foreground hover:bg-elevated ${extra}`}`;

/** One-line "what this page is for" text under a page title. Truncates instead of wrapping. */
export function PageDescription({ children }: { children: string }) {
  return <p className="truncate text-sm text-foreground/80" title={children}>{children}</p>;
}

/**
 * Page title block. `description` is the one-line purpose of the page (every
 * page should have one); `subtitle` is an optional data line (code, id, …).
 */
export function ScreenHeader({ title, description, subtitle, actions }: {
  title: string; description: string; subtitle?: string; actions?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-foreground">{title}</h1>
        <PageDescription>{description}</PageDescription>
        {subtitle && <p className="text-xs text-foreground/70">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-md border border-dashed border-border p-6 text-center text-foreground">{children}</div>;
}

export function ErrorBox({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 p-3 text-foreground">{children}</div>;
}

export function Notice({ children }: { children: React.ReactNode }) {
  return <div role="status" className="rounded-md border border-accent/40 bg-accent/10 p-3 text-foreground">{children}</div>;
}

export function Loading({ children = "Loading…" }: { children?: React.ReactNode }) {
  return <div role="status" className="rounded-md border border-dashed border-border p-6 text-center text-foreground">{children}</div>;
}
