// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// New record of a project entity on its own page at `<path>/new`. Create opens
// the new record's page; Cancel returns to the list it came from.
import React from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { invalidateFkForPath } from "../fk.ts";
import { Button, Card, CardBody, Notice, ScreenHeader } from "../components/ui.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";
import { useCanWriteProject } from "../access.ts";
import { useBackToList, useReplaceRecord } from "../listNav.ts";
import { singular } from "./EntityDetail.tsx";

export function EntityCreate({ schema }: { schema: EntityScreenSchema }): JSX.Element {
  const { projectId } = useParams();
  const listPath = `/projects/${projectId}/${schema.path}`;
  const back = useBackToList(listPath);
  const replaceRecord = useReplaceRecord();
  const canWrite = useCanWriteProject(projectId);

  return (
    <div className="space-y-3">
      <ScreenHeader title={`New ${schema.singularLabel ?? singular(schema.label)}`} description={schema.description}
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      {!canWrite ? <Notice>You have read-only access to this project.</Notice> : (
        <Card>
          <CardBody>
            <EntityForm
              fields={schema.fields}
              context={{ projectId, editingRow: undefined }}
              submitLabel="Create"
              onSubmit={async (vals) => {
                const created = await api.post<any>(schema.createUrl(projectId!), vals as any);
                if (projectId) invalidateFkForPath(schema.path, projectId);
                if (created?.id != null) replaceRecord(`${listPath}/${created.id}`);
                else back();
              }}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
