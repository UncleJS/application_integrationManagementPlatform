// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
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
import { Flows } from "./screens/Flows.tsx";
import { FlowDetail } from "./screens/FlowDetail.tsx";
import { DeadLetter } from "./screens/DeadLetter.tsx";
import { Audit } from "./screens/Audit.tsx";
import { Validate } from "./screens/Validate.tsx";
import { ProjectAccess } from "./screens/ProjectAccess.tsx";
import { ClientList } from "./screens/ClientList.tsx";
import { ClientDetail } from "./screens/ClientDetail.tsx";
import { ChangePassword } from "./screens/ChangePassword.tsx";
import { AdminShell } from "./screens/admin/AdminShell.tsx";
import { Users } from "./screens/admin/Users.tsx";
import { Groups } from "./screens/admin/Groups.tsx";
import { Home } from "./screens/Home.tsx";
import { UserGuide } from "./screens/Documents.tsx";
import { RelationshipMap } from "./screens/RelationshipMap.tsx";
import { Raci } from "./screens/Raci.tsx";
import { entityScreens } from "./entitySchemas.ts";

const root = document.getElementById("root")!;
createRoot(root).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<App />}>
          <Route index element={<Home />} />
          <Route path="projects" element={<ProjectList />} />
          <Route path="clients" element={<ClientList />} />
          <Route path="clients/:clientId" element={<ClientDetail />} />
          <Route path="account/password" element={<ChangePassword />} />
          <Route path="admin" element={<AdminShell />}>
            <Route index element={<Navigate to="users" replace />} />
            <Route path="users" element={<Users />} />
            <Route path="groups" element={<Groups />} />
          </Route>
          <Route path="documents" element={<Navigate to="/documents/user-guide" replace />} />
          <Route path="documents/user-guide" element={<UserGuide />} />
          <Route path="projects/:projectId" element={<ProjectShell />}>
            <Route index element={<ProjectOverview />} />
            <Route path="validate" element={<Validate />} />
            <Route path="map" element={<RelationshipMap />} />
            <Route path="raci" element={<Raci />} />
            <Route path="flows" element={<Flows />} />
            <Route path="flows/:flowId" element={<FlowDetail />} />
            <Route path="dead-letter" element={<DeadLetter />} />
            <Route path="audit" element={<Audit />} />
            <Route path="access" element={<ProjectAccess />} />
            <Route path="members" element={<Navigate to="../access" replace />} />
            {entityScreens.map((es) => (
              <Route key={es.path} path={es.path} element={<EntityScreen key={es.path} schema={es} />} />
            ))}
          </Route>
          <Route path="*" element={<Navigate to="/projects" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
