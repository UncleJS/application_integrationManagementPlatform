// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, CardHeader, Notice, ScreenHeader } from "../components/ui.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { useCanWriteProject } from "../access.ts";
import { useBackToList, useReplaceRecord } from "../listNav.ts";
import { flowFields } from "./Flows.tsx";

export function FlowCreate(): JSX.Element {
  const { projectId } = useParams();
  const canWrite = useCanWriteProject(projectId);
  const back = useBackToList(`/projects/${projectId}/flows`);
  const replaceRecord = useReplaceRecord();

  return (
    <div className="space-y-3">
      <ScreenHeader title="New flow" description="Define a new integration pipeline and how it is triggered."
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      {!canWrite ? (
        <Notice>You can view this project but not add flows to it.</Notice>
      ) : (
        <Card>
          <CardHeader>New flow</CardHeader>
          <CardBody>
            <EntityForm
              fields={flowFields}
              context={{ projectId }}
              submitLabel="Create"
              onSubmit={async (vals) => {
                const created = await api.post<{ id: number }>(`/api/v1/projects/${projectId}/flows`, vals as any);
                replaceRecord(`/projects/${projectId}/flows/${created.id}`);
              }}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
