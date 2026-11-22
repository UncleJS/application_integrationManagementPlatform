// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: the global people directory. Contacts here can be added to
// any project (People tab → Add from directory); edits show on every project
// that uses them.
import React from "react";
import { useParams } from "react-router-dom";
import { ScreenHeader } from "../../components/ui.tsx";
import {
  DirectoryPeopleList, DirectoryPersonCreate, DirectoryPersonDetail, type PeopleDirectoryDef,
} from "../../components/PeopleDirectory.tsx";
import { isAdmin, useMe } from "../../access.ts";

export const globalPeopleDir: PeopleDirectoryDef = {
  apiBase: "/api/v1/people",
  listPath: "/admin/people",
  recordPath: (id) => `/admin/people/${id}`,
  noun: "global contact",
};

const DESCRIPTION = "Global contacts: people any project can add from the directory.";

export function People(): JSX.Element {
  const me = useMe();
  return (
    <DirectoryPeopleList dir={globalPeopleDir} canWrite={isAdmin(me)}
      header={(actions) => <ScreenHeader title="People" description={DESCRIPTION} actions={actions} />} />
  );
}

export function PersonCreate(): JSX.Element {
  const me = useMe();
  return <DirectoryPersonCreate dir={globalPeopleDir} canWrite={isAdmin(me)} title="New global contact" description={DESCRIPTION} />;
}

export function PersonDetail(): JSX.Element {
  const me = useMe();
  const { personId } = useParams();
  return <DirectoryPersonDetail key={personId} dir={globalPeopleDir} personId={personId} canWrite={isAdmin(me)} description={DESCRIPTION} />;
}
