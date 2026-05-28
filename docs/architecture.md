# Architecture

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

This document is the technical map of IMP — what's running where, how the pieces fit together, and why the structural decisions were made. If you're trying to understand "what is actually executing when I click Run now", or "how do I split this into separate API / worker containers for production", start here.

## Table of Contents

- [Two layers: CONFIG and ENGINE](#two-layers-config-and-engine)
- [Container topology](#container-topology)
- [The application container (`imp-dev`)](#the-application-container-imp-dev)
- [Logical layers](#logical-layers)
- [Cross-cutting non-functional decisions](#cross-cutting-non-functional-decisions)
- [Where things live (file map)](#where-things-live-file-map)
- [License](#license)

## Two layers: CONFIG and ENGINE

IMP is split into two layers that should be kept clean of each other:

- **CONFIG** is the data layer. Every entity in the data model (project, environment, person, system, endpoint, connection, mapping, field rule, flow, RACI, firewall rule, credential location, requirements, etc.) lives in MariaDB. The Web UI is a CRUD over this layer; the public REST API is a programmatic interface to it.
- **ENGINE** is one generic pipeline that reads CONFIG and runs whatever it finds: dequeue → preflight → for each mapping (extract → transform → match → load) → reconcile → outbox. There is no per-project code path.

A new integration is a CONFIG change, not an ENGINE change. The test suite ends with a "genericness" test that defines a brand-new project end-to-end through the REST API and runs it without touching any code; if that test passes, the platform is generic.

[↑ Back to top](#table-of-contents)

## Container topology

In dev (and in this scope, in prod-like deployments too) every container runs inside one rootless **Podman pod**, managed by systemd user services via Quadlet. The pod is the unit of network namespace and lifecycle.

```mermaid
graph TB
  subgraph host["RHEL 10 host (user session)"]
    subgraph pod["imp-pod (Podman pod)"]
      mariadb["imp-mariadb<br/>docker.io/library/mariadb:11.4<br/>pod-internal :3306"]
      dev["imp-dev<br/>localhost/imp-dev:latest<br/>API :28601 + Worker + Vite :28600"]
      stubCrm["imp-stub-crm<br/>localhost/imp-dev:latest<br/>:28602 (different Exec=)"]
      stubBilling["imp-stub-billing<br/>localhost/imp-dev:latest<br/>:28603 (different Exec=)"]
    end
    workspaceVol["imp-workspace<br/>named volume"]
    mariadbVol["imp-mariadb-data<br/>named volume"]
    envFile[".env (repo-local)"]
  end
  browser["Browser at 127.0.0.1:28600"] --> dev
  apiClient["API client at 127.0.0.1:28601"] --> dev
  dev --> mariadb
  dev --> stubCrm
  dev --> stubBilling
  dev --- workspaceVol
  mariadb --- mariadbVol
  dev -. EnvironmentFile .-> envFile
  mariadb -. EnvironmentFile .-> envFile
  stubCrm -. EnvironmentFile .-> envFile
  stubBilling -. EnvironmentFile .-> envFile
```

Two ports are published from the pod to the loopback address only:

- `127.0.0.1:28601` — the API and the webhook receiver
- `127.0.0.1:28600` — the Vite dev server (web UI)

Everything else — MariaDB on 3306, the CRM stub on 28602, the Billing stub on 28603 — is **pod-internal**. The host firewall never sees it.

### Quadlet units

The unit files live in `.quadlet/`. `./dev.sh up` renders them into `${HOME}/.config/containers/systemd/` with `@REPO_DIR@` replaced by the absolute path of the working copy, then `systemctl --user daemon-reload` picks them up:

| File | Type | What it defines |
|---|---|---|
| `imp-pod.pod` | Pod | The pod itself; publishes 28601 and 28600 on `127.0.0.1` |
| `imp-mariadb.container` | Container | MariaDB 11.4, mounts the `imp-mariadb-data` named volume at `/var/lib/mysql`, health-checks with `mariadb-admin ping` |
| `imp-dev.container` | Container | The application container: API + worker + Vite, sourced from `localhost/imp-dev:latest` |
| `imp-stub-crm.container` | Container | Same image, different `Exec=`: `bun run src/stubs/crm/index.ts` on port 28602 |
| `imp-stub-billing.container` | Container | Same image, different `Exec=`: `bun run src/stubs/billing/index.ts` on port 28603 |
| `imp-workspace.volume` | Volume | Named volume mounted at `/workspace-state` in `imp-dev` for any state the container wants to keep |
| `imp-mariadb-data.volume` | Volume | Named volume for `/var/lib/mysql`; the only thing that needs surviving restarts |

The `EnvironmentFile=@REPO_DIR@/.env` directive points every container at the **repo-local** `.env`. There is no host-level env file anywhere; `./dev.sh up` actively rejects a stale `~/.config/containers/systemd/imp.env` if you happen to have one from a prior project.

### Why rootless Podman + Quadlet

- No daemon: no separate `docker` daemon process to babysit. Podman runs the container under the invoking user's UID/GID, isolated by user namespaces.
- systemd user services: standard observability (`journalctl --user -u imp-dev.service`), restart policies (`Restart=on-failure`), dependency wiring (`After=`, `Requires=`).
- No bind mounts. The Containerfile.dev `COPY`s the source into the image at build time, so the container has exactly the code its image was built with. To pick up local changes you rebuild the image and restart the dev container — see [`operations.md`](./operations.md#dev-loop). Named volumes (`imp-workspace`, `imp-mariadb-data`) are used for state that needs to survive container restarts.

[↑ Back to top](#table-of-contents)

## The application container (`imp-dev`)

The dev container is the heart of the running system. In dev it hosts three long-running services in one process tree, started by `scripts/dev-entrypoint.sh`:

1. The **API server** (`bun run src/api/server.ts`) on port 28601.
2. The **worker** (`bun run src/worker/index.ts`) — runs three concurrent loops (job loop, scheduler, outbox). See [`engine.md`](./engine.md#worker-loops).
3. The **Vite dev server** (`bun x vite ... --host 0.0.0.0 --port 28600`) for the web UI.

Before any of those start, the entrypoint:

1. Polls TCP `${IMP_DB_HOST}:${IMP_DB_PORT}` for up to 120 s waiting for MariaDB.
2. Runs `scripts/migrate.ts` to apply the schema (single SQL migration at `src/db/migrations/0001_initial.sql`).
3. Runs `scripts/bootstrap-admin.ts` — idempotent; only creates the admin user if no row exists with that email.

All three services then run concurrently. A trap ensures any one of them exiting takes the others down (so systemd restarts the whole container as a unit).

### Production split

For a real deployment you don't want all three services in one process. The split is straightforward: duplicate the `imp-dev.container` Quadlet unit three times with different `Exec=` lines:

- `imp-api.container` with `Exec=bun run src/api/server.ts`
- `imp-worker.container` with `Exec=bun run src/worker/index.ts`
- `imp-web.container` with `Exec=bun run build:web` and a static-file server, **or** swap to an `nginx` container serving the `build:web` output

They share the same image (`localhost/imp:latest`), the same pod, the same `.env`, the same DB. The migration / bootstrap steps move to a one-shot Quadlet unit (`imp-migrate.container`) that the API + worker units depend on.

See [`operations.md`](./operations.md#production-split) for the concrete unit-file changes.

[↑ Back to top](#table-of-contents)

## Logical layers

Inside the application container, the code is organised in clean layers:

```mermaid
graph LR
  subgraph web["Web (Vite + React + Tailwind)"]
    pages["Screens<br/>ProjectList, ProjectShell, EntityScreen,<br/>Flows, FlowDetail, Validate, DeadLetter,<br/>Audit, Login"]
    comps["Components<br/>EntityTable, EntityForm, DateTimeInput,<br/>Modal, ui primitives"]
  end
  subgraph api["API (Elysia + Swagger)"]
    routes["Routes /api/v1/*<br/>17 modules under src/api/routes/"]
    authplugin["authPlugin<br/>HttpOnly cookie -> Actor"]
  end
  subgraph repo["Repo (mutation chokepoint)"]
    withAudit["withAudit.ts<br/>tx + audit_entry + outbox_event"]
    ids["ids.ts<br/>stable ID issuer"]
  end
  subgraph engine["Engine"]
    lifecycle["lifecycle.ts<br/>dequeue, run, fail, reprocess"]
    preflight["preflight.ts"]
    resolve["resolve.ts<br/>env overlays"]
    transform["transform.ts<br/>field-rule DSL"]
    idem["idempotency.ts"]
    connectors["connectors/<br/>REST, Webhook, NotImplemented stubs"]
  end
  subgraph worker["Worker"]
    jobloop["jobLoop"]
    scheduler["schedulerLoop"]
    outbox["outboxLoop"]
  end
  db[("MariaDB<br/>50+ tables<br/>archive-only, generated cols,<br/>UNIQUE on idempotency_key")]
  external["External systems<br/>CRM stub :28602, Billing stub :28603,<br/>real systems via REST"]

  pages --> api
  comps --> pages
  api --> repo
  api --> engine
  repo --> db
  engine --> resolve
  engine --> connectors
  connectors --> external
  worker --> engine
  worker --> db
  engine --> db
```

### Web

`src/web/` is a Vite + React + TypeScript + Tailwind app. The dark theme is enforced by a small token set in `src/web/components/ui.tsx`: `bg-surface`, `bg-elevated`, `text-foreground`, `border-border`, `accent`, `danger`. **All text uses `text-foreground`**. The shadcn-style `text-muted-foreground` / `text-zinc-*` / `text-gray-*` / `text-slate-*` patterns are not used anywhere.

Screens are generic where possible. `EntityScreen` is the one-screen-many-types pattern that powers Systems / Mappings / Connections / Firewall / Credentials / SoR / Path / People / Functional / Non-functional / Business-rules tabs. It takes a config from `src/web/entitySchemas.ts` describing fields, FK pickers, and table columns, and renders the list, the create modal, the edit modal, and the archive/restore controls. `EntityForm` and `EntityTable` are the dumb components it composes.

The Flows tab uses its own screens (`Flows.tsx`, `FlowDetail.tsx`) because flow detail needs three modes (list runs, preflight, run now). Dead-letter and Audit also have their own screens.

### API

`src/api/server.ts` is a single Elysia app:

```ts
new Elysia()
  .use(cors({ origin: true, credentials: true }))
  .use(swagger({ path: "/docs", documentation: { tags: [...] } }))
  .onError(/* HttpError → status; default → 500 */)
  .get("/health", ...)
  .get("/openapi.json", ...)         // resolves to /docs/json
  .group("/api/v1", g => g
    .use(authRoutes)
    .use(webhookRoutes)
    .use(authPlugin())
    .use(projectRoutes)
    .use(entityRoutes)
    /* ...one .use() per route module... */
  )
  .listen({ port: PORT, hostname: "0.0.0.0" });
```

In **production** (`IMP_NODE_ENV=production`) an `onRequest` hook gates `/docs`, `/docs/*`, and `/openapi.json` to admin sessions — the README's "auth-protected in prod" promise. The session cookie is `imp_session`, HttpOnly, 12-hour TTL.

Auth happens via the `authPlugin()` chain, which sits between the public-access `authRoutes` + `webhookRoutes` and the rest. It reads `imp_session`, calls `loadActor()` in `src/auth/sessions.ts`, and attaches the `Actor` to the request context. Write routes check `actor.role` (admin / editor / viewer) themselves.

The error model is consistent: anything thrown that extends `HttpError` (in `src/shared/errors.ts`) becomes `{ error, details }` with the right status. Anything else becomes a 500.

### Repo (the mutation chokepoint)

Every write goes through `src/repo/withAudit.ts`. In one transaction it:

1. Loads the row's *before* state (if `table` and `entityId` are provided).
2. Runs the caller's mutation.
3. Loads the *after* state.
4. Inserts an `audit_entry` row with `actor_user_id` / `actor_label` / `entity_type` / `entity_id` / `action` / `before_json` / `after_json` / `request_id`.
5. Optionally inserts an `outbox_event` row.
6. Commits.

If the mutation throws a MySQL duplicate-key error (`ER_DUP_ENTRY`), `withAudit` translates it into a `ConflictError` (HTTP 409). This is how the [exactly-one-Accountable](./concepts.md#exactly-one-accountable) rule surfaces to the API.

`src/repo/ids.ts` is the only place stable IDs are minted. It uses `SELECT ... FOR UPDATE` on `id_sequence` so concurrent creates can't collide.

### Engine

`src/engine/` is the runtime. The pieces:

| File | Role |
|---|---|
| `lifecycle.ts` | The flow lifecycle: `enqueueFlow`, `takeNextJob`, `runJobById`, `runFlowInline`, `reprocessDeadLetter` |
| `preflight.ts` | The read-only walk that produces a `PreflightReport` |
| `resolve.ts` | Apply environment overlays to endpoints, connections, credentials |
| `transform.ts` | Build a transform from `field_rule` rows for one mapping |
| `idempotency.ts` | The SHA-256 key formula |
| `reconcile.ts` | Post-load counts and checksums |
| `types.ts` | `Connector`, `SourceRecord`, `LoadResult`, `ResolvedConfig`, `ConnectorContext` |
| `connectors/registry.ts` | Maps a `mechanism` string to a `Connector` instance |
| `connectors/RestConnector.ts` | The REST adapter |
| `connectors/WebhookConnector.ts` | The Webhook adapter (source-only) |
| `connectors/NotImplemented.ts` | SOAP / GraphQL / SFTP / MQ / DB stubs |

See [`engine.md`](./engine.md) for the lifecycle deep-dive and connector reference.

### Worker

`src/worker/index.ts` is a single Bun process that runs **three loops** concurrently with `Promise.all`:

- **Job loop** — every 1 s: `takeNextJob` (`SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1`), then `runJobById`. Catches and logs everything; the loop never exits.
- **Scheduler loop** — every 60 s aligned to the minute boundary: scan `flow` rows where `trigger_type IN ('schedule','poll')`, evaluate the cron, and enqueue to DEV.
- **Outbox loop** — every 2 s: pull up to 50 unpublished `outbox_event` rows, log them (in prod: fan to Slack / SSE / metrics), mark them published.

`hostname()#${process.pid}` is the worker ID stamped on `job_queue.worker_id`.

### DB

MariaDB 11.4 with 50+ tables in `src/db/migrations/0001_initial.sql`. Drizzle TypeScript types in `src/db/schema/index.ts` mirror the SQL but don't declare the generated columns (the app never writes them; SQL computes them). The Drizzle client is in `src/db/client.ts` and exposes both the high-level `db` (Drizzle) and `rawPool` (mysql2 Pool) for raw SQL where it's cleaner.

See [`data-model.md`](./data-model.md) for the table reference.

[↑ Back to top](#table-of-contents)

## Cross-cutting non-functional decisions

These are the small structural choices that shape the system; they're called out so a developer who picks the codebase up doesn't have to re-derive them.

### Queue with `SELECT ... FOR UPDATE SKIP LOCKED`

The worker dequeues with:

```sql
SELECT id FROM job_queue
 WHERE status = 'ready' AND not_before_UTC <= UTC_TIMESTAMP(6)
 ORDER BY not_before_UTC, id
 LIMIT 1 FOR UPDATE SKIP LOCKED
```

This means a single MariaDB process is the queue, and you can scale by running multiple workers without coordinating — each one grabs whatever row it can lock. `not_before_UTC` is how the engine implements retry backoff (it sets a future `not_before_UTC` on a transient failure).

### Outbox-then-publish

The engine writes events to `outbox_event` inside the same transaction as the work. A separate loop polls and publishes. This avoids the "wrote the row but lost the event" failure mode that double-write architectures hit.

### Cron alignment to the minute boundary

The scheduler sleeps `SCHED_MS - (Date.now() % SCHED_MS)` so wake-ups land near minute boundaries. With `SCHED_MS=60_000` it fires at the top of every minute, which is exactly when `@hourly` and `@daily` need to be evaluated. Cron evaluation is in `shouldFireNow` in `src/worker/index.ts` and supports `@minutely`, `@hourly`, `@daily`, and `*/N * * * *`.

### Sessions in a table

`app_session` stores random 64-hex IDs with `expires_at_UTC` and `revoked_at_UTC`. `loadActor()` joins `app_session JOIN app_user` and validates both. Revocation is real (logout sets `revoked_at_UTC`) and audited.

### Single migration policy (so far)

The schema is a single SQL file at `src/db/migrations/0001_initial.sql`. The migrator (`scripts/migrate.ts`) is intentionally simple — it tracks applied migrations and runs new ones in order. When the next change is needed, add `0002_*.sql` rather than mutating 0001. See [`development.md`](./development.md#schema-changes).

### No-DELETE invariant

There is no production code path that issues a `DELETE`. Every "remove" is `UPDATE ... SET archived_at_UTC = UTC_TIMESTAMP(6)`. Reads default to `WHERE archived_at_UTC IS NULL`. Uniqueness uses generated `*_active` columns. PII redaction is in-place. See [`concepts.md`](./concepts.md#archive-only-lifecycle).

### Stubs use the same image

`imp-stub-crm` and `imp-stub-billing` reuse `localhost/imp-dev:latest` with a different `Exec=` line. That keeps the image count to one in dev and means the stubs ship with the same Bun runtime as the API. In a real deployment you'd swap them for the real systems they imitate.

[↑ Back to top](#table-of-contents)

## Where things live (file map)

```
.containerignore
.env / .env.example                    # repo-local env files only
.quadlet/                              # rendered into ~/.config/containers/systemd/
  imp-pod.pod
  imp-mariadb.container
  imp-dev.container
  imp-stub-crm.container
  imp-stub-billing.container
  imp-workspace.volume
  imp-mariadb-data.volume
Containerfile.dev                      # the dev image (COPY src + bun install)
dev.sh                                 # podman + systemd lifecycle helper
scripts/
  dev-entrypoint.sh                    # wait for DB, migrate, bootstrap, start 3 services
  migrate.ts
  bootstrap-admin.ts
  seed-acme.ts                         # POSTs the ACME sample via REST
src/
  api/
    server.ts                          # Elysia app + Swagger + auth gating
    auth.ts                            # authPlugin
    crud.ts                            # generic CRUD helpers
    pagination.ts
    routes/                            # 17 route modules
  auth/
    passwords.ts                       # argon2id via Bun.password
    sessions.ts                        # 12-hour HttpOnly cookie sessions
  db/
    client.ts                          # Drizzle + mysql2 Pool
    migrations/0001_initial.sql        # the schema
    schema/index.ts                    # Drizzle tables
  engine/                              # see "Engine" above
  repo/
    context.ts
    ids.ts                             # stable ID issuer
    raci.ts
    withAudit.ts                       # the mutation chokepoint
  seed/
    client.ts                          # ImpClient used by scripts/seed-acme.ts
  shared/                              # enums, errors, log, time
  stubs/
    crm/index.ts                       # :28602 CRM
    billing/index.ts                   # :28603 Billing
    shared.ts
  validate/
    readiness.ts                       # readiness rules
  web/                                 # Vite + React app
  worker/
    index.ts                           # job + scheduler + outbox loops
tests/                                 # bun:test suite (drives via REST)
```

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
