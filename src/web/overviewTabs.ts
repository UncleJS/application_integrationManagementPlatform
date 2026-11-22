// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Entity lists shown as tabs on the project Overview page instead of as
// top-level project tabs. Their record pages stay at `<path>/new` and
// `<path>/:id`; the old list URL `<path>` redirects to the Overview tab.
import React from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";

export const OVERVIEW_ENTITY_TABS: readonly string[] = ["risks", "assumptions", "open-questions"];

export function isOverviewEntityTab(path: string): boolean {
  return OVERVIEW_ENTITY_TABS.includes(path);
}

/** Old `/projects/:id/<path>` links: open the matching Overview tab, keeping ?archived / ?offset. */
export function OverviewTabRedirect({ tab }: { tab: string }): JSX.Element {
  const { projectId } = useParams();
  const loc = useLocation();
  const params = new URLSearchParams(loc.search);
  params.set("tab", tab);
  return React.createElement(Navigate, { to: `/projects/${projectId}?${params.toString()}`, replace: true });
}
