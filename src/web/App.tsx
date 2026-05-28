import React, { useEffect, useState } from "react";
import { Outlet, useNavigate } from "react-router-dom";
import { api } from "./api.ts";
import { Button } from "./components/ui.tsx";

export interface Me { kind: "user"; userId: number; email: string; role: "admin" | "editor" | "viewer" }

export const MeContext = React.createContext<Me | null>(null);

export function App(): JSX.Element {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<Me>("/api/v1/auth/me")
      .then(setMe)
      .catch(() => nav("/login", { replace: true }))
      .finally(() => setLoading(false));
  }, [nav]);

  async function logout() {
    try { await api.post("/api/v1/auth/logout"); }
    finally { nav("/login", { replace: true }); }
  }

  if (loading) return <div className="p-6 text-foreground">Loading…</div>;
  if (!me) return <></>;

  return (
    <MeContext.Provider value={me}>
      <div className="flex h-screen w-screen">
        <main className="flex flex-1 flex-col bg-background">
          <header className="flex items-center justify-between border-b border-border bg-surface px-4 py-2">
            <a href="/projects" className="text-base font-semibold text-foreground">IMP — Integration Management Platform</a>
            <div className="flex items-center gap-2 text-sm text-foreground">
              <span>{me.email} <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 text-xs text-foreground">{me.role}</span></span>
              <a className="text-foreground underline" href="/docs" target="_blank" rel="noreferrer">API docs</a>
              <Button variant="ghost" onClick={logout}>Logout</Button>
            </div>
          </header>
          <div className="flex-1 overflow-auto p-4">
            <Outlet />
          </div>
        </main>
      </div>
    </MeContext.Provider>
  );
}
