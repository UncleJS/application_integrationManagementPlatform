import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Card, CardBody, ErrorBox, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";

export function Audit(): JSX.Element {
  const { projectId } = useParams();
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.get<any[]>(`/api/v1/projects/${projectId}/audit`).then(setRows).catch((e) => setErr((e as Error).message));
  }, [projectId]);

  return (
    <div className="space-y-3">
      <ScreenHeader title="Audit" subtitle="Every write through the API; written atomically with the mutation it records." />
      {err && <ErrorBox>{err}</ErrorBox>}
      <Card><CardBody>
        <EntityTable
          rows={rows ?? []}
          showArchived={false}
          columns={[
            { key: "id", label: "#", className: "tabnum" },
            { key: "occurred_at_UTC", label: "When" },
            { key: "actor_label", label: "Actor" },
            { key: "entity_type", label: "Entity" },
            { key: "entity_id", label: "Id", className: "tabnum" },
            { key: "action", label: "Action" },
          ]}
        />
      </CardBody></Card>
    </div>
  );
}
