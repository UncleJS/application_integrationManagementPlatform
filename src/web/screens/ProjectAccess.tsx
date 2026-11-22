// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Project "Access" tab: who can see and change this project. Direct and group
// grants are editable by the integration manager (or a client admin / platform
// admin); grants inherited from the client are read-only.
import React from "react";
import { useParams } from "react-router-dom";
import { ScreenHeader } from "../components/ui.tsx";
import { RoleAssignmentsPanel } from "../components/RoleAssignmentsPanel.tsx";
import { useProjectRole, useReloadMe } from "../access.ts";

const PROJECT_GRANTABLE = ["editor", "viewer"] as const;

export function ProjectAccess(): JSX.Element {
  const { projectId } = useParams();
  const role = useProjectRole(projectId);
  const reloadMe = useReloadMe();
  if (!projectId) return <></>;
  const canManage = role === "integration_manager";
  return (
    <div className="space-y-3">
      <ScreenHeader title="Access"
        subtitle={
          "Editors change data and run flows; viewers are read-only. The integration manager (set on Overview) also manages this list. "
          + (canManage ? "" : "You can view this list but not change it.")
        } />
      <RoleAssignmentsPanel scope="project" scopeId={projectId} canManage={canManage}
        grantableRoles={PROJECT_GRANTABLE} title="Project roles" onChanged={reloadMe} />
    </div>
  );
}
