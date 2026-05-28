import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import { Button, Card, CardBody, ErrorBox, Input } from "../components/ui.tsx";

export function Login(): JSX.Element {
  const nav = useNavigate();
  const [email, setEmail] = useState("admin@example.com");
  const [password, setPassword] = useState("admin");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api.post("/api/v1/auth/login", { email, password });
      nav("/projects", { replace: true });
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardBody className="space-y-4">
          <h1 className="text-lg font-semibold text-foreground">Sign in to IMP</h1>
          <form onSubmit={submit} className="space-y-3">
            <Input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required placeholder="email" />
            <Input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required placeholder="password" />
            {err && <ErrorBox>{err}</ErrorBox>}
            <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
          </form>
          <p className="text-xs text-foreground">First admin is bootstrapped from <code>IMP_BOOTSTRAP_ADMIN_EMAIL</code> / <code>_PASSWORD</code>.</p>
        </CardBody>
      </Card>
    </div>
  );
}
