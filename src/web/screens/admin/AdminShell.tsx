// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin area: users and groups. Only platform admins get in.
import React from "react";
import { NavLink, Outlet } from "react-router-dom";
import { RequireAdmin } from "../../access.ts";

const TABS = [
  { to: "users", label: "Users" },
  { to: "groups", label: "Groups" },
];

export function AdminShell(): JSX.Element {
  return (
    <RequireAdmin>
      <div>
        <div className="mb-2 text-sm font-semibold text-foreground">Platform admin</div>
        <nav aria-label="Admin sections" className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2 text-sm">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to}
              className={({ isActive }) => `rounded-md px-2 py-1 text-foreground ${isActive ? "bg-elevated underline" : "hover:bg-elevated"}`}>
              {t.label}
            </NavLink>
          ))}
          <NavLink to="/clients" className="rounded-md px-2 py-1 text-foreground hover:bg-elevated">Clients</NavLink>
        </nav>
        <Outlet />
      </div>
    </RequireAdmin>
  );
}
