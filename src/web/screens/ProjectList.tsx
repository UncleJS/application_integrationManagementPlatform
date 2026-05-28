import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Input, ScreenHeader, Textarea } from "../components/ui.tsx";
import { EntityTable } from "../components/EntityTable.tsx";

export function ProjectList(): JSX.Element {
  const nav = useNavigate();
  const [rows, setRows] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    setErr(null);
    try { setRows(await api.get<any[]>("/api/v1/projects")); }
    catch (e) { setErr((e as Error).message); }
  }
  useEffect(() => { load(); }, []);

  async function create() {
    if (!name) return;
    try {
      const p = await api.post<any>("/api/v1/projects", { name, problemStatement: notes });
      nav(`/projects/${p.id}`);
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div>
      <ScreenHeader
        title="Projects"
        subtitle="Each project is one integration scope. Adding a new system/flow happens through the data — never through code."
        actions={<Button onClick={() => setCreating((c) => !c)}>{creating ? "Cancel" : "New project"}</Button>}
      />
      {err && <ErrorBox>{err}</ErrorBox>}
      {creating && (
        <Card className="mb-4">
          <CardBody className="space-y-2">
            <Input placeholder="Project name (must be unique among active)" value={name} onChange={(e) => setName(e.target.value)} />
            <Textarea placeholder="Problem statement (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
              <Button onClick={create}>Create</Button>
            </div>
          </CardBody>
        </Card>
      )}
      <EntityTable
        rows={rows ?? []}
        onRow={(r) => nav(`/projects/${r.id}`)}
        columns={[
          { key: "stable_id", label: "ID", className: "tabnum" },
          { key: "name", label: "Name" },
          { key: "status", label: "Status" },
          { key: "created_at_UTC", label: "Created" },
        ]}
        emptyText="No projects yet. Click ‘New project’."
      />
    </div>
  );
}
