// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Project › Drift: every linked flow and environment compared with the
// project's latest design release (Phase 3, needs the execution adapter and
// Git publishing on). Editors can run the check now; CI can too (API token).
import React from "react";
import { useParams } from "react-router-dom";
import { ScreenHeader } from "../components/ui.tsx";
import { DriftReport } from "../components/DriftReport.tsx";

export function Drift(): JSX.Element {
  const { projectId } = useParams();
  return (
    <div className="space-y-3">
      <ScreenHeader title="Drift"
        description="Do the linked workflows still do what the latest design release says? Trigger, hosts, credentials and mapped fields are compared." />
      {projectId && <DriftReport base={`/api/v1/projects/${projectId}/drift`} projectId={projectId} showFlow />}
    </div>
  );
}
