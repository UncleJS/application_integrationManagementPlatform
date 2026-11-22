// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Per-environment overrides (overlays) of an endpoint or a connection: one
// line per project environment, showing the values that differ in that
// environment or "inherits default". Saving upserts the environment's overlay
// (every field is replaced); Clear archives it so the defaults apply again.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorMessage, isAbortError, withPage } from "../api.ts";
import { camelToSnake } from "../rowMap.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Loading, Pill } from "./ui.tsx";
import { EntityForm, type FieldDef } from "./EntityForm.tsx";
import { Modal } from "./Modal.tsx";
import { useCanWriteProject } from "../access.ts";
import { SummaryLinks } from "./SummaryLinks.tsx";

const ALL = 1000; // API max page size.

export type OverlayKind = "endpoint" | "connection";

interface KindConfig {
  noun: string;
  base: string;          // /api/v1/<base>/:id/overlays
  fields: FieldDef[];    // camelCase keys; row columns are the snake_case form
}

const KINDS: Record<OverlayKind, KindConfig> = {
  endpoint: {
    noun: "endpoint",
    base: "endpoints",
    fields: [
      { key: "baseUrl", label: "Base URL", kind: "text", placeholder: "https://api.test.example.com",
        help: "Replaces the system's base URL in this environment." },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
  connection: {
    noun: "connection",
    base: "connections",
    fields: [
      { key: "sourceHost", label: "Source host", kind: "text" },
      { key: "sourceIp", label: "Source IP", kind: "text" },
      { key: "sourceCidr", label: "Source CIDR", kind: "text" },
      { key: "destHost", label: "Dest host", kind: "text" },
      { key: "destIp", label: "Dest IP", kind: "text" },
      { key: "destCidr", label: "Dest CIDR", kind: "text" },
      { key: "ports", label: "Ports", kind: "text" },
      { key: "notes", label: "Notes", kind: "textarea" },
    ],
  },
};

interface OwnerRow { id: number; stable_id?: string; stable_id_dotted?: string; name?: string }
interface EnvRow { id: number; code: string; name: string; ordinal: number; archived_at_UTC?: string | null }
interface OverlayRow { id: number; environment_id: number; archived_at_UTC?: string | null; [k: string]: unknown }

const present = (v: unknown) => v != null && String(v).trim() !== "";

/** "Base URL: https://…, Ports: 443" for the overlay's filled-in fields. */
function overrideText(cfg: KindConfig, o: OverlayRow): string {
  return cfg.fields
    .filter((f) => f.key !== "notes" && present(o[camelToSnake(f.key)]))
    .map((f) => `${f.label}: ${String(o[camelToSnake(f.key)])}`)
    .join(", ");
}

export function EnvOverlaysPanel({ kind, owner, projectId }: {
  kind: OverlayKind; owner: OwnerRow; projectId: string;
}): JSX.Element {
  const cfg = KINDS[kind];
  const [envs, setEnvs] = useState<EnvRow[] | null>(null);
  const [overlays, setOverlays] = useState<OverlayRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Viewers and locked projects can see the overrides but not change them.
  const canWrite = useCanWriteProject(projectId);
  const acRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      const [e, o] = await Promise.all([
        api.get<EnvRow[]>(withPage(`/api/v1/projects/${projectId}/environments`, ALL, 0), { signal: ac.signal }),
        api.get<OverlayRow[]>(withPage(`/api/v1/${cfg.base}/${owner.id}/overlays`, ALL, 0), { signal: ac.signal }),
      ]);
      if (ac.signal.aborted) return;
      setEnvs(e.filter((r) => r.archived_at_UTC == null)
        .sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0) || a.id - b.id));
      setOverlays(o.filter((r) => r.archived_at_UTC == null));
      setErr(null);
    } catch (e) {
      if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e));
    }
  }, [projectId, cfg.base, owner.id]);

  useEffect(() => {
    setEnvs(null); setOverlays(null);
    void load();
    return () => { acRef.current?.abort(); };
  }, [load]);

  const byEnv = useMemo(() => {
    const m = new Map<number, OverlayRow>();
    for (const o of overlays ?? []) m.set(Number(o.environment_id), o);
    return m;
  }, [overlays]);

  const loaded = envs != null && overlays != null;
  const ownerLabel = owner.stable_id_dotted ?? owner.stable_id ?? owner.name ?? `#${owner.id}`;

  const summary = (
    <SummaryLinks title="Environment overrides"
      emptyText={envs != null && envs.length === 0 ? "no environments defined" : "none, all inherit the defaults"}
      items={!loaded ? null : envs!.filter((e) => byEnv.has(e.id)).map((e) => ({ key: e.id, label: e.code }))} />
  );

  return (
    <div className="flex items-center justify-between gap-2 text-sm text-foreground">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span aria-hidden="true" className="text-foreground/80">└─</span>
        <span className="min-w-0 text-foreground">{summary}</span>
        {err && !open && <span className="text-danger">— {err}</span>}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {canWrite ? "Manage overrides" : "View overrides"}
      </Button>
      <Modal
        open={open}
        label={`Environment overrides for ${cfg.noun} ${ownerLabel}`}
        onClose={() => setOpen(false)}
        widthClass="max-w-4xl"
        title={
          <div className="flex items-center gap-2">
            <span className="font-semibold">Environment overrides —</span>
            {(owner.stable_id_dotted ?? owner.stable_id) && <Pill>{owner.stable_id_dotted ?? owner.stable_id}</Pill>}
            <span>{owner.name}</span>
          </div>
        }
      >
        <ManageBody cfg={cfg} ownerId={owner.id} projectId={projectId} envs={envs} byEnv={byEnv}
          loaded={loaded} err={err} onReload={load} canWrite={canWrite} />
      </Modal>
    </div>
  );
}

