import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import type { EntityScreenSchema } from "../entitySchemas.ts";

export function EntityScreen({ schema }: { schema: EntityScreenSchema }): JSX.Element {
  const { projectId } = useParams();
  const [rows, setRows] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>(schema.listUrl(projectId!))); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, [projectId, schema.path]);

  return (
    <div className="space-y-3">
      <ScreenHeader title={schema.label} subtitle={`/${schema.path}`}
        actions={<Button onClick={() => setCreating((c) => !c)}>{creating ? "Cancel" : "New"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {creating && (
        <Card>
          <CardBody>
            <EntityForm
              fields={schema.fields}
              onSubmit={async (vals) => {
                await api.post(schema.createUrl(projectId!), vals as any);
                setCreating(false);
                await load();
              }}
            />
          </CardBody>
        </Card>
      )}
      <EntityTable rows={rows ?? []} columns={schema.columns} />
    </div>
  );
}
