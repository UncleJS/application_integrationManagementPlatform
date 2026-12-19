#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Helper of scripts/n8n-admin.sh; runs INSIDE imp-dev (same pod as imp-n8n),
// never on the host. Uses fetch only, no imports, so n8n-admin.sh can pipe it
// into the container without rebuilding the image.
//
//   bun n8n-wire.ts n8n [--rotate-key]
//     Sets up the n8n owner (first run) or signs in as the owner, then makes
//     sure IMP has a working n8n API key. Prints exactly one line on stdout:
//       KEY=<new raw API key>   a new key was created (the old "IMP" key is deleted)
//       KEY=                    the current key (IMP_SECRET_N8N_DEV) still works
//     Env: IMP_N8N_OWNER_EMAIL, IMP_N8N_OWNER_PASSWORD, IMP_N8N_OWNER_FIRST_NAME,
//          IMP_N8N_OWNER_LAST_NAME, optional IMP_SECRET_N8N_DEV (current key).
//
//   bun n8n-wire.ts imp [--no-enable]
//     Signs in to IMP as the bootstrap admin and creates, restores or updates
//     the execution target "Bundled n8n", tests it and (unless --no-enable)
//     switches the execution adapter on. Every change goes through IMP's API,
//     so it is validated and audited like a change made in the UI.
//     Env (from imp-dev's .env): IMP_BOOTSTRAP_ADMIN_EMAIL/_PASSWORD, IMP_API_PORT.
//
// Secrets come from the environment only and are never printed, except the
// new API key on the single KEY= line, which n8n-admin.sh writes to .env.

export {};  // a module, for top-level await

const N8N = `http://127.0.0.1:${process.env.IMP_N8N_PORT || "28604"}`;
const SECRET_NAME = "IMP_SECRET_N8N_DEV";
const KEY_LABEL = "IMP";
const TARGET_NAME = "Bundled n8n";
// Read-only: IMP lists and reads workflows and executions, nothing else.
const KEY_SCOPES = ["workflow:read", "workflow:list", "execution:read", "execution:list"];
// Phase 4 deploys; left out (with a note) when the n8n version does not offer them.
const DEPLOY_SCOPES = ["workflow:create", "workflow:update", "workflow:activate", "workflow:deactivate"];
// n8n binds its session cookie to this header.
const BROWSER_ID = "imp-n8n-admin";

const say = (m: string) => console.error(`[n8n-wire] ${m}`);
function fail(m: string): never { say(`ERROR: ${m}`); process.exit(1); }
const need = (k: string): string => process.env[k]?.trim() || fail(`${k} is not set`);

async function body(r: Response): Promise<any> {
  const text = await r.text();
  try { return text ? JSON.parse(text) : null; } catch { return text; }
}
const errText = (b: any): string => String(b?.message ?? b?.error ?? (typeof b === "string" ? b : "")).slice(0, 300);

// ── n8n ─────────────────────────────────────────────────────────────────────

