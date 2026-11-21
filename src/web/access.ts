// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Who-may-do-what helpers for the UI. They only hide or show controls; the
// API enforces every rule again on the server.
import React, { useContext } from "react";

// Kept local (not imported from src/shared/enums.ts) so the web bundle does
// not depend on when the backend adds them; the values match the API contract.
export const GLOBAL_ROLES = ["admin", "editor", "viewer"] as const;
export type GlobalRole = (typeof GLOBAL_ROLES)[number];
export const CLIENT_ROLES = ["client_admin", "editor", "viewer"] as const;
export type ClientRole = (typeof CLIENT_ROLES)[number];
export const PROJECT_ROLES = ["integration_manager", "editor", "viewer"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export type PrincipalType = "user" | "group";

export const ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  client_admin: "Client admin",
  integration_manager: "Integration manager",
  editor: "Editor",
  viewer: "Viewer",
};
export function roleLabel(r: string | null | undefined): string {
  return r ? (ROLE_LABEL[r] ?? r) : "—";
}

export interface Me {
  kind: "user";
  userId: number;
  email: string;
  displayName?: string | null;
  role: GlobalRole;
  mustChangePassword?: boolean;
  clients?: Array<{ clientId: number; role: ClientRole }>;
  projects?: Array<{ projectId: number; role: ProjectRole }>;
}

export const MeContext = React.createContext<Me | null>(null);
// Re-fetch /auth/me (after a password change, a new project, ...).
export const ReloadMeContext = React.createContext<() => void>(() => {});

// The project role resolved by ProjectShell from the project row (`my_role`),
// which is fresher than the list in /auth/me.
export const ProjectRoleContext = React.createContext<ProjectRole | null>(null);

export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe() used outside the signed-in app shell");
  return me;
}
export function useReloadMe(): () => void { return useContext(ReloadMeContext); }

const RANK: Record<ProjectRole, number> = { viewer: 1, editor: 2, integration_manager: 3 };

export function isAdmin(me: Me | null | undefined): boolean { return me?.role === "admin"; }

export function clientRoleOf(me: Me | null | undefined, clientId: number | null | undefined): ClientRole | null {
  if (!me || clientId == null) return null;
  return me.clients?.find((c) => Number(c.clientId) === Number(clientId))?.role ?? null;
}

export function isClientAdmin(me: Me | null | undefined, clientId: number | null | undefined): boolean {
  return isAdmin(me) || clientRoleOf(me, clientId) === "client_admin";
}

// Effective role on a project: admin counts as integration manager. `known`
// (e.g. the project row's my_role) wins over the /auth/me list.
export function projectRoleOf(me: Me | null | undefined, projectId: number | string | null | undefined,
  known?: string | null): ProjectRole | null {
  if (isAdmin(me)) return "integration_manager";
  if (known && known in RANK) return known as ProjectRole;
  if (!me || projectId == null) return null;
  return me.projects?.find((p) => Number(p.projectId) === Number(projectId))?.role ?? null;
}

export function canWriteProject(me: Me | null | undefined, projectId: number | string | null | undefined, known?: string | null): boolean {
  const r = projectRoleOf(me, projectId, known);
  return r != null && RANK[r] >= RANK.editor;
}

export function canManageProject(me: Me | null | undefined, projectId: number | string | null | undefined, known?: string | null): boolean {
  return projectRoleOf(me, projectId, known) === "integration_manager";
}

// Inside a project screen: the role from ProjectShell, else /auth/me.
export function useProjectRole(projectId: string | undefined): ProjectRole | null {
  const me = useContext(MeContext);
  const fromShell = useContext(ProjectRoleContext);
  return projectRoleOf(me, projectId, fromShell);
}
export function useCanWriteProject(projectId: string | undefined): boolean {
  const r = useProjectRole(projectId);
  return r === "editor" || r === "integration_manager";
}

// Creating projects needs global admin/editor (plus a client role the server checks).
export function canCreateProjects(me: Me | null | undefined): boolean {
  return me?.role === "admin" || me?.role === "editor";
}

// Shows its children only to platform admins.
export function RequireAdmin({ children }: { children: React.ReactNode }): JSX.Element {
  const me = useContext(MeContext);
  if (!isAdmin(me)) {
    return React.createElement("div", { role: "alert", className: "rounded-md border border-danger/40 bg-danger/10 p-3 text-foreground" },
      "This page is for platform admins only.");
  }
  return React.createElement(React.Fragment, null, children);
}
