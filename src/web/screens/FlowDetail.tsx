// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../components/ui.tsx";
import { FlowLinksPanel } from "../components/FlowLinksPanel.tsx";
import { RaciPanel } from "../components/RaciPanel.tsx";
import { ImplementationPanel } from "../components/ImplementationPanel.tsx";
import { DriftReport } from "../components/DriftReport.tsx";
import { DeployPanel } from "../components/DeployPanel.tsx";
import { usePlatformSettings } from "../platformSettings.ts";
import { Tabs } from "../components/Tabs.tsx";
import { EntityForm } from "../components/EntityForm.tsx";
import { rowToFormValues } from "../rowMap.ts";
import { useCanWriteProject } from "../access.ts";
import { useBackToList } from "../listNav.ts";
import { flowFields } from "./Flows.tsx";

interface FlowRow {
  id: number;
  stable_id?: string;
  name?: string;
  trigger_type?: string;
  trigger_cron?: string | null;
  project_id?: number;
  archived_at_UTC?: string | null;
  [k: string]: unknown;
}

export function FlowDetail(): JSX.Element {
  const { flowId, projectId: routeProjectId } = useParams();
  const [flow, setFlow] = useState<FlowRow | null>(null);
  const [flowErr, setFlowErr] = useState<string | null>(null);
  // The route is nested under the project; fall back to the loaded flow.
  const projectId = routeProjectId ?? (flow?.project_id != null ? String(flow.project_id) : undefined);
  const canWrite = useCanWriteProject(projectId);
  const backToList = useBackToList(projectId ? `/projects/${projectId}/flows` : "/");
  // The Implementation tab exists only while the optional execution adapter is on.
  const settings = usePlatformSettings();
  const adapterOn = settings?.executionAdapterEnabled === true;
  // The Drift and Deploy tabs need both optional adapters (n8n and the Git target).
  const driftOn = adapterOn && settings?.gitTargetEnabled === true;

  useEffect(() => {
    const ac = new AbortController();
    setFlow(null); setFlowErr(null);
    api.get<FlowRow>(`/api/v1/flows/${flowId}`, { signal: ac.signal })
      .then((f) => { if (!ac.signal.aborted) { setFlow(f); setFlowErr(null); } })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setFlowErr(errorMessage(e)); });
    return () => ac.abort();
  }, [flowId]);

  if (flowErr) return <ErrorBox>{flowErr}</ErrorBox>;
  if (!flow) return <Loading />;
  return (
    <div className="space-y-3">
      <ScreenHeader title={`${flow.stable_id} ${flow.name}`} description="Steps, trigger and ownership of this flow." subtitle={`trigger=${flow.trigger_type}${flow.trigger_cron ? ` cron=${flow.trigger_cron}` : ""}`}
        actions={<Button variant="primary" onClick={backToList}>Close</Button>} />
      <Tabs ariaLabel="Flow sections" tabs={[
        { key: "details", label: "Details", content: (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <span>Details</span>
                {flow.stable_id && <Pill>{flow.stable_id}</Pill>}
                <span className="text-secondary tabnum">#{flow.id}</span>
              </div>
            </CardHeader>
            <CardBody>
              {flow.archived_at_UTC != null ? (
                <Notice>This flow is archived. Restore it from the flows list to edit it.</Notice>
              ) : canWrite ? (
                <EntityForm
                  key={flow.id}
                  fields={flowFields}
                  context={{ projectId }}
                  initial={rowToFormValues(flow, flowFields)}
                  submitLabel="Save changes"
                  onSubmit={async (vals) => {
                    await api.patch(`/api/v1/flows/${flow.id}`, vals as any);
                    backToList();
                  }}
                />
              ) : (
                <FlowDetailsReadOnly flow={flow} />
              )}
            </CardBody>
          </Card>
        ) },
        { key: "links", label: "Mappings & connections", hidden: !(flowId && flow.project_id != null), content: flowId && flow.project_id != null && (
          <FlowLinksPanel flowId={flowId} projectId={Number(flow.project_id)} />
        ) },
        { key: "raci", label: "RACI", hidden: !(flowId && flow.project_id != null), content: flowId && flow.project_id != null && (
          <RaciPanel variant="card" projectId={String(flow.project_id)} workItemType="flow" workItemId={Number(flowId)}
            label={flow.name} />
        ) },
        { key: "implementation", label: "Implementation", hidden: !(adapterOn && flowId && flow.project_id != null), content: adapterOn && flowId && flow.project_id != null && (
          <ImplementationPanel flowId={Number(flowId)} projectId={Number(flow.project_id)} />
        ) },
        { key: "drift", label: "Drift", hidden: !(driftOn && flowId && flow.project_id != null), content: driftOn && flowId && flow.project_id != null && (
          <DriftReport base={`/api/v1/flows/${flowId}/drift`} projectId={String(flow.project_id)} showFlow={false} />
        ) },
        { key: "deploy", label: "Deploy", hidden: !(driftOn && flowId && flow.project_id != null), content: driftOn && flowId && flow.project_id != null && (
          <DeployPanel flowId={Number(flowId)} projectId={Number(flow.project_id)} />
        ) },
      ]} />
    </div>
  );
}

// Read-only view of the form fields for users who cannot edit the flow.
function FlowDetailsReadOnly({ flow }: { flow: FlowRow }): JSX.Element {
  const values = rowToFormValues(flow, flowFields);
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-2">
      {flowFields.map((f) => {
        const v = values[f.key];
        const text = v == null || v === "" ? "—" : String(v);
        return (
          <div key={f.key} className="min-w-0">
            <dt className="text-secondary">{f.label}</dt>
            <dd className="whitespace-pre-wrap break-words text-foreground">{text}</dd>
          </div>
        );
      })}
    </dl>
  );
}
