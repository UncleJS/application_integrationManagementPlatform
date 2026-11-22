// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// One client's people directory: contacts shared by every project of the
// client. The list is the People tab of the client page; New and the record
// open on their own pages under /clients/:clientId/people.
import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, isAbortError } from "../api.ts";
import { Loading } from "../components/ui.tsx";
import {
  DirectoryPeopleList, DirectoryPersonCreate, DirectoryPersonDetail, type PeopleDirectoryDef,
} from "../components/PeopleDirectory.tsx";
import { isClientAdmin, useMe } from "../access.ts";
import type { ClientRow } from "./ClientList.tsx";

export function clientPeopleDir(clientId: number | string): PeopleDirectoryDef {
  return {
    apiBase: `/api/v1/clients/${clientId}/people`,
    listPath: `/clients/${clientId}?tab=people`,
    recordPath: (id) => `/clients/${clientId}/people/${id}`,
    noun: "client contact",
  };
}

const DESCRIPTION = "Client contacts: people every project of this client can add from the directory.";

/** The People tab on the client page. `canEdit` as computed there (client admin / platform admin). */
export function ClientPeopleTab({ clientId, canEdit }: { clientId: number; canEdit: boolean }): JSX.Element {
  return <DirectoryPeopleList dir={clientPeopleDir(clientId)} canWrite={canEdit} />;
}

// Same rule as ClientDetail: platform admin, client admin from /auth/me, or
// the client row's my_role.
function useClient(clientId: string | undefined): { client: ClientRow | null; canEdit: boolean; loaded: boolean } {
  const me = useMe();
  const [client, setClient] = useState<ClientRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    setLoaded(false);
    api.get<ClientRow>(`/api/v1/clients/${clientId}`, { signal: ac.signal })
      .then((c) => { if (!ac.signal.aborted) { setClient(c); setLoaded(true); } })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) { setClient(null); setLoaded(true); } });
    return () => ac.abort();
  }, [clientId]);
  const id = clientId == null ? null : Number(clientId);
  const canEdit = isClientAdmin(me, id) || client?.my_role === "client_admin";
  return { client, canEdit, loaded };
}

function Crumb({ clientId, client }: { clientId: string | undefined; client: ClientRow | null }): JSX.Element {
  return (
    <Link to={`/clients/${clientId}?tab=people`} className="text-sm text-foreground underline">
      ← {client?.name ?? "Client"} · People
    </Link>
  );
}

export function ClientPersonCreate(): JSX.Element {
  const { clientId } = useParams();
  const { client, canEdit, loaded } = useClient(clientId);
  if (!loaded) return <Loading />;
  return (
    <div className="space-y-3">
      <Crumb clientId={clientId} client={client} />
      <DirectoryPersonCreate dir={clientPeopleDir(clientId!)} canWrite={canEdit}
        title="New client contact" description={DESCRIPTION} />
    </div>
  );
}

export function ClientPersonDetail(): JSX.Element {
  const { clientId, personId } = useParams();
  const { client, canEdit, loaded } = useClient(clientId);
  if (!loaded) return <Loading />;
  return (
    <div className="space-y-3">
      <Crumb clientId={clientId} client={client} />
      <DirectoryPersonDetail key={personId} dir={clientPeopleDir(clientId!)} personId={personId} canWrite={canEdit}
        description={DESCRIPTION} />
    </div>
  );
}