function ManageBody({ cfg, ownerId, projectId, envs, byEnv, loaded, err: loadErr, onReload, canWrite }: {
  cfg: KindConfig; ownerId: number; projectId: string; envs: EnvRow[] | null; byEnv: Map<number, OverlayRow>;
  loaded: boolean; err: string | null; onReload: () => Promise<void>; canWrite: boolean;
}): JSX.Element {
  const [editEnv, setEditEnv] = useState<EnvRow | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function clear(env: EnvRow, overlay: OverlayRow) {
    setBusy(env.id); setErr(null);
    try {
      await api.post(`/api/v1/${cfg.base}/${ownerId}/overlays/${overlay.id}/archive`);
      if (editEnv?.id === env.id) setEditEnv(null);
      await onReload();
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(null); }
  }

  const envTab = `/projects/${projectId}/environments`;
  const editing = editEnv ? byEnv.get(editEnv.id) : undefined;
  // Seed the form with the overlay's current values. The form runs in create
  // mode, so it sends every filled-in field: the upsert replaces the overlay.
  const editFields = cfg.fields.map((f) => {
    const v = editing?.[camelToSnake(f.key)];
    return present(v) ? { ...f, defaultValue: String(v) } : f;
  });

  return (
    <div className="space-y-3 text-sm text-foreground">
      {(err ?? loadErr) && <ErrorBox>{err ?? loadErr}</ErrorBox>}
      <p className="text-xs text-foreground/70">
        Fields left empty in an environment use the {cfg.noun}'s own values.
      </p>
      {!loaded ? (loadErr ? null : <Loading />) : envs!.length === 0 ? (
        <Empty>
          This project has no environments yet. Add them (e.g. DEV, TEST, PROD) on the{" "}
          <Link className="underline" to={envTab}>Environments</Link> tab.
        </Empty>
      ) : (
        <ul className="zebra space-y-1">
          {envs!.map((env) => {
            const overlay = byEnv.get(env.id);
            const text = overlay ? overrideText(cfg, overlay) : "";
            const working = busy === env.id;
            return (
              <li key={env.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1">
                <Pill tone={overlay ? "warning" : "neutral"}>{env.code}</Pill>
                <div className="min-w-0 flex-1">
                  <div className="text-foreground">{env.name}</div>
                  <div className="text-xs text-foreground/70">
                    {overlay ? (text || "Override with notes only") : "Inherits default"}
                    {overlay && present(overlay.notes) && <> · {String(overlay.notes)}</>}
                  </div>
                </div>
                {canWrite && (
                  <>
                    <Button variant="secondary" disabled={working}
                      onClick={() => { setEditEnv(env); setErr(null); }}
                      aria-label={`Edit ${env.code} override`}>Edit</Button>
                    {overlay && (
                      <Button variant="secondary" disabled={working} onClick={() => void clear(env, overlay)}
                        aria-label={`Clear ${env.code} override`}>{working ? "…" : "Clear"}</Button>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canWrite && editEnv && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span>Override for</span>
              <Pill>{editEnv.code}</Pill>
              <span>{editEnv.name}</span>
              <Button variant="primary" className="ml-auto" onClick={() => setEditEnv(null)}>Close</Button>
            </div>
          </CardHeader>
          <CardBody>
            <EntityForm
              key={`${editEnv.id}-${editing?.id ?? "new"}`}
              fields={editFields}
              submitLabel="Save override"
              onSubmit={async (vals) => {
                await api.post(`/api/v1/${cfg.base}/${ownerId}/overlays`, { ...vals, environmentId: editEnv.id } as any);
                setEditEnv(null);
                await onReload();
              }}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
