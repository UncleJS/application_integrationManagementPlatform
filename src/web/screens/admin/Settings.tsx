// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin: platform-wide settings. The owning company is the
// organisation of every global person (the platform's own users and contacts).
// The execution adapter switch turns the optional n8n link-and-observe
// features on for the whole installation (off by default); the Git target
// switch does the same for design releases committed to Git.
import React, { useState } from "react";
import { api } from "../../api.ts";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, Pill, ScreenHeader } from "../../components/ui.tsx";
import { errorMessage } from "../../api.ts";
import { Link } from "react-router-dom";
import { EntityForm, type FieldDef } from "../../components/EntityForm.tsx";
import { formatUTCToLocal } from "../../components/DateTimeInput.tsx";
import { usePlatformSettings } from "../../platformSettings.ts";

const fields: FieldDef[] = [
  { key: "ownerCompanyName", label: "Owning company", kind: "text", placeholder: "e.g. Acme Integration Services",
    help: "The company that owns this platform. Every global person (platform users and global contacts) gets it as their organisation." },
  { key: "ownerCompanyCode", label: "Company code", kind: "text", placeholder: "e.g. AIS",
    help: "Optional short handle: letters, digits, '-' and '_'." },
];

export function Settings(): JSX.Element {
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = usePlatformSettings(tick);
  if (!s) return <Loading />;
  const toggleGit = async () => {
    setBusy(true); setErr(null); setNotice(null);
    try {
      await api.patch("/api/v1/settings", { gitTargetEnabled: !s.gitTargetEnabled });
      setNotice(s.gitTargetEnabled
        ? "Git publishing switched off. Existing releases are kept; new ones are not made."
        : "Git publishing switched on. Projects release to their client's Git target on approval, on lock or on request.");
      setTick((t) => t + 1);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const toggleAdapter = async () => {
    setBusy(true); setErr(null); setNotice(null);
    try {
      await api.patch("/api/v1/settings", { executionAdapterEnabled: !s.executionAdapterEnabled });
      setNotice(s.executionAdapterEnabled
        ? "Execution adapter switched off. Linked workflows are kept but hidden."
        : "Execution adapter switched on. Integration managers can now link flows to workflows.");
      setTick((t) => t + 1);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <ScreenHeader title="Settings" description="Platform-wide settings."
        subtitle={s.updatedAtUTC ? `Last updated ${formatUTCToLocal(s.updatedAtUTC)}` : undefined} />
      {notice && <Notice>{notice}</Notice>}
      {!s.ownerCompanyName && (
        <Notice>No owning company is set yet. Until one is set, global people keep their own Organisation value.</Notice>
      )}
      <Card>
        <CardHeader>Owning company</CardHeader>
        <CardBody>
          <EntityForm key={tick} fields={fields} submitLabel="Save changes"
            initial={{ ownerCompanyName: s.ownerCompanyName ?? "", ownerCompanyCode: s.ownerCompanyCode ?? "" }}
            onSubmit={async (vals) => {
              setNotice(null);
              await api.patch("/api/v1/settings", vals as any);
              setNotice("Saved. Global people now show the owning company as their organisation.");
              setTick((t) => t + 1);
            }} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <span>Execution adapter (n8n)</span>
            <Pill tone={s.executionAdapterEnabled ? "success" : "neutral"}>{s.executionAdapterEnabled ? "on" : "off"}</Pill>
          </div>
        </CardHeader>
        <CardBody className="space-y-2">
          <p className="text-sm text-foreground">
            Optional. When on, integration managers can link each flow to the workflow that implements it in an
            execution engine, per environment, and everyone on the project sees the runs the engine reports
            (observed, read-only). IMP never runs anything. Engines are configured
            under <Link className="underline" to="/admin/execution-targets">Execution targets</Link>.
          </p>
          {err && <ErrorBox>{err}</ErrorBox>}
          <Button variant={s.executionAdapterEnabled ? "danger" : "primary"} disabled={busy} onClick={toggleAdapter}>
            {s.executionAdapterEnabled ? "Switch off" : "Switch on"}
          </Button>
        </CardBody>
      </Card>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <span>Git target (design releases)</span>
            <Pill tone={s.gitTargetEnabled ? "success" : "neutral"}>{s.gitTargetEnabled ? "on" : "off"}</Pill>
          </div>
        </CardHeader>
        <CardBody className="space-y-2">
          <p className="text-sm text-foreground">
            Optional. When on, each approved or locked project (and each release an integration manager asks for)
            is committed as a numbered, tagged release (for example PROJ-01-v3) to its client's Git repository:
            the design as YAML and JSON, the documentation as Markdown and, with the execution adapter on, the
            linked workflows. Without it, design export stays a file download. Repositories are configured
            under <Link className="underline" to="/admin/git-targets">Git targets</Link>.
          </p>
          <Button variant={s.gitTargetEnabled ? "danger" : "primary"} disabled={busy} onClick={toggleGit}>
            {s.gitTargetEnabled ? "Switch off" : "Switch on"}
          </Button>
        </CardBody>
      </Card>
    </div>
  );
}
