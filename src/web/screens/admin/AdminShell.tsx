// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin area: users, groups, the global people directory and settings. Only platform admins get in.
import React from "react";
import { NavLink, Outlet } from "react-router-dom";
import { RequireAdmin } from "../../access.ts";
import { navItemCls } from "../../components/ui.tsx";

const TABS = [
  { to: "users", label: "Users" },
  { to: "groups", label: "Groups" },
  { to: "people", label: "People" },
  { to: "settings", label: "Settings" },
];

export function AdminShell(): JSX.Element {
  return (
    <RequireAdmin>
      <div>
        <div className="mb-2 text-sm font-semibold text-foreground">Platform admin</div>
        <nav aria-label="Admin sections" className="mb-4 flex flex-wrap gap-1 border-b border-border pb-2 text-sm">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to}
              className={navItemCls}>
              {t.label}
            </NavLink>
          ))}
          <NavLink to="/clients" className={navItemCls}>Clients</NavLink>
        </nav>
        <Outlet />
      </div>
    </RequireAdmin>
  );
}
