// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// New client, on its own page (platform admins only).
import React from "react";
import { api } from "../api.ts";
import { useBackToList, useReplaceRecord } from "../listNav.ts";
import { Button, Card, CardBody, CardHeader, Notice, ScreenHeader } from "../components/ui.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { isAdmin, useMe } from "../access.ts";
import { clientFields, type ClientRow } from "./ClientList.tsx";

export function ClientCreate(): JSX.Element {
  const me = useMe();
  const back = useBackToList("/clients");
  const replaceRecord = useReplaceRecord();

  return (
    <div className="space-y-3">
      <ScreenHeader title="New client" description="Create a client to group projects and give roles across them."
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      {!isAdmin(me) ? (
        <Notice>Only platform admins create clients.</Notice>
      ) : (
        <Card>
          <CardHeader>New client</CardHeader>
          <CardBody>
            <EntityForm fields={clientFields} submitLabel="Create" onSubmit={async (vals) => {
              const c = await api.post<ClientRow>("/api/v1/clients", vals as any);
              replaceRecord(`/clients/${c.id}`);
            }} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
