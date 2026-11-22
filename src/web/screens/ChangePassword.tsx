// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Change your own password. Also the forced step after logging in with a
// temporary password: until it is done the API refuses everything else.
import React, { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorMessage } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Input, Notice, PageDescription } from "../components/ui.tsx";
import { useMe, useReloadMe } from "../access.ts";

const MIN_LENGTH = 12;

export function ChangePassword(): JSX.Element {
  const me = useMe();
  const reloadMe = useReloadMe();
  const nav = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [leaveWhenCleared, setLeaveWhenCleared] = useState(false);
  const curId = useId(); const newId = useId(); const confId = useId();

  // After a forced change, go home once /auth/me reports the flag cleared
  // (navigating earlier would bounce straight back here).
  useEffect(() => {
    if (leaveWhenCleared && !me.mustChangePassword) nav("/", { replace: true });
  }, [leaveWhenCleared, me.mustChangePassword, nav]);

  const tooShort = next.length > 0 && next.length < MIN_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== next;
  const sameAsOld = next.length > 0 && next === current;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (tooShort || mismatch || sameAsOld) return;
    setBusy(true); setErr(null);
    try {
      await api.post("/api/v1/auth/password", { currentPassword: current, newPassword: next });
      setDone(true);
      setCurrent(""); setNext(""); setConfirm("");
      if (me.mustChangePassword) setLeaveWhenCleared(true);
      reloadMe();
    } catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  }

  return (
    <div className="mx-auto mt-8 w-full max-w-md">
      <Card>
        <CardBody className="space-y-4">
          <div>
            <h1 className="text-lg font-semibold text-foreground">Change password</h1>
            <PageDescription>Set a new password for your account.</PageDescription>
          </div>
          {me.mustChangePassword && (
            <Notice>You signed in with a temporary password. Choose a new one to continue.</Notice>
          )}
          {done && <Notice>Password changed. Your other sessions have been signed out.</Notice>}
          <form onSubmit={submit} className="space-y-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={curId} className="text-sm text-foreground">
                {me.mustChangePassword ? "Temporary password" : "Current password"}
              </label>
              <Input id={curId} type="password" autoComplete="current-password" required value={current}
                onChange={(e) => setCurrent(e.target.value)} autoFocus />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={newId} className="text-sm text-foreground">New password (at least {MIN_LENGTH} characters)</label>
              <Input id={newId} type="password" autoComplete="new-password" required minLength={MIN_LENGTH} value={next}
                onChange={(e) => setNext(e.target.value)} aria-invalid={tooShort || sameAsOld} />
              {tooShort && <span className="text-xs text-danger">Too short.</span>}
              {sameAsOld && <span className="text-xs text-danger">Must differ from the current password.</span>}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={confId} className="text-sm text-foreground">Repeat new password</label>
              <Input id={confId} type="password" autoComplete="new-password" required value={confirm}
                onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
              {mismatch && <span className="text-xs text-danger">Does not match.</span>}
            </div>
            {err && <ErrorBox>{err}</ErrorBox>}
            <Button type="submit" className="w-full"
              disabled={busy || !current || next.length < MIN_LENGTH || next !== confirm || sameAsOld}>
              {busy ? "Saving…" : "Change password"}
            </Button>
          </form>
        </CardBody>
      </Card>
    </div>
  );
}
