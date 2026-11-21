// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React, { useCallback, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf } from "./api.ts";
import { Button, ErrorBox } from "./components/ui.tsx";
import { ThemeToggle } from "./components/ThemeToggle.tsx";
import { Footer } from "./components/Footer.tsx";

export interface Me { kind: "user"; userId: number; email: string; role: "admin" | "editor" | "viewer" }

export const MeContext = React.createContext<Me | null>(null);

export function App(): JSX.Element {
  const nav = useNavigate();
  const loc = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true); setErr(null);
    api.get<Me>("/api/v1/auth/me", { signal: ac.signal })
      .then((m) => { setMe(m); setErr(null); setLoading(false); })
      .catch((e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        setLoading(false);
        if (statusOf(e) === 401) {
          const next = encodeURIComponent(window.location.pathname + window.location.search);
          nav(`/login?next=${next}`, { replace: true });
        } else {
          setErr(errorMessage(e));
        }
      });
    return () => ac.abort();
    // Probe once per mount / retry, not on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  async function logout() {
    try { await api.post("/api/v1/auth/logout"); }
    catch { /* already logged out or server down — go to login regardless */ }
    finally { nav("/login", { replace: true }); }
  }

  if (loading) return <div role="status" className="p-6 text-foreground">Loading…</div>;
  if (err) {
    return (
      <div className="flex min-h-screen flex-col bg-background">
        <div className="mx-auto mt-16 w-full max-w-lg flex-1 space-y-3 p-6">
          <ErrorBox>Could not reach the IMP API: {err}</ErrorBox>
          <Button onClick={retry}>Retry</Button>
        </div>
        <Footer />
      </div>
    );
  }
  if (!me) return <></>;

  return (
    <MeContext.Provider value={me}>
      <div className="flex h-screen w-screen">
        <main className="flex flex-1 flex-col bg-background">
          <header className="flex items-center justify-between border-b border-border bg-surface px-4 py-2">
            <Link to="/" className="text-base font-semibold text-foreground">IMP — Integration Management Platform</Link>
            <div className="flex items-center gap-2 text-sm text-foreground">
              <span>{me.email} <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-xs text-foreground">{me.role}</span></span>
              <Link className="text-foreground underline" to="/documents/user-guide">Documents</Link>
              <a className="text-foreground underline" href="/docs" target="_blank" rel="noreferrer">API docs</a>
              <ThemeToggle />
              <Button variant="ghost" onClick={logout}>Logout</Button>
            </div>
          </header>
          <div className="flex-1 overflow-auto p-4" key={loc.pathname.split("/").slice(0, 3).join("/")}>
            <Outlet />
          </div>
          <Footer />
        </main>
      </div>
    </MeContext.Provider>
  );
}
