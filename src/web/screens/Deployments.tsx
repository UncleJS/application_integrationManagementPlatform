// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Project › Deployments: every deploy of a generated workflow to an
// environment's n8n, from the UI or CI (Phase 4, needs the execution adapter
// and Git publishing on). Deploys start from Flow › Deploy or the CI route.
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { ErrorBox, Loading, Notice, ScreenHeader } from "../components/ui.tsx";
import { DeploymentTable, type DeploymentRow } from "../components/DeployPanel.tsx";

export function Deployments(): JSX.Element {
  const { projectId } = useParams();
  const [data, setData] = useState<{ enabled: boolean; items: DeploymentRow[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setData(null); setErr(null);
    api.get<{ enabled: boolean; items: DeploymentRow[] }>(`/api/v1/projects/${projectId}/deployments`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setData(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId]);
  return (
    <div className="space-y-3">
      <ScreenHeader title="Deployments"
        description="Generated workflows deployed to each environment's n8n, from the UI or CI. Start a deploy from a flow's Deploy tab." />
      {err && <ErrorBox>{err}</ErrorBox>}
      {!err && !data && <Loading />}
      {data && !data.enabled && <Notice>Generate and deploy are off. An admin turns on both the execution adapter and the Git target.</Notice>}
      {data?.enabled && <DeploymentTable rows={data.items} showFlow />}
    </div>
  );
}