class N8nSession {
  private cookie = "";
  async call(method: string, path: string, json?: unknown): Promise<{ status: number; data: any }> {
    const r = await fetch(`${N8N}${path}`, {
      method,
      headers: {
        accept: "application/json", "browser-id": BROWSER_ID,
        ...(json !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
      redirect: "manual",
    });
    const set = r.headers.getSetCookie?.() ?? [];
    for (const c of set) if (c.startsWith("n8n-auth=")) this.cookie = c.split(";")[0]!;
    const b = await body(r);
    return { status: r.status, data: b && typeof b === "object" && "data" in b ? b.data : b };
  }
}

async function keyWorks(key: string): Promise<boolean> {
  const r = await fetch(`${N8N}/api/v1/workflows?limit=1`, { headers: { "X-N8N-API-KEY": key, accept: "application/json" } });
  await r.body?.cancel();
  return r.ok;
}

async function wireN8n(rotate: boolean): Promise<void> {
  const email = need("IMP_N8N_OWNER_EMAIL");
  const password = need("IMP_N8N_OWNER_PASSWORD");
  const firstName = process.env.IMP_N8N_OWNER_FIRST_NAME?.trim() || "IMP";
  const lastName = process.env.IMP_N8N_OWNER_LAST_NAME?.trim() || "Owner";
  const s = new N8nSession();

  const settings = await s.call("GET", "/rest/settings");
  if (settings.status !== 200) fail(`n8n /rest/settings answered ${settings.status}; is imp-n8n up?`);
  if (settings.data?.userManagement?.showSetupOnFirstLoad === true) {
    const r = await s.call("POST", "/rest/owner/setup", { email, firstName, lastName, password });
    if (r.status !== 200) fail(`n8n owner setup failed (${r.status}): ${errText(r.data)}`);
    say(`created the n8n owner ${email}`);
  } else {
    const r = await s.call("POST", "/rest/login", { emailOrLdapLoginId: email, password });
    if (r.status !== 200) {
      fail(`cannot sign in to n8n as ${email} (${r.status}): the owner exists but IMP_N8N_OWNER_EMAIL/PASSWORD in .env.n8n do not match it`);
    }
    say(`signed in to n8n as ${email}`);
  }

  const current = process.env[SECRET_NAME]?.trim();
  if (!rotate && current && (await keyWorks(current))) {
    say(`the current ${SECRET_NAME} still works; kept`);
    console.log("KEY=");
    return;
  }

  // Replace IMP's previous key, so old copies stop working.
  // n8n 2.x answers { items: [...] }; older releases a plain array.
  const list = await s.call("GET", "/rest/api-keys");
  const keys: any[] = Array.isArray(list.data) ? list.data : Array.isArray(list.data?.items) ? list.data.items : [];
  if (list.status !== 200) fail(`listing n8n API keys failed (${list.status}): ${errText(list.data)}`);
  for (const k of keys) {
    if (k?.label === KEY_LABEL && k.id != null) {
      const d = await s.call("DELETE", `/rest/api-keys/${encodeURIComponent(String(k.id))}`);
      if (d.status !== 200) fail(`deleting the previous n8n API key "${KEY_LABEL}" failed (${d.status}): ${errText(d.data)}`);
      say(`deleted the previous n8n API key "${KEY_LABEL}"`);
    }
  }

  let scopes = KEY_SCOPES;
  const avail = await s.call("GET", "/rest/api-keys/scopes");
  if (avail.status === 200 && Array.isArray(avail.data)) {
    const have = new Set(avail.data.map(String));
    const missing = KEY_SCOPES.filter((x) => !have.has(x));
    if (missing.length) fail(`n8n offers no API key scope(s) ${missing.join(", ")}`);
    const deploy = DEPLOY_SCOPES.filter((x) => have.has(x));
    if (deploy.length < DEPLOY_SCOPES.length) say(`note: n8n offers no scope(s) ${DEPLOY_SCOPES.filter((x) => !have.has(x)).join(", ")}; deploys from IMP may be refused`);
    scopes = [...KEY_SCOPES, ...deploy];
  } else {
    scopes = [];  // older n8n without scoped keys
  }
  const created = await s.call("POST", "/rest/api-keys", { label: KEY_LABEL, expiresAt: null, ...(scopes.length ? { scopes } : {}) });
  const raw = created.data?.rawApiKey ?? created.data?.apiKey;
  if (created.status !== 200 || typeof raw !== "string" || raw.length < 20) {
    fail(`creating the n8n API key failed (${created.status}): ${errText(created.data)}`);
  }
  if (!(await keyWorks(raw))) fail("n8n created an API key, but it does not work on /api/v1/workflows");
  say(`created n8n API key "${KEY_LABEL}" (scopes: ${scopes.join(", ") || "all"})`);
  console.log(`KEY=${raw}`);
}

// ── IMP ─────────────────────────────────────────────────────────────────────

async function wireImp(enable: boolean): Promise<void> {
  const email = process.env.IMP_BOOTSTRAP_ADMIN_EMAIL?.trim();
  const password = process.env.IMP_BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) fail("IMP_BOOTSTRAP_ADMIN_EMAIL/_PASSWORD are not set in .env; add the execution target under Admin › Execution targets instead");
  if (!process.env[SECRET_NAME]) fail(`${SECRET_NAME} is not in imp-dev's environment; restart imp-dev after writing .env`);
  const api = `http://127.0.0.1:${process.env.IMP_API_PORT || "28601"}/api/v1`;
  let cookie = "";
  const call = async (method: string, path: string, json?: unknown) => {
    const r = await fetch(`${api}${path}`, {
      method,
      headers: { accept: "application/json", origin: new URL(api).origin, ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    for (const c of r.headers.getSetCookie?.() ?? []) if (c.startsWith("imp_session=")) cookie = c.split(";")[0]!;
    return { status: r.status, data: await body(r) };
  };
  const ok = (r: { status: number; data: any }, what: string) => {
    if (r.status < 200 || r.status >= 300) fail(`${what} failed (${r.status}): ${errText(r.data)}`);
    return r.data;
  };

  ok(await call("POST", "/auth/login", { email, password }), `IMP sign-in as ${email}`);
  try {
    const want = { name: TARGET_NAME, engineKind: "n8n", baseUrl: N8N, apiKeySecretName: SECRET_NAME };
    const all = ok(await call("GET", "/admin/execution-targets?includeArchived=true"), "listing execution targets") as any[];
    let target = all.find((t) => String(t.name).toLowerCase() === TARGET_NAME.toLowerCase() && t.archived_at_UTC == null)
      ?? all.find((t) => String(t.name).toLowerCase() === TARGET_NAME.toLowerCase());
    if (!target) {
      target = ok(await call("POST", "/admin/execution-targets", { ...want, notes: "The n8n bundled in imp-pod; created by scripts/n8n-admin.sh." }), "creating the execution target");
      say(`created execution target "${TARGET_NAME}" (#${target.id})`);
    } else {
      if (target.archived_at_UTC != null) {
        target = ok(await call("POST", `/admin/execution-targets/${target.id}/restore`, {}), "restoring the execution target");
        say(`restored execution target "${TARGET_NAME}" (#${target.id})`);
      }
      const diff = target.engine_kind !== want.engineKind || String(target.base_url).replace(/\/+$/, "") !== want.baseUrl
        || target.api_key_secret_name !== want.apiKeySecretName;
      if (diff) {
        target = ok(await call("PATCH", `/admin/execution-targets/${target.id}`,
          { engineKind: want.engineKind, baseUrl: want.baseUrl, apiKeySecretName: want.apiKeySecretName }), "updating the execution target");
        say(`updated execution target "${TARGET_NAME}" (#${target.id})`);
      } else {
        say(`execution target "${TARGET_NAME}" (#${target.id}) is already set up`);
      }
    }
    const test = ok(await call("POST", `/admin/execution-targets/${target.id}/test`, {}), "testing the execution target");
    if (test.ok !== true) fail(`connection test of "${TARGET_NAME}" failed: ${test.message}`);
    say(`connection test ok: ${test.message}`);

    const settings = ok(await call("GET", "/settings"), "reading settings");
    if (!enable) {
      say(`--no-enable: execution adapter left ${settings.executionAdapterEnabled ? "on" : "off"}`);
    } else if (settings.executionAdapterEnabled === true) {
      say("execution adapter is already on");
    } else {
      ok(await call("PATCH", "/settings", { executionAdapterEnabled: true }), "switching the execution adapter on");
      say("switched the execution adapter on");
    }
  } finally {
    await call("POST", "/auth/logout", {}).catch(() => {});
  }
}

const [mode, ...flags] = process.argv.slice(2);
for (const f of flags) if (!["--rotate-key", "--no-enable"].includes(f)) fail(`unknown option ${f}`);
if (mode === "n8n") await wireN8n(flags.includes("--rotate-key"));
else if (mode === "imp") await wireImp(!flags.includes("--no-enable"));
else fail("usage: n8n-wire.ts n8n [--rotate-key] | imp [--no-enable]");
