// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useEffect, useId, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, errorMessage, safeNext } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Input, PageDescription } from "../components/ui.tsx";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { Footer } from "../components/Footer.tsx";

export function Login(): JSX.Element {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailId = useId();
  const passwordId = useId();

  // Already signed in → skip the form.
  useEffect(() => {
    const ac = new AbortController();
    api.get("/api/v1/auth/me", { signal: ac.signal })
      .then(() => { if (!ac.signal.aborted) nav(next, { replace: true }); })
      .catch(() => { /* not signed in (or API down): show the form */ });
    return () => ac.abort();
  }, [nav, next]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api.post("/api/v1/auth/login", { email, password });
      nav(next, { replace: true });
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="flex justify-end p-3"><ThemeToggle /></div>
      <div className="flex flex-1 items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardBody className="space-y-4">
            <div>
              <h1 className="text-lg font-semibold text-foreground">Sign in to IMP</h1>
              <PageDescription>Sign in to the Integration Management Platform.</PageDescription>
            </div>
            <form onSubmit={submit} className="space-y-3">
              <div className="flex flex-col gap-1">
                <label htmlFor={emailId} className="text-sm text-foreground">Email</label>
                <Input id={emailId} value={email} onChange={(e) => setEmail(e.target.value)} type="email"
                  autoComplete="username" required autoFocus />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={passwordId} className="text-sm text-foreground">Password</label>
                <Input id={passwordId} value={password} onChange={(e) => setPassword(e.target.value)} type="password"
                  autoComplete="current-password" required />
              </div>
              {err && <ErrorBox>{err}</ErrorBox>}
              <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
            </form>
            <p className="text-xs text-foreground">First admin is bootstrapped from <code>IMP_BOOTSTRAP_ADMIN_EMAIL</code> / <code>_PASSWORD</code>.</p>
          </CardBody>
        </Card>
      </div>
      <Footer />
    </div>
  );
}
