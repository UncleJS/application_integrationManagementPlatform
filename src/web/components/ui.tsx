// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";

// Hand-rolled minimal "shadcn-style" primitives. Every text element uses
// text-foreground per the global standard (never muted/zinc/gray/slate).

type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANT: Record<Variant, string> = {
  primary: "btn-primary bg-accent text-accentFg",
  secondary: "btn-secondary bg-elevated text-foreground border border-border hover:border-accent",
  danger: "btn-danger bg-danger text-accentFg",
  ghost: "btn-ghost text-foreground hover:bg-elevated",
};

export function Button(
  { variant = "primary", className = "", type = "button", ...rest }:
  { variant?: Variant } & React.ButtonHTMLAttributes<HTMLButtonElement>,
) {
  return (
    <button
      type={type}
      {...rest}
      className={`btn inline-flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${VARIANT[variant]} ${className}`}
    />
  );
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

export type PillTone = "neutral" | "success" | "warning" | "danger" | "archived";
const PILL_TONE: Record<PillTone, string> = {
  neutral: "bg-elevated text-foreground border border-border",
  success: "bg-success/15 text-success border border-success/40",
  warning: "bg-warning/15 text-warning border border-warning/40",
  danger:  "bg-danger/15 text-danger border border-danger/40",
  archived:"bg-elevated text-archived border border-border italic",
};

export function Pill({ tone = "neutral", children }: { tone?: PillTone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${PILL_TONE[tone]}`}>{children}</span>;
}

export function ScreenHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-end justify-between">
      <div>
        <h1 className="text-xl font-semibold text-foreground">{title}</h1>
        {subtitle && <p className="text-sm text-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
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
