// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import "./styles.css";
import { App } from "./App.tsx";
import { Login } from "./screens/Login.tsx";
import { ProjectList } from "./screens/ProjectList.tsx";
import { ProjectShell } from "./screens/ProjectShell.tsx";
import { ProjectOverview } from "./screens/ProjectOverview.tsx";
import { EntityScreen } from "./screens/EntityScreen.tsx";
import { EntityDetail } from "./screens/EntityDetail.tsx";
import { EntityCreate } from "./screens/EntityCreate.tsx";
import { Flows } from "./screens/Flows.tsx";
import { FlowDetail } from "./screens/FlowDetail.tsx";
import { FlowCreate } from "./screens/FlowCreate.tsx";
import { ProjectCreate } from "./screens/ProjectCreate.tsx";
import { ClientCreate } from "./screens/ClientCreate.tsx";
import { Audit } from "./screens/Audit.tsx";
import { Releases } from "./screens/Releases.tsx";
import { Deployments } from "./screens/Deployments.tsx";
import { Drift } from "./screens/Drift.tsx";
import { Completeness } from "./screens/Completeness.tsx";
import { AccessRedirect } from "./screens/ProjectAccess.tsx";
import { ClientList } from "./screens/ClientList.tsx";
import { ClientDetail } from "./screens/ClientDetail.tsx";
import { ChangePassword } from "./screens/ChangePassword.tsx";
import { AdminShell } from "./screens/admin/AdminShell.tsx";
import { Users } from "./screens/admin/Users.tsx";
import { Groups } from "./screens/admin/Groups.tsx";
import { GroupCreate, GroupDetail } from "./screens/admin/GroupDetail.tsx";
import { Settings as AdminSettings } from "./screens/admin/Settings.tsx";
import { ExecutionTargets } from "./screens/admin/ExecutionTargets.tsx";
import { GitTargets } from "./screens/admin/GitTargets.tsx";
import { ApiTokens } from "./screens/admin/ApiTokens.tsx";
import { People as AdminPeople, PersonCreate as AdminPersonCreate, PersonDetail as AdminPersonDetail } from "./screens/admin/People.tsx";
import { ClientPersonCreate, ClientPersonDetail } from "./screens/ClientPeople.tsx";
import { Home } from "./screens/Home.tsx";
import { UserGuide } from "./screens/Documents.tsx";
import { RelationshipMap } from "./screens/RelationshipMap.tsx";
import { Raci } from "./screens/Raci.tsx";
import { entityScreens } from "./entitySchemas.ts";
import { OverviewTabRedirect, isOverviewEntityTab } from "./overviewTabs.ts";

const root = document.getElementById("root")!;
createRoot(root).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<App />}>
          <Route index element={<Home />} />
          <Route path="projects" element={<ProjectList />} />
          <Route path="projects/new" element={<ProjectCreate />} />
          <Route path="clients" element={<ClientList />} />
          <Route path="clients/new" element={<ClientCreate />} />
          <Route path="clients/:clientId" element={<ClientDetail />} />
          <Route path="clients/:clientId/people/new" element={<ClientPersonCreate />} />
          <Route path="clients/:clientId/people/:personId" element={<ClientPersonDetail />} />
          <Route path="account/password" element={<ChangePassword />} />
          <Route path="admin" element={<AdminShell />}>
            <Route index element={<Navigate to="users" replace />} />
            <Route path="users" element={<Users />} />
            <Route path="groups" element={<Groups />} />
            <Route path="groups/new" element={<GroupCreate />} />
            <Route path="groups/:groupId" element={<GroupDetail />} />
            <Route path="people" element={<AdminPeople />} />
            <Route path="people/new" element={<AdminPersonCreate />} />
            <Route path="people/:personId" element={<AdminPersonDetail />} />
            <Route path="execution-targets" element={<ExecutionTargets />} />
            <Route path="git-targets" element={<GitTargets />} />
            <Route path="api-tokens" element={<ApiTokens />} />
            <Route path="settings" element={<AdminSettings />} />
          </Route>
          <Route path="documents" element={<Navigate to="/documents/user-guide" replace />} />
          <Route path="documents/user-guide" element={<UserGuide />} />
          <Route path="projects/:projectId" element={<ProjectShell />}>
            <Route index element={<ProjectOverview />} />
            <Route path="completeness" element={<Completeness />} />
            <Route path="validate" element={<Navigate to="../completeness" replace />} />
            <Route path="map" element={<RelationshipMap />} />
            <Route path="raci" element={<Raci />} />
            <Route path="flows" element={<Flows />} />
            <Route path="flows/new" element={<FlowCreate />} />
            <Route path="flows/:flowId" element={<FlowDetail />} />
            <Route path="releases" element={<Releases />} />
            <Route path="drift" element={<Drift />} />
            <Route path="deployments" element={<Deployments />} />
            <Route path="audit" element={<Audit />} />
            <Route path="access" element={<AccessRedirect />} />
            <Route path="members" element={<AccessRedirect />} />
            {entityScreens.flatMap((es) => [
              <Route key={es.path} path={es.path} element={isOverviewEntityTab(es.path)
                ? <OverviewTabRedirect tab={es.path} />
                : <EntityScreen key={es.path} schema={es} />} />,
              <Route key={`${es.path}/new`} path={`${es.path}/new`} element={<EntityCreate key={es.path} schema={es} />} />,
              <Route key={`${es.path}/:id`} path={`${es.path}/:id`} element={<EntityDetail key={es.path} schema={es} />} />,
            ])}
          </Route>
          <Route path="*" element={<Navigate to="/projects" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
