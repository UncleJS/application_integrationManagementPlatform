// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: platform-wide settings. The owning company is the
// organisation of every global person (the platform's own users and contacts).
import React, { useState } from "react";
import { api } from "../../api.ts";
import { Card, CardBody, CardHeader, Loading, Notice, ScreenHeader } from "../../components/ui.tsx";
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
  const s = usePlatformSettings(tick);
  if (!s) return <Loading />;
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
    </div>
  );
}
