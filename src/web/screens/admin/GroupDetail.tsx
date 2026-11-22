// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform admin: one user group on its own page (edit + members), and the
// New group page.
import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../../api.ts";
import { useBackToList, useReplaceRecord } from "../../listNav.ts";
import { Modal } from "../../components/Modal.tsx";
import { Button, Card, CardBody, CardHeader, ErrorBox, Loading, Notice, ScreenHeader } from "../../components/ui.tsx";
import { EntityForm } from "../../components/EntityForm.tsx";
import { rowToFormValues } from "../../rowMap.ts";
import { GroupMembers, fields, type GroupRow } from "./Groups.tsx";

export function GroupCreate(): JSX.Element {
  const back = useBackToList("/admin/groups");
  const replaceRecord = useReplaceRecord();
  return (
    <div className="space-y-3">
      <ScreenHeader title="New group" description="Create a group of users that receive client or project roles together."
        actions={<Button variant="secondary" onClick={back}>Cancel</Button>} />
      <Card>
        <CardHeader>New group</CardHeader>
        <CardBody>
          <EntityForm fields={fields} submitLabel="Create" onSubmit={async (vals) => {
            const g = await api.post<GroupRow>("/api/v1/admin/groups", vals as any);
            // Next step is usually adding members: the detail page offers that.
            replaceRecord(`/admin/groups/${g.id}`);
          }} />
        </CardBody>
      </Card>
    </div>
  );
}

export function GroupDetail(): JSX.Element {
  const { groupId } = useParams();
  const back = useBackToList("/admin/groups");
  const [group, setGroup] = useState<GroupRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    setErr(null);
    api.get<GroupRow>(`/api/v1/admin/groups/${groupId}`, { signal: ac.signal })
      .then((g) => { if (!ac.signal.aborted) setGroup(g); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [groupId, tick]);

  if (err && !group) return <ErrorBox>{err}</ErrorBox>;
  if (!group) return <Loading />;
  const archived = group.archived_at_UTC != null;

  return (
    <div className="space-y-3">
      <ScreenHeader title={group.name} description="Edit this group and manage its members."
        subtitle={group.member_count != null ? `${group.member_count} member${group.member_count === 1 ? "" : "s"}` : undefined}
        actions={
          <div className="flex items-center gap-2">
            {!archived && <Button variant="secondary" onClick={() => setMembersOpen(true)}>Members</Button>}
            <Button variant="primary" onClick={back}>Close</Button>
          </div>
        } />
      {err && <ErrorBox>{err}</ErrorBox>}
      {archived ? (
        <Notice>This group is archived. Restore it from the group list to edit it.</Notice>
      ) : (
        <Card>
          <CardHeader>Edit group</CardHeader>
          <CardBody>
            <EntityForm key={group.id} fields={fields} initial={rowToFormValues(group, fields)} submitLabel="Save changes"
              onSubmit={async (vals) => { await api.patch(`/api/v1/admin/groups/${group.id}`, vals as any); back(); }} />
          </CardBody>
        </Card>
      )}

      <Modal open={membersOpen} onClose={() => { setMembersOpen(false); setTick((t) => t + 1); }} widthClass="max-w-2xl"
        title={`Members — ${group.name}`}>
        {membersOpen && <GroupMembers group={group} />}
      </Modal>
    </div>
  );
}
