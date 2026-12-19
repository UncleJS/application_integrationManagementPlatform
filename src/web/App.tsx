// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, errorMessage, isAbortError, statusOf, useApiDocsAvailable } from "./api.ts";
import { Button, ErrorBox, navItemCls } from "./components/ui.tsx";
import { ThemeToggle } from "./components/ThemeToggle.tsx";
import { Footer } from "./components/Footer.tsx";
import { MeContext, ReloadMeContext, isAdmin, type Me } from "./access.ts";

// Re-exported for older imports; the definitions live in access.ts.
export { MeContext, type Me };

const PASSWORD_PATH = "/account/password";

const navCls = (state: { isActive: boolean }) => navItemCls(state, "underline");

export function App(): JSX.Element {
  const nav = useNavigate();
  const loc = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const meRef = useRef<Me | null>(null);
  meRef.current = me;
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  // A failed quiet refresh while a session is loaded: keep the app, show a notice.
  const [refreshErr, setRefreshErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const docsAvailable = useApiDocsAvailable();
  const retry = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    // A reload with a session already loaded refreshes quietly (no loading screen).
    const ac = new AbortController();
    if (!meRef.current) setLoading(true);
    setErr(null);
    api.get<Me>("/api/v1/auth/me", { signal: ac.signal })
      .then((m) => { setMe(m); setErr(null); setRefreshErr(null); setLoading(false); })
      .catch((e) => {
        if (ac.signal.aborted || isAbortError(e)) return;
        setLoading(false);
        if (statusOf(e) === 401) {
          const next = encodeURIComponent(window.location.pathname + window.location.search);
          nav(`/login?next=${next}`, { replace: true });
        } else if (meRef.current) {
          setRefreshErr(errorMessage(e));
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

  // A temporary password must be replaced before anything else works.
  if (me.mustChangePassword && loc.pathname !== PASSWORD_PATH) {
    return <Navigate to={PASSWORD_PATH} replace />;
  }

  return (
    <ReloadMeContext.Provider value={retry}>
    <MeContext.Provider value={me}>
      <div className="flex h-screen w-screen">
        <main className="flex flex-1 flex-col bg-background">
          <header className="flex items-center justify-between border-b border-border bg-surface px-4 py-2">
            <Link to="/" className="text-base font-semibold text-foreground">IMP — Integration Management Platform</Link>
            <div className="flex items-center gap-2 text-sm text-foreground">
              {!me.mustChangePassword && (
                <nav aria-label="Main" className="flex items-center gap-1">
                  <NavLink className={navCls} to="/projects">Projects</NavLink>
                  <NavLink className={navCls} to="/clients">Clients</NavLink>
                  {isAdmin(me) && <NavLink className={navCls} to="/admin">Admin</NavLink>}
                  <NavLink className={navCls} to="/documents/user-guide">Documents</NavLink>
                </nav>
              )}
              {docsAvailable && <a className="text-foreground underline" href="/docs" target="_blank" rel="noreferrer">API docs</a>}
              <Link to={PASSWORD_PATH} className="text-foreground" title="Change password">
                {me.displayName || me.email} <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-xs text-foreground">{me.role}</span>
              </Link>
              <ThemeToggle />
              <Button variant="ghost" onClick={logout}>Logout</Button>
            </div>
          </header>
          {refreshErr && (
            <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-warning/60 bg-warning/25 px-4 py-2 text-sm text-foreground">
              <span className="flex-1">Could not refresh your session ({refreshErr}). The page keeps working with the last known state.</span>
              <Button variant="ghost" onClick={retry}>Retry</Button>
              <Button variant="ghost" aria-label="Dismiss" onClick={() => setRefreshErr(null)}>Dismiss</Button>
            </div>
          )}
          <div className="flex-1 overflow-auto p-4" key={loc.pathname.split("/").slice(0, 3).join("/")}>
            <Outlet />
          </div>
          <Footer />
        </main>
      </div>
    </MeContext.Provider>
    </ReloadMeContext.Provider>
  );
}
