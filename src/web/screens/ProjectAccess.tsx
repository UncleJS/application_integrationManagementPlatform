// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Project roles and People roles: two tabs on the project Overview (the
// former Access page). Project roles = who can see and change this project;
// direct and group grants are editable by the integration manager (or a client
// admin / platform admin), grants inherited from the client are read-only.
// People roles = roles people can hold on this project (People tab).
import React from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { Notice } from "../components/ui.tsx";
import { RoleAssignmentsPanel } from "../components/RoleAssignmentsPanel.tsx";
import { PersonRoleOptionsPanel } from "../components/PersonRoleOptionsPanel.tsx";
import { useProjectLock, useProjectRole, useReloadMe } from "../access.ts";

const PROJECT_GRANTABLE = ["editor", "viewer"] as const;

/** "Project roles" tab body on the project Overview. */
export function ProjectRolesTab({ projectId }: { projectId: string }): JSX.Element {
  const role = useProjectRole(projectId);
  const reloadMe = useReloadMe();
  const canManage = role === "integration_manager";
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground/80">Who can edit or view this project: editors change data, viewers are read-only.</p>
      {!canManage && <Notice>You can view this list but not change it. The integration manager (set on Overview) manages it.</Notice>}
      <RoleAssignmentsPanel scope="project" scopeId={projectId} canManage={canManage}
        grantableRoles={PROJECT_GRANTABLE} title="Project roles" onChanged={reloadMe} />
    </div>
  );
}

/** "People roles" tab body on the project Overview. */
export function PeopleRolesTab({ projectId }: { projectId: string }): JSX.Element {
  const role = useProjectRole(projectId);
  const lock = useProjectLock();
  const canManage = role === "integration_manager";
  return (
    <div className="space-y-3">
      {canManage && lock != null && <Notice>The project is locked, so its People roles list can't be changed until it is unlocked.</Notice>}
      <PersonRoleOptionsPanel scope="project" scopeId={projectId} canEdit={canManage && lock == null} />
    </div>
  );
}

/** Old /access and /members links: open the matching tab on Overview. */
export function AccessRedirect(): JSX.Element {
  const [params] = useSearchParams();
  const tab = params.get("tab") === "people-roles" ? "people-roles" : "access";
  return <Navigate to={`..?tab=${tab}`} replace />;
}
