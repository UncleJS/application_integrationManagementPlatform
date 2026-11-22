// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// New project, on its own page. ?clientId=<id> (from a client page or a
// filtered project list) fixes the client instead of offering a picker.
import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api.ts";
import { useBackToList, useReplaceRecord } from "../listNav.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Notice, ScreenHeader } from "../components/ui.tsx";
import { EntityForm, type FieldDef } from "../components/EntityForm.tsx";
import { canCreateProjects, useMe, useReloadMe } from "../access.ts";
import { UNASSIGNED, baseFields, useProjectFields, withClientId } from "./projectFields.ts";

export function ProjectCreate(): JSX.Element {
  const me = useMe();
  const reloadMe = useReloadMe();
  const back = useBackToList("/projects");
  const replaceRecord = useReplaceRecord();
  const [params] = useSearchParams();
  const [err, setErr] = useState<string | null>(null);
  const { clients, fields } = useProjectFields(setErr, me);
  const mayCreate = canCreateProjects(me);

  const createInitial = useMemo(() => {
    const cid = params.get("clientId");
    return cid && cid !== UNASSIGNED ? { clientId: cid } : undefined;
  }, [params]);

  // Coming from a client page: the client is fixed and shown, not picked.
  const createFields = useMemo<FieldDef[]>(() => {
    if (!createInitial) return fields;
    const c = clients.find((x) => String(x.id) === createInitial.clientId);
    return [
      baseFields[0]!,
      { key: "_client", label: "Client / System", kind: "custom",
        render: () => <div className="text-sm text-foreground">{c ? `${c.code} — ${c.name}` : `Client #${createInitial.clientId}`}</div> },
      ...baseFields.slice(1),
    ];
  }, [createInitial, fields, clients]);

  return (
    <div className="space-y-3">
      <ScreenHeader title="New project" description="Create an integration project; you become its integration manager."
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {!mayCreate ? (
        <Notice>Creating projects needs the platform admin or editor role.</Notice>
      ) : (
        <Card>
          <CardHeader>New project</CardHeader>
          <CardBody>
            <EntityForm
              key={createInitial?.clientId ?? "new"}
              fields={createFields}
              submitLabel="Create"
              onSubmit={async (vals) => {
                // Pre-filled client (from a client page) counts as chosen.
                const body = withClientId({ ...(createInitial ?? {}), ...vals });
                const p = await api.post<any>("/api/v1/projects", body as any);
                reloadMe();             // the creator becomes integration manager
                replaceRecord(`/projects/${p.id}`);
              }}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
