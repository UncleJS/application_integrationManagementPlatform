// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform admin: API tokens for CI (Phase 3). A token reaches only the
// /api/v1/ci/... routes (drift report and check). IMP stores only a hash of the
// token, so it is shown once, right after it is created.
import React, { useEffect, useState } from "react";
import { api, errorMessage, isAbortError } from "../../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Input, Loading, Notice, Pill, ScreenHeader, Select, Textarea } from "../../components/ui.tsx";
import { DateTimeInput, formatUTCToLocal, localDateTimeError, localToUTCISO, type DateTimeValue } from "../../components/DateTimeInput.tsx";

const SCOPES = [
  { key: "drift:read", label: "drift:read: read the stored drift report" },
  { key: "drift:check", label: "drift:check: run a fresh drift check" },
  { key: "deploy:write", label: "deploy:write: deploy merged workflows to n8n (CI)" },
] as const;

interface TokenRow {
  id: number; name: string; token_prefix: string; scopes: string[]; client_id: number | null; client_name: string | null;
  notes: string | null; created_by_name: string | null; created_at_UTC: string; expires_at_UTC: string | null;
  last_used_at_UTC: string | null; revoked_at_UTC: string | null;
}
interface ClientOpt { id: number; name: string }

export function ApiTokens(): JSX.Element {
  const [rows, setRows] = useState<TokenRow[] | null>(null);
  const [clients, setClients] = useState<ClientOpt[]>([]);
  const [showRevoked, setShowRevoked] = useState(false);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["drift:read", "drift:check"]);
  const [clientId, setClientId] = useState("");
  const [expires, setExpires] = useState<DateTimeValue>({ date: "", time: "" });
  const [notes, setNotes] = useState("");
  const [shown, setShown] = useState<{ name: string; token: string } | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.get<TokenRow[]>(`/api/v1/admin/api-tokens${showRevoked ? "?includeRevoked=true" : ""}`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setRows(r); })
      .catch((e) => { if (!isAbortError(e)) setErr(errorMessage(e)); });
    api.get<ClientOpt[]>("/api/v1/clients?limit=1000&offset=0", { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setClients(r); })
      .catch(() => {});
    return () => ac.abort();
  }, [tick, showRevoked]);

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true); setErr(null); setNotice(null);
    try { setNotice(await fn()); setTick((t) => t + 1); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };

  const create = () => run(async () => {
    let expiresAtUTC: string | null = null;
    if (expires.date) {
      expiresAtUTC = localToUTCISO(expires.date, expires.time || "00:00:00");
      if (!expiresAtUTC) {
        const why = localDateTimeError(expires.date, expires.time || "00:00:00");
        throw new Error(why && !why.startsWith("must ") ? `Expiry: ${why}` : "Expiry must be a valid date (yyyy-MM-dd) and time.");
      }
    }
    const r = await api.post<TokenRow & { token: string }>("/api/v1/admin/api-tokens", {
      name: name.trim(), scopes, clientId: clientId ? Number(clientId) : null, expiresAtUTC, notes: notes.trim() || null,
    });
    setShown({ name: r.name, token: r.token });
    setCreating(false); setName(""); setNotes(""); setExpires({ date: "", time: "" }); setClientId("");
    return null;
  });

  const revoke = (t: TokenRow) => run(async () => {
    await api.post(`/api/v1/admin/api-tokens/${t.id}/revoke`, {});
    return `${t.name} revoked; it stops working at once.`;
  });

  const copy = async () => {
    if (!shown) return;
    try { await navigator.clipboard.writeText(shown.token); setNotice("Token copied to the clipboard."); }
    catch { setErr("Could not copy; select the token and copy it by hand."); }
  };

  return (
    <div className="space-y-3">
      <ScreenHeader title="API tokens"
        description="Tokens for CI pipelines: read a project's drift report or run a drift check over /api/v1/ci/…."
        actions={<Button disabled={busy} onClick={() => { setCreating(true); setShown(null); }}>New token</Button>} />
      <Notice>
        Use a token as <code>Authorization: Bearer imp_…</code>. It only works on the CI routes, never for signing in.
        Restrict it to one client where you can, and revoke it when the pipeline no longer needs it.
      </Notice>
      {shown && (
        <Card>
          <CardHeader>Token for {shown.name}</CardHeader>
          <CardBody className="space-y-2">
            <div className="text-sm text-foreground">Copy it now and store it as a secret in your CI. It is not shown again.</div>
            <code className="block break-all rounded border border-border p-2 text-sm text-foreground">{shown.token}</code>
            <div className="flex gap-2">
              <Button onClick={copy}>Copy</Button>
              <Button variant="secondary" onClick={() => setShown(null)}>Done</Button>
            </div>
          </CardBody>
        </Card>
      )}
      {notice && <Notice>{notice}</Notice>}
      {err && <ErrorBox>{err}</ErrorBox>}

      {creating && (
        <Card>
          <CardHeader>New API token</CardHeader>
          <CardBody className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs text-foreground">Name</span>
              <Input value={name} maxLength={255} placeholder="e.g. Acme designs CI" onChange={(e) => setName(e.target.value)} />
            </label>
            <fieldset className="space-y-1">
              <legend className="text-xs text-foreground">Scopes</legend>
              {SCOPES.map((s) => (
                <label key={s.key} className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={scopes.includes(s.key)}
                    onChange={(e) => setScopes((cur) => e.target.checked ? [...cur, s.key] : cur.filter((x) => x !== s.key))} />
                  {s.label}
                </label>
              ))}
            </fieldset>
            <label className="block space-y-1">
              <span className="text-xs text-foreground">Client</span>
              <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">All clients</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <span className="block text-xs text-foreground">Projects of other clients answer 404 to this token.</span>
            </label>
            <div className="space-y-1">
              <DateTimeInput label="Expires (your local time; empty = never)" value={expires} onChange={setExpires} />
            </div>
            <label className="block space-y-1">
              <span className="text-xs text-foreground">Notes</span>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <Button disabled={busy || !name.trim() || scopes.length === 0} onClick={create}>Create token</Button>
              <Button variant="secondary" disabled={busy} onClick={() => setCreating(false)}>Cancel</Button>
            </div>
          </CardBody>
        </Card>
      )}

      <label className="flex items-center gap-2 text-sm text-foreground">
        <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} /> Show revoked
      </label>

      {!rows ? <Loading /> : rows.length === 0 ? <Empty>No API tokens yet.</Empty> : (
        <div className="space-y-2">
          {rows.map((t) => {
            const expired = t.expires_at_UTC != null && new Date(t.expires_at_UTC).getTime() <= Date.now();
            return (
              <Card key={t.id}>
                <CardBody className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{t.name}</span>
                    <code className="text-xs text-foreground">{t.token_prefix}…</code>
                    {t.scopes.map((s) => <Pill key={s}>{s}</Pill>)}
                    <Pill tone="neutral">{t.client_name ?? "all clients"}</Pill>
                    {t.revoked_at_UTC && <Pill tone="archived">revoked</Pill>}
                    {!t.revoked_at_UTC && expired && <Pill tone="warning">expired</Pill>}
                  </div>
                  <div className="text-sm text-foreground">
                    Created {formatUTCToLocal(t.created_at_UTC)}{t.created_by_name ? ` by ${t.created_by_name}` : ""}
                    {" · "}{t.expires_at_UTC ? `expires ${formatUTCToLocal(t.expires_at_UTC)}` : "never expires"}
                    {" · "}{t.last_used_at_UTC ? `last used ${formatUTCToLocal(t.last_used_at_UTC)}` : "never used"}
                    {t.revoked_at_UTC && <> · revoked {formatUTCToLocal(t.revoked_at_UTC)}</>}
                  </div>
                  {t.notes && <div className="text-sm text-foreground whitespace-pre-wrap">{t.notes}</div>}
                  {!t.revoked_at_UTC && <Button variant="danger" disabled={busy} onClick={() => revoke(t)}>Revoke</Button>}
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
