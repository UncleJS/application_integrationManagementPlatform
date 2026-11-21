// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";
import { useParams } from "react-router-dom";
import { usePagedList } from "../usePagedList.ts";
import { Pager } from "../components/Pager.tsx";
import { Card, CardBody, ErrorBox, Loading, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";

interface AuditRow {
  id: number;
  occurred_at_UTC: string;
  actor_label: string;
  entity_type: string;
  entity_id: number;
  action: string;
  [k: string]: unknown;
}

export function Audit(): JSX.Element {
  const { projectId } = useParams();
  const list = usePagedList<AuditRow>(projectId ? `/api/v1/projects/${projectId}/audit` : null);
  const { rows, err } = list;

  return (
    <div className="space-y-3">
      <ScreenHeader title="Audit" subtitle="Every write through the API; written atomically with the mutation it records. Times are shown in your local time zone." />
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card><CardBody className="space-y-3">
        {rows == null ? (
          err ? null : <Loading />
        ) : (
          <EntityTable
            rows={rows}
            showArchived={false}
            columns={[
              { key: "id", label: "#", className: "tabnum" },
              { key: "occurred_at_UTC", label: "When", className: "tabnum" },
              { key: "actor_label", label: "Actor" },
              { key: "entity_type", label: "Entity" },
              { key: "entity_id", label: "Id", className: "tabnum" },
              { key: "action", label: "Action" },
            ]}
          />
        )}
        <Pager offset={list.offset} limit={list.limit} count={rows?.length ?? 0} loading={list.loading} onChange={list.setOffset} />
      </CardBody></Card>
    </div>
  );
}
