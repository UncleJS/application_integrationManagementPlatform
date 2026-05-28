import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, ScreenHeader } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";
import { EntityForm } from "../components/EntityForm.tsx";

export function Flows(): JSX.Element {
  const { projectId } = useParams();
  const nav = useNavigate();
  const [rows, setRows] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>(`/api/v1/projects/${projectId}/flows`)); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, [projectId]);

  return (
    <div className="space-y-3">
      <ScreenHeader title="Flows" subtitle="Pipelines the engine runs. Triggered by schedule, webhook, poll, or on-demand."
        actions={<Button onClick={() => setCreating((c) => !c)}>{creating ? "Cancel" : "New flow"}</Button>} />
      {err && <ErrorBox>{err}</ErrorBox>}
      {creating && (
        <Card>
          <CardBody>
            <EntityForm
              fields={[
                { key: "name", label: "Name", kind: "text", required: true },
                { key: "direction", label: "Direction", kind: "select", options: [
                  { value: "a_to_b", label: "A → B" }, { value: "b_to_a", label: "B → A" }, { value: "bidirectional", label: "↔" },
                ] },
                { key: "triggerType", label: "Trigger", kind: "select", required: true, options: [
                  { value: "schedule", label: "Schedule" }, { value: "webhook", label: "Webhook" },
                  { value: "poll", label: "Poll" }, { value: "on_demand", label: "On demand" },
                ] },
                { key: "triggerCron", label: "Cron (when schedule/poll)", kind: "text", placeholder: "@daily | @hourly | */5 * * * *" },
                { key: "triggerEndpointId", label: "Trigger endpoint id (when webhook)", kind: "number" },
                { key: "operationTypes", label: "Operations", kind: "text", placeholder: "upsert" },
                { key: "expectedVolume", label: "Expected volume / run", kind: "number" },
                { key: "notes", label: "Notes", kind: "textarea" },
              ]}
              onSubmit={async (vals) => {
                await api.post(`/api/v1/projects/${projectId}/flows`, vals as any);
                setCreating(false); await load();
              }}
            />
          </CardBody>
        </Card>
      )}
      <EntityTable
        rows={rows ?? []}
        onRow={(r) => nav(`${r.id}`)}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "trigger_type", label: "Trigger" },
          { key: "trigger_cron", label: "Cron" },
          { key: "direction", label: "Dir" },
          { key: "expected_volume", label: "Vol", className: "tabnum" },
          { key: "created_at_UTC", label: "Created" },
        ]}
      />
    </div>
  );
}
