# Architecture

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This is the technical map of IMP: what runs where, how the pieces fit together, and why the structure looks the way it does. Start here if you want to know what actually executes when you click **Run now**, or how to split the single dev container into separate API and worker containers.

## Table of Contents

- [Two layers: CONFIG and ENGINE](#two-layers-config-and-engine)
- [Container topology](#container-topology)
  - [Quadlet units](#quadlet-units)
  - [Why rootless Podman + Quadlet](#why-rootless-podman--quadlet)
- [The application container (`imp-dev`)](#the-application-container-imp-dev)
  - [Production split](#production-split)
- [Logical layers](#logical-layers)
  - [Web](#web)
  - [API](#api)
  - [Authorization (project membership)](#authorization-project-membership)
  - [Repo (the mutation chokepoint)](#repo-the-mutation-chokepoint)
  - [Engine](#engine)
  - [Outbound HTTP guard (`safeFetch`)](#outbound-http-guard-safefetch)
  - [Worker](#worker)
  - [DB](#db)
- [Cross-cutting non-functional decisions](#cross-cutting-non-functional-decisions)
  - [Queue with `SELECT ... FOR UPDATE SKIP LOCKED`](#queue-with-select--for-update-skip-locked)
  - [Outbox in the same transaction](#outbox-in-the-same-transaction)
  - [Cron alignment to the minute boundary](#cron-alignment-to-the-minute-boundary)
  - [Sessions in a table](#sessions-in-a-table)
  - [Migrations (0001–0003)](#migrations-00010003)
  - [No-DELETE invariant](#no-delete-invariant)
  - [Stubs use the same image](#stubs-use-the-same-image)
- [Where things live (file map)](#where-things-live-file-map)
- [License](#license)

## Two layers: CONFIG and ENGINE

IMP has two layers, and they're kept separate:

- **CONFIG** is the data layer. Every entity in the data model lives in MariaDB: project, environment, person, system, endpoint, connection, mapping, field rule, flow, RACI, firewall rule, credential location, requirements, and so on. The web UI edits this layer, and the REST API gives programs access to it.
- **ENGINE** is a single generic pipeline that reads CONFIG and runs whatever it finds: dequeue → preflight → validate config → for each mapping (extract → transform → match → load) → reconcile → outbox. There is no code path specific to one project.

Adding an integration means changing CONFIG, not ENGINE. The end-to-end test suite (`tests/end-to-end.test.ts`) includes a "genericness" test: it defines a brand-new project entirely through the REST API and runs it without any code changes. If that test passes, the platform is generic.

[↑ Back to TOC](#table-of-contents)

## Container topology

Every container runs inside one rootless **Podman pod**, managed as systemd user services through Quadlet. The pod shares one network namespace and one lifecycle.

```mermaid
graph TB
  subgraph host["Host (user session, rootless Podman)"]
    subgraph pod["imp-pod (Podman pod)"]
      mariadb["imp-mariadb<br/>docker.io/library/mariadb:12.3<br/>pod-internal :3306, UTC"]
      dev["imp-dev<br/>localhost/imp-dev:latest<br/>API :28601 + worker + Vite :28600"]
      stubCrm["imp-stub-crm<br/>localhost/imp-dev:latest<br/>pod-internal :28602"]
      stubBilling["imp-stub-billing<br/>localhost/imp-dev:latest<br/>pod-internal :28603"]
    end
    workspaceVol[("imp-workspace<br/>named volume")]
    mariadbVol[("imp-mariadb-data<br/>named volume")]
    envFile[".env (repo-local)"]
  end
  browser["Browser at <host>:28600"] --> dev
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

The pod publishes two ports. The web UI is reachable from the network; the API stays on loopback (the web UI proxies `/api` and `/docs` to it):

- `0.0.0.0:28600`: the Vite dev server (web UI). Every address people use must be listed in `IMP_CORS_ORIGINS`
- `127.0.0.1:28601`: the API, including the webhook receiver

Everything else stays **inside the pod** and is never published: MariaDB on 3306, the CRM stub on 28602 and the Billing stub on 28603. Containers in the pod reach each other over `127.0.0.1`.

[↑ Back to TOC](#table-of-contents)

### Quadlet units

The unit files live in `quadlet/` in the repo. `./scripts/install.sh` copies them into `~/.config/containers/systemd/`, replaces `@REPO_DIR@` with the absolute path of the checkout, and runs `systemctl --user daemon-reload`.

| File | Type | What it defines |
|---|---|---|
| `imp-pod.pod` | Pod | The pod. Publishes `0.0.0.0:28600` and `127.0.0.1:28601`, labelled `io.imp.project=imp` |
| `imp-mariadb.container` | Container | MariaDB 12.3 (LTS) started with `--default-time-zone=+00:00`. Data volume at `/var/lib/mysql`. Health check: `healthcheck.sh --connect --innodb_initialized` |
| `imp-dev.container` | Container | The application container (API, worker, Vite) from `localhost/imp-dev:latest`. Starts after MariaDB and both stubs |
| `imp-stub-crm.container` | Container | Same image, `Exec=bun run src/stubs/crm/index.ts` (port 28602) |
| `imp-stub-billing.container` | Container | Same image, `Exec=bun run src/stubs/billing/index.ts` (port 28603) |
| `imp-workspace.volume` | Volume | Named volume mounted at `/workspace-state` in `imp-dev` |
| `imp-mariadb-data.volume` | Volume | Named volume for the MariaDB data directory |

Every container reads the **repo-local** `.env` via `EnvironmentFile=@REPO_DIR@/.env`; there is no env file on the host outside the repo. `./scripts/install.sh` and `./scripts/start.sh` stop with an error if they find a stale `~/.config/containers/systemd/imp.env` left over from an older setup.

[↑ Back to TOC](#table-of-contents)

### Why rootless Podman + Quadlet

- **No daemon, no root.** Containers run under the invoking user's UID, isolated by user namespaces, and all Podman storage stays under `$HOME`.
- **systemd user services.** You get standard logs (`journalctl --user -u imp-dev.service`), restart policies (`Restart=on-failure`) and dependency ordering (`After=`, `Requires=`).
- **No bind mounts.** The `Containerfile` `COPY`s the source into the image at build time, so a container runs exactly the code its image was built from. There is **no hot reload**. To pick up a change, rebuild and restart with `./scripts/build.sh && ./scripts/restart.sh`, or in one step with `./scripts/restart.sh --build` (see [`operations.md`](./operations.md#dev-loop)). State that must survive a restart lives in named volumes (`imp-workspace`, `imp-mariadb-data`).

[↑ Back to TOC](#table-of-contents)

## The application container (`imp-dev`)

The image is built from `Containerfile`:

- UBI 10 minimal base with a pinned Bun 1.4.4. The downloaded Bun is checked against its `SHASUMS256.txt`.
- Runs as the non-root user `bun` (UID 10001).
- Installs dependencies with `bun install --frozen-lockfile` against `bun.lock`.
- Copies `src/`, `scripts/` and `tests/` into the image.

`scripts/dev-entrypoint.sh` starts three long-running processes in the container:

1. The **API server** (`bun run src/api/server.ts`) on port 28601.
2. The **worker** (`bun run src/worker/index.ts`). It runs four concurrent loops (job, reaper, scheduler, outbox); see [Worker](#worker) and [`engine.md`](./engine.md#worker-loops).
3. The **Vite dev server** (`bun x vite --config src/web/vite.config.ts --host 0.0.0.0 --port 28600`) for the web UI.

Before any of those start, the entrypoint:

1. Waits up to about 120 s for MariaDB to accept connections.
2. Runs `scripts/migrate.ts`, which applies any pending SQL migrations from `src/db/migrations/`.
3. Runs `scripts/bootstrap-admin.ts`. It's idempotent: it creates the admin user only if no user with that email exists.

The entrypoint then waits with `wait -n`. If any of the three processes exits, it stops the other two and exits, so systemd restarts the whole container as one unit. `SIGTERM` and `SIGINT` are forwarded, and the worker gets up to `StopTimeout=45` seconds to drain.

[↑ Back to TOC](#table-of-contents)

### Production split

A real deployment shouldn't run all three processes in one container. The usual split runs separate units for the API, the worker, and the static web build from the same image, plus a one-shot migration unit that the API and worker depend on. They all share the same pod, `.env` and database. Because every worker claims jobs with `SKIP LOCKED`, you can run more than one worker.

See [`operations.md`](./operations.md#production-split) for the concrete unit files.

[↑ Back to TOC](#table-of-contents)

## Logical layers

Inside the application container, the code is split into layers:

```mermaid
graph LR
  subgraph web["Web (Vite + React + Tailwind)"]
    pages["Screens<br/>ProjectList, ProjectShell, ProjectOverview,<br/>EntityScreen, Flows, FlowDetail, Validate,<br/>DeadLetter, Audit, Members, Login"]
    comps["Components<br/>EntityTable, EntityForm, DateTimeInput,<br/>Modal, Pager, ThemeToggle, Footer, ui"]
  end
  subgraph api["API (Elysia + Swagger)"]
    routes["Routes /api/v1/*<br/>18 modules in src/api/routes/"]
    authplugin["authPlugin<br/>imp_session cookie to Actor"]
    authz["auth.ts<br/>requireProjectRole, authorizeRow"]
  end
  subgraph repo["Repo (mutation chokepoint)"]
    withAudit["withAudit.ts<br/>tx + audit_entry + outbox_event"]
    ids["ids.ts<br/>stable ID issuer"]
  end
  subgraph engine["Engine"]
    lifecycle["lifecycle.ts<br/>enqueue, run, fail, reprocess"]
    preflight["preflight.ts"]
    resolve["resolve.ts<br/>env overlays, credentials"]
    transform["transform.ts<br/>field-rule DSL"]
    idem["idempotency.ts"]
    connectors["connectors/<br/>REST, Webhook"]
    net["net.ts<br/>safeFetch SSRF guard"]
  end
  subgraph worker["Worker"]
    jobloop["job loop"]
    reaper["reaper loop"]
    scheduler["scheduler loop"]
    outbox["outbox loop"]
  end
  db[("MariaDB 12.3<br/>archive-only, generated cols,<br/>UNIQUE on idempotency_key")]
  external["External systems<br/>CRM stub :28602, Billing stub :28603,<br/>real systems via REST"]

  comps --> pages
  pages --> routes
  routes --> authplugin
  routes --> authz
  routes --> repo
  routes --> engine
  repo --> db
  lifecycle --> resolve
  lifecycle --> connectors
  connectors --> net
  net --> external
  worker --> engine
  worker --> db
  engine --> db
```

[↑ Back to TOC](#table-of-contents)

### Web

`src/web/` is a Vite + React + TypeScript + Tailwind app.

**Theme.** The design tokens are CSS variables in `src/web/styles.css`: `--bg`, `--surface`, `--elevated`, `--border`, `--fg`, `--accent`, `--accent-hover`, `--accent-fg`, `--success`, `--warning`, `--danger`, `--danger-hover`, `--archived`, `--backdrop`.
- Dark is the default (`:root, [data-theme="dark"]`); light is `[data-theme="light"]`.
- `tailwind.config.ts` maps the variables to utility colours (`bg-surface`, `text-foreground`, `border-border`, `bg-accent`, …).
- `ThemeToggle` in the header switches the theme and saves the choice in `localStorage`. A small inline script in `index.html` applies it before the first paint.

**Screens.** Routes are defined in `src/web/main.tsx`. Screens are generic where possible:
- `EntityScreen` is a single screen that serves many entity types, configured from `src/web/entitySchemas.ts`. The config lists fields, FK pickers (`fk.ts`) and columns, and the screen renders the paged list (`usePagedList.ts`, `Pager`), create and edit modals, and archive/restore controls. `EntityForm` and `EntityTable` are the components it's built from.
- Flows (`Flows.tsx`, `FlowDetail.tsx`), Validate, Dead letter, Audit, Members and the project overview each have their own screen.

Timestamps arrive from the API in UTC. The UI shows them in the viewer's local time as `yyyy-MM-dd HH:mm:ss`, and `DateTimeInput` converts what the user enters back to UTC.

[↑ Back to TOC](#table-of-contents)

### API

`src/api/server.ts` is a single Elysia app. In outline:

```ts
new Elysia()
  .use(cors({ origin: (req) => allowed(req.headers.get("origin")), credentials: true }))
  .onRequest(/* production: 404 for /docs, /docs/*, /openapi.json */)
  .onRequest(/* unsafe method + foreign Origin → 403 origin_not_allowed (webhooks exempt) */)
  .use(swagger({ path: "/docs", documentation: { tags: [...] } }))
  .onError(/* HttpError → status; VALIDATION → 422; PARSE → 400; NOT_FOUND → 404; else 500 */)
  .get("/health", () => ({ ok: true }))
  .get("/openapi.json", ...)
  .group("/api/v1", (g) => g
    .use(authRoutes)        // login / logout / me
    .use(webhookRoutes)     // HMAC-authenticated, no session
    .use(authPlugin())      // everything below needs a session
    .use(projectRoutes)
    .use(memberRoutes)
    /* ...one .use() per route module... */
  )
  .listen({ port: 28601, hostname: "0.0.0.0" });
```

- **CORS** is an allow-list taken from `IMP_CORS_ORIGINS` (default `http://localhost:28600`). On top of it, a state-changing request whose `Origin` isn't on the list gets `403` before any route runs.
- **Swagger UI and the OpenAPI JSON** are dev-only. With `IMP_NODE_ENV=production` they return `404`.
- **Sessions.** The session cookie is `imp_session`: HttpOnly, `SameSite=Lax`, `Secure` in production or over HTTPS, 12-hour TTL. Login is rate-limited per IP + email (`IMP_LOGIN_MAX_ATTEMPTS`, default 10 per 15 minutes).
- **Errors.** Anything thrown that extends `HttpError` (`src/shared/errors.ts`) becomes `{ error, details? }` with that error's status. Anything else becomes a generic `500` and is logged on the server only.

The complete contract is in [`api-reference.md`](./api-reference.md).

[↑ Back to TOC](#table-of-contents)

### Authorization (project membership)

`authPlugin()` reads `imp_session` and calls `loadActor()` in `src/auth/sessions.ts`, which attaches an `Actor` (global role `admin`/`editor`/`viewer`) to the request. Per-project access is checked in `src/api/auth.ts`, using the `project_member` table (added in migration 0002):

- `requireProjectRole(actor, projectId, "read" | "editor")` is used on routes scoped to a project.
  - Global admins and internal system actors always count as editors.
  - Everyone else needs an active `project_member` row.
- `authorizeRow(table, id, mode)` is used on routes addressed by a child row id (e.g. `/flows/:id`). It looks up the row's project and applies the same check.
- `visibleProjectsFilter` limits `GET /projects` to the projects the caller is a member of.

A non-member gets `404`, the same as for a row that doesn't exist, so the API doesn't reveal which projects exist. A member with too low a role gets `403`. Some actions also have global-role rules:
- Creating a project needs global `admin`/`editor`.
- Archiving or restoring a project needs global `admin`.
- Running against `PROD` needs global `admin`/`editor` on top of project editor.

[↑ Back to TOC](#table-of-contents)

### Repo (the mutation chokepoint)

Every write goes through `withAudit` in `src/repo/withAudit.ts`. In **one transaction** it:

1. Loads the row's *before* state (when a table and entity id are given).
2. Runs the caller's mutation.
3. Loads the *after* state.
4. Inserts an `audit_entry` row with `project_id`, `actor_user_id`, `actor_label`, `entity_type`, `entity_id`, `action`, `before_json`, `after_json` and `request_id`.
5. Optionally inserts an `outbox_event` row.
6. Commits.

Driver errors are translated before they reach the client:
- A duplicate-key error (`ER_DUP_ENTRY`) becomes `409 uniqueness_violation`. This is how rules like [exactly one Accountable](./concepts.md#exactly-one-accountable) and one active SoR per entity show up in the API.
- Data errors (bad enum value, value too long, …) become `422`.

`src/repo/ids.ts` is the only place stable IDs are issued. It locks the counter row in `id_sequence` with `SELECT ... FOR UPDATE` inside the create transaction, so concurrent creates can't collide.

[↑ Back to TOC](#table-of-contents)

### Engine

`src/engine/` is the runtime:

| File | Role |
|---|---|
| `lifecycle.ts` | Flow lifecycle: `enqueueFlow`, `takeNextJob`, `runJobById`, `runFlowInline`, reprocessing dead letters, heartbeat/lease handling, retry backoff |
| `preflight.ts` | Builds a `PreflightReport` without changing anything |
| `resolve.ts` | Applies environment overlays to endpoints and connections, and resolves credentials (env var names must match `^IMP_SYS_[A-Z0-9_]+$`) |
| `transform.ts` | Builds the transform for one mapping from its `field_rule` rows |
| `idempotency.ts` | The SHA-256 idempotency key formula |
| `reconcile.ts` | Counts and checksums after the load |
| `net.ts` | `safeFetch`, the outbound HTTP guard |
| `types.ts` | `Connector`, `SourceRecord`, `LoadResult`, `ResolvedConfig`, `ConnectorContext` |
| `connectors/registry.ts` | Maps a `mechanism` to a connector. Only `rest` and `webhook` are registered; any other mechanism fails with "unknown mechanism" |
| `connectors/RestConnector.ts` | The REST adapter (all HTTP goes through `safeFetch`) |
| `connectors/WebhookConnector.ts` | The webhook adapter (source only; reads the payload the receiver stored) |
| `connectors/NotImplemented.ts` | Placeholder for SOAP / GraphQL / SFTP / MQ / DB. Not registered |

Run steps are recorded in `flow_run_step`: `preflight`, `validate-config`, one `extract-transform-load:<label>` per mapping, then `reconcile`. See [`engine.md`](./engine.md) for the lifecycle in depth and the connector reference.

[↑ Back to TOC](#table-of-contents)

### Outbound HTTP guard (`safeFetch`)

Every request a connector makes goes through `safeFetch` in `src/engine/net.ts`:

- Only `http:` and `https:` URLs are allowed.
- **Address check.** The host is resolved, and every resolved address must be public. Loopback, private, link-local and other reserved ranges are refused unless the exact `host:port` is listed in `IMP_OUTBOUND_ALLOWLIST`. The stubs work because the allow-list includes them.
- **Redirects.** At most 5, followed manually, with each hop checked again. Credentials are dropped when a redirect changes origin.
- **Limits.** There's a request timeout and a cap on response bytes.

One gap remains: the check resolves DNS separately from the actual connection, so a DNS-rebinding race is still possible. See [`engine.md`](./engine.md#outbound-http-safety).

[↑ Back to TOC](#table-of-contents)

### Worker

`src/worker/index.ts` is one Bun process that runs **four loops** concurrently:

- **Job loop** (every 1 s): `takeNextJob`, then `runJobById`. It catches and logs every error, so the loop never exits.
- **Reaper loop** (every 30 s): finds `running` jobs whose heartbeat lease (`IMP_WORKER_LEASE_SECONDS`, default 300) has expired. It either requeues them with backoff or fails them, and emits a `job.reaped` outbox event.
- **Scheduler loop** (every 60 s, aligned to the minute): scans active `schedule`/`poll` flows, evaluates the cron against the database clock (UTC), and enqueues the due flows into the project's **DEV** environment. A slot key `flowId:envId:yyyyMMddHHmm` stops the same minute from being enqueued twice.
- **Outbox loop** (every 2 s): claims up to 50 unpublished `outbox_event` rows with a claim token (a claim can be taken over after 60 s), logs them, and sets `published_at_UTC` only on the rows that token still owns.

Retries:
- Failed jobs are retried up to `IMP_WORKER_MAX_ATTEMPTS` (default 3).
- The delay before retry *n* is `min(900, 30·2^(n−1))` seconds.
- Inline jobs (`?inline=true`) are never retried.

The worker ID stamped on `job_queue.worker_id` is `hostname#pid`.

On `SIGTERM` the worker:
1. stops claiming new jobs;
2. waits up to `IMP_WORKER_SHUTDOWN_TIMEOUT_MS` for jobs in flight;
3. releases any job it still holds;
4. closes the pool.

[↑ Back to TOC](#table-of-contents)

### DB

**Server.** MariaDB 12.3 (LTS), started with `--default-time-zone=+00:00`. Every timestamp column is named `*_UTC` and holds UTC.

**Client.** `src/db/client.ts` exposes a raw **mysql2** pool (`rawPool`, `connectionLimit` 20, `queueLimit` 50). On every new connection it runs `SET time_zone = '+00:00'` and a strict `sql_mode`. All queries are hand-written, parameterised SQL. Drizzle was removed; there is no ORM and no TypeScript schema mirror.

**Schema.** It's defined only by the SQL migrations in `src/db/migrations/`. Generated `*_active` columns enforce uniqueness among active rows. See [`data-model.md`](./data-model.md) for the table reference.

[↑ Back to TOC](#table-of-contents)

## Cross-cutting non-functional decisions

These small structural choices shape the whole system. They're written down so a developer picking up the codebase doesn't have to work them out again.

[↑ Back to TOC](#table-of-contents)

### Queue with `SELECT ... FOR UPDATE SKIP LOCKED`

The worker dequeues with:

```sql
SELECT id FROM job_queue
 WHERE status = 'ready' AND not_before_UTC <= UTC_TIMESTAMP(6)
 ORDER BY not_before_UTC, id
 LIMIT 1 FOR UPDATE SKIP LOCKED
```

In the same transaction it then runs `UPDATE job_queue SET status='running', worker_id=?, heartbeat…, attempt=attempt+1 WHERE id=? AND status='ready'`, and checks that one row changed.

MariaDB itself is the queue. Several workers can run without coordinating, because each one takes whatever row it can lock. Retry backoff works by setting a future `not_before_UTC`.

[↑ Back to TOC](#table-of-contents)

### Outbox in the same transaction

Events are inserted into `outbox_event` in the **same transaction** as the state change they describe:
- `withAudit` writes events for configuration changes.
- The final `flow_run` + `job_queue` update and its `flow.finished` event are committed together, and so are a failure and its `flow.failed` event.

The outbox loop publishes them later. Because of the claim token, a crashed publisher's rows are claimed again rather than lost. Delivery is at least once. At the moment "publish" means writing a structured log line; a real fan-out (Slack, SSE, metrics) would go in that loop.

[↑ Back to TOC](#table-of-contents)

### Cron alignment to the minute boundary

The scheduler sleeps `SCHED_MS - (Date.now() % SCHED_MS) + 50` ms (with `SCHED_MS = 60 000`), so it wakes just after each minute boundary.

- **Supported expressions:** `@minutely`, `@hourly`, `@daily` and `*/N * * * *`, all in UTC. Cron evaluation is in `src/worker/index.ts`.
- **Clock:** the scheduler reads the minute from the database, so a skewed container clock can't shift a slot.
- **Duplicates:** the slot key makes a second evaluation of the same minute a no-op.

[↑ Back to TOC](#table-of-contents)

### Sessions in a table

`app_session` stores `sha256(token)`, never the token itself, together with `expires_at_UTC` (12 h) and `revoked_at_UTC`. `loadActor()` joins `app_session` with `app_user` and checks both. Revocation is real: logout sets `revoked_at_UTC`, and login revokes any session the client presented. Login and logout are audited. Every hour the API deletes sessions that expired or were revoked more than 7 days earlier.

[↑ Back to TOC](#table-of-contents)

### Migrations (0001–0003)

The schema is a sequence of SQL files in `src/db/migrations/`:

| File | Content |
|---|---|
| `0001_initial.sql` | The base schema |
| `0002_security_api.sql` | `project_member` (per-project authorization), `endpoint.webhook_secret_env_var`, `audit_entry.project_id`, missing FKs and indexes |
| `0003_engine.sql` | Job ownership and leases, scheduler dedupe, dead-letter linkage, record claim state, idempotency key v2, outbox claiming, one reconciliation report per run |
| `0004_endpoint_version_jsonpath.sql` | `endpoint.version_jsonpath` for webhook record versions |

The migrator (`scripts/migrate.ts`) is deliberately simple:
- It applies the files in sorted order and records each one in `schema_migrations`. Files already recorded are skipped.
- MariaDB DDL commits implicitly, so a migration can't be rolled back as a whole. If one fails, the migrator records nothing for it and exits non-zero. Fix the database by hand, or reset the volume in dev, then rerun.

Never edit a migration that has shipped; add the next `000N_*.sql` instead. See [`development.md`](./development.md#schema-changes).

[↑ Back to TOC](#table-of-contents)

### No-DELETE invariant

Domain data is never deleted. Every "remove" is `UPDATE ... SET archived_at_UTC = UTC_TIMESTAMP(6)`, and the API has no `DELETE` verb. Uniqueness among live rows uses generated `*_active` columns, so an archived row doesn't block a new one.

The only `DELETE` in the code base is the hourly cleanup of old `app_session` rows (`src/auth/sessions.ts`), and sessions aren't domain data. See [`concepts.md`](./concepts.md#archive-only-lifecycle).

[↑ Back to TOC](#table-of-contents)

### Stubs use the same image

`imp-stub-crm` and `imp-stub-billing` run from `localhost/imp-dev:latest` with a different `Exec=` line. That keeps dev to a single built image, and the stubs use the same Bun runtime as the API. In a real deployment they're replaced by the systems they imitate.

[↑ Back to TOC](#table-of-contents)

## Where things live (file map)

```
.containerignore
.env.example                           # copy to .env (repo-local, git-ignored)
Containerfile                          # the image: UBI 10 minimal + pinned Bun, COPY src
bun.lock                               # frozen lockfile used in the image build
dev.sh                                 # compatibility wrapper around scripts/
quadlet/                               # Quadlet units, installed by scripts/install.sh
  imp-pod.pod
  imp-mariadb.container
  imp-dev.container
  imp-stub-crm.container
  imp-stub-billing.container
  imp-workspace.volume
  imp-mariadb-data.volume
scripts/
  common.sh                            # shared names (pod, units, image, volumes, ports)
  install.sh  build.sh  start.sh  stop.sh  restart.sh  uninstall.sh
  exec.sh  logs.sh  migrate.sh  seed.sh  test.sh  lock.sh
  dev-entrypoint.sh                    # in-container: wait for DB, migrate, bootstrap, start 3 processes
  migrate.ts                           # in-container migrator
  bootstrap-admin.ts                   # in-container admin bootstrap
  seed-acme.ts                         # POSTs the ACME sample through the REST API
src/
  api/
    server.ts                          # Elysia app, CORS, Origin check, Swagger, error mapping
    auth.ts                            # authPlugin, project-role checks
    crud.ts                            # generic CRUD, overlays, link/unlink
    pagination.ts                      # limit/offset parsing
    routes/                            # 18 route modules
  auth/
    passwords.ts                       # argon2id via Bun.password
    sessions.ts                        # hashed-token sessions, 12 h TTL
  db/
    client.ts                          # mysql2 pool, UTC + strict sql_mode
    migrations/                        # 0001_initial … 0004_endpoint_version_jsonpath
  engine/
    lifecycle.ts  preflight.ts  resolve.ts  transform.ts
    idempotency.ts  reconcile.ts  net.ts  types.ts
    connectors/                        # registry, RestConnector, WebhookConnector, NotImplemented
  repo/
    context.ts  ids.ts  raci.ts  scope.ts
    withAudit.ts                       # the mutation chokepoint
  seed/
    client.ts                          # ImpClient used by scripts/seed-acme.ts
  shared/                              # enums.ts, errors.ts, log.ts
  stubs/
    crm/index.ts                       # :28602 CRM stub
    billing/index.ts                   # :28603 Billing stub
    shared.ts
  validate/
    readiness.ts                       # readiness rules
  web/                                 # Vite + React app (screens/, components/, styles.css, main.tsx)
  worker/
    index.ts                           # job, reaper, scheduler and outbox loops
tests/                                 # bun:test suite: end-to-end, idempotency, net, transform
```

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)**: Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International. Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
