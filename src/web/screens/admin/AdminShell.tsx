// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin area: users, groups, the global people directory, execution targets, Git targets, API tokens and settings. Only platform admins get in.
import React from "react";
import { NavLink, Outlet } from "react-router-dom";
import { RequireAdmin } from "../../access.ts";
import { navItemCls } from "../../components/ui.tsx";

const TABS = [
  { to: "users", label: "Users" },
  { to: "groups", label: "Groups" },
  { to: "people", label: "People" },
  { to: "execution-targets", label: "Execution targets" },
  { to: "git-targets", label: "Git targets" },
  { to: "api-tokens", label: "API tokens" },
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
