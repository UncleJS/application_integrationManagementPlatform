// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: the global people directory. Contacts here can be added to
// any project (People tab → Add from directory); edits show on every project
// that uses them. While an owning company is set (Admin > Settings), it is
// every global person's organisation and the field is read-only here.
import React, { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { ScreenHeader } from "../../components/ui.tsx";
import type { FieldDef } from "../../components/EntityForm.tsx";
import {
  DirectoryPeopleList, DirectoryPersonCreate, DirectoryPersonDetail, type PeopleDirectoryDef,
} from "../../components/PeopleDirectory.tsx";
import { isAdmin, useMe } from "../../access.ts";
import { personFields } from "../../personFields.ts";
import { usePlatformSettings } from "../../platformSettings.ts";

export const globalPeopleDir: PeopleDirectoryDef = {
  apiBase: "/api/v1/people",
  listPath: "/admin/people",
  recordPath: (id) => `/admin/people/${id}`,
  noun: "global contact",
};

const DESCRIPTION = "Global contacts: people any project can add from the directory.";

/** The global directory, with Organisation fixed to the owning company when one is set. */
function useGlobalDir(): PeopleDirectoryDef {
  const s = usePlatformSettings();
  const owner = s?.ownerCompanyName ?? null;
  return useMemo(() => {
    if (!owner) return globalPeopleDir;
    const fields: FieldDef[] = personFields.map((f) => f.key !== "org" ? f : {
      key: "org", label: "Organisation", kind: "custom",
      render: () => (
        <div className="text-sm text-foreground">
          {owner}{" "}
          <span className="text-[11px] text-secondary">
            (the owning company, set in <Link to="/admin/settings" className="underline">Admin › Settings</Link>)
          </span>
        </div>
      ),
    });
    return { ...globalPeopleDir, fields };
  }, [owner]);
}

export function People(): JSX.Element {
  const me = useMe();
  const dir = useGlobalDir();
  return (
    <DirectoryPeopleList dir={dir} canWrite={isAdmin(me)}
      header={(actions) => <ScreenHeader title="People" description={DESCRIPTION} actions={actions} />} />
  );
}

export function PersonCreate(): JSX.Element {
  const me = useMe();
  const dir = useGlobalDir();
  return <DirectoryPersonCreate dir={dir} canWrite={isAdmin(me)} title="New global contact" description={DESCRIPTION} />;
}

export function PersonDetail(): JSX.Element {
  const me = useMe();
  const { personId } = useParams();
  const dir = useGlobalDir();
  return <DirectoryPersonDetail key={personId} dir={dir} personId={personId} canWrite={isAdmin(me)} description={DESCRIPTION} />;
}
