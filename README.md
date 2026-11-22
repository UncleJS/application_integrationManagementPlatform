# Integration Management Platform (IMP)

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

A meta-tool that lets a team **define, store, validate, run, and monitor many integration projects**. Each project is captured as data; the same data is the runtime configuration of a generic engine. Adding a new system / endpoint / mapping / flow happens through the UI/API — never through code. The same engine runs any project defined through the app, with no per-project changes.

Detailed documentation lives in [`docs/`](docs/README.md).

## Table of Contents

- [Architecture in one paragraph](#architecture-in-one-paragraph)
- [Container topology (rootless Podman + Quadlet)](#container-topology-rootless-podman--quadlet)
- [Tech stack](#tech-stack)
- [First-time setup](#first-time-setup)
- [Lifecycle scripts](#lifecycle-scripts)
- [How to drive it](#how-to-drive-it)
  - [From the UI](#from-the-ui)
  - [From the API](#from-the-api)
  - [Seed the ACME sample project](#seed-the-acme-sample-project)
- [Access control: clients, groups and roles](#access-control-clients-groups-and-roles)
- [How a flow runs](#how-a-flow-runs)
- [How preflight works](#how-preflight-works)
- [How automated tests work](#how-automated-tests-work)
- [How secrets work](#how-secrets-work)
- [Multi-environment](#multi-environment)
- [Where things live](#where-things-live)
- [Common operations](#common-operations)
- [Security & reliability changes (2026-11-21)](#security--reliability-changes-2026-11-21)
- [Open assumptions resolved during the build](#open-assumptions-resolved-during-the-build)
- [Notes](#notes)
- [License](#license)

## Architecture in one paragraph

Two layers, kept clean: **CONFIG** (every entity in the data model lives in MariaDB — project, person, system, endpoint, connection, mapping, flow, firewall, credential location, RACI, requirements, …) and **ENGINE** (one generic pipeline: claim job → readiness → preflight → validate connector config → extract → transform → claim record → load → reconcile → outbox, with pluggable connectors). The API, the worker (job loop, lease reaper, scheduler, outbox publisher) and the Vite web server run as three processes inside the single `imp-dev` container. Secrets are read by *env-var name* (the DB only stores the name, never the value). Data is archive-only (`archived_at_UTC IS NULL` = active; the app never issues `DELETE` on configuration). Every UTC datetime column ends in `_UTC`. Access is role-based: projects are grouped into **clients**, and roles are granted to a user or a group on a client or a project (`role_assignment`); each project has one integration manager, and global admins bypass all of it (see [Access control](#access-control-clients-groups-and-roles)).

```mermaid
flowchart LR
  Browser -->|":28600"| Vite["Vite (web)"]
  Browser -->|":28601"| API["Elysia API"]
  Vite -->|"/api proxy"| API
  API --> DB[("MariaDB 12.3")]
  Worker["Worker: jobs, reaper, scheduler, outbox"] --> DB
  Worker -->|"safeFetch"| Stubs["CRM / Billing stubs"]
  API -->|"inline runs"| Stubs
```

[↑ Back to TOC](#table-of-contents)

## Container topology (rootless Podman + Quadlet)

| Container | Image | Ports | Notes |
|---|---|---|---|
| `imp-pod` (pod) | — | publishes `0.0.0.0:28600` (web, network-reachable) and `127.0.0.1:28601` (API, loopback) only | one pod, no host network |
| `imp-mariadb` | `docker.io/library/mariadb:12.3` | `3306`, pod-internal only | named volume `imp-mariadb-data`; server time zone `+00:00`; health check `healthcheck.sh --connect --innodb_initialized` |
| `imp-dev` | `localhost/imp-dev:latest` | 28600, 28601 (via the pod) | waits for the DB, runs migrations and the bootstrap admin, then API + worker + Vite; named volume `imp-workspace` at `/workspace-state` |
| `imp-stub-crm` | `localhost/imp-dev:latest` (different `Exec=`) | `28602`, pod-internal only | in-memory CRM REST stub |
| `imp-stub-billing` | `localhost/imp-dev:latest` (different `Exec=`) | `28603`, pod-internal only | in-memory Billing REST stub |

The units live in [`quadlet/`](quadlet/) and carry the label `io.imp.project=imp`. No bind mounts: the source is `COPY`d into the image at build time (UBI 10.3 minimal + Bun 1.4.4, checksum-verified, running as the non-root user `bun`). There is no hot reload: after a code change run `./scripts/restart.sh --build` (or `./scripts/build.sh && ./scripts/restart.sh`).

[↑ Back to TOC](#table-of-contents)

## Tech stack

- **Runtime:** Bun 1.4.4
- **API:** Elysia + OpenAPI (spec at `/openapi.json`, Swagger UI at `/docs`; both return 404 when `IMP_NODE_ENV=production`)
- **DB:** MariaDB 12.3 LTS via raw `mysql2` (pooled; every connection sets `time_zone = '+00:00'` and a strict `sql_mode`), with hand-written SQL migrations `0001`–`0003` in `src/db/migrations/`
- **Worker:** Bun, single process, MariaDB-backed queue using `SELECT … FOR UPDATE SKIP LOCKED` plus leases and heartbeats
- **Frontend:** React 18 + Vite + TypeScript + Tailwind; dark theme by default with a light toggle in the header (saved in `localStorage`)
- **Auth:** local email + password (argon2id via `Bun.password`), HttpOnly session cookie `imp_session` (12 h), global roles `admin | editor | viewer`, client roles `client_admin | editor | viewer` and project roles `integration_manager | editor | viewer`, granted to users or groups; temporary passwords force a change at first sign-in
- **Containers:** rootless Podman + systemd user services via Quadlet

v1 connectors are **REST** and inbound **Webhook**; SOAP / GraphQL / SFTP / MQ / DB ship as `NotImplemented` implementations of the same `Connector` interface so the platform stays generic.

[↑ Back to TOC](#table-of-contents)

## First-time setup

Prerequisites: rootless `podman` with Quadlet support and a systemd user session (`systemctl --user`).

```sh
git clone <your-fork>
cd application_integrationManagementPlatform
cp .env.example .env      # then set real passwords and secrets
./scripts/install.sh      # build image, pull MariaDB, install Quadlet units, daemon-reload
./scripts/start.sh        # start the pod and print the URLs
./scripts/logs.sh         # follow the imp-dev logs
```

In `.env`, `IMP_DB_PASSWORD` must equal `MARIADB_PASSWORD`, and `IMP_BOOTSTRAP_ADMIN_PASSWORD` must be at least 12 characters. The env file stays out of git.

`./scripts/install.sh` renders the units from `quadlet/` (replacing `@REPO_DIR@`) into `~/.config/containers/systemd/` and runs `systemctl --user daemon-reload`. It does not start anything. When `imp-dev` starts it waits for MariaDB, applies migrations, creates the bootstrap admin, and launches the API, worker and Vite.

Once it is up:

- Web UI: <http://localhost:28600>
- API: <http://localhost:28601>
- API docs (Swagger UI, non-production only): <http://localhost:28601/docs>
- Login: the `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` you set in `.env`

[↑ Back to TOC](#table-of-contents)

## Lifecycle scripts

All scripts live in [`scripts/`](scripts/), work from any directory, support `-h`/`--help`, and only call `podman` and `systemctl --user`. Shared names (pod, units, image, volumes, ports) are in `scripts/common.sh`.

| Script | Does |
|---|---|
| `install.sh [--no-build]` | Check prerequisites, build the image, pull MariaDB, install the Quadlet units, `daemon-reload`. |
| `build.sh [podman build args]` | Build `localhost/imp-dev:latest` and prune dangling labelled images. |
| `start.sh` | `systemctl --user start` the pod and print the URLs. |
| `stop.sh` | Stop the units (containers are removed; images and volumes are kept). |
| `restart.sh [--build]` | Stop, then start; `--build` rebuilds the image first. |
| `uninstall.sh [--purge] [--remove-quadlets]` | Remove containers, pod, images (base images unless still used), networks, secrets and files under `$HOME`. Volumes and units are kept unless the flags are given. Ends with a leftover check and exits non-zero if anything remains. |
| `test.sh [bun test args]` | Run the test suite against the `imp_test` database with a second API on pod-internal port 28611. |
| `logs.sh [unit\|all] [--no-follow] [journalctl args]` | `journalctl --user -o short-iso` for a unit (default `imp-dev`). |
| `exec.sh [cmd]` | Run a command inside `imp-dev` (default `bash`), e.g. `./scripts/exec.sh bun run typecheck`. |
| `migrate.sh` | Apply DB migrations (they also run automatically when `imp-dev` starts). |
| `seed.sh` | Seed the ACME Sync sample project through the API. `--backfill` fills demo hostnames/IPs into ACME projects seeded before 0007. |
| `lock.sh [--fresh]` | Regenerate `bun.lock` in a throwaway container. |

`./dev.sh` is a compatibility wrapper (`up`, `down`, `restart`, `logs`, `exec`, `migrate`, `seed`, `test`, `lock`, `purge`) that forwards to these scripts.

[↑ Back to TOC](#table-of-contents)

## How to drive it

[↑ Back to TOC](#table-of-contents)

### From the UI

1. Sign in. You land on **Home**, a full-width dashboard: up to 10 recent projects and a getting-started checklist, side by side on wide screens. The app name in the header always links back to Home. The header also has **Projects**, **Clients**, **Admin** (platform admins only), **API docs** and **Documents**, which opens the [user guide](docs/user-guide.md) inside the app at `/documents/user-guide` (its table of contents works; links to other repo files open on GitHub).
2. **Projects** groups projects by client, with a client filter. **New project** opens its own page (`/projects/new`) → enter a name and pick a client (needs global admin or editor, plus client admin or editor on that client). Four environments (DEV/TEST/STG/PROD), a default error-handling policy and a stable ID `PROJ-NN` are created, and you become the project's integration manager.
3. Project tabs, in the order you fill them in: **Overview, Systems** (with nested Endpoints and people), **Connections, SoR, Mappings, Credentials, Firewall, Path, Functional reqs, Non-functional, Business rules, Risks, Assumptions, Open questions, Glossary, Flows, Validate, Dead-letter, RACI, People, Map, Audit** (22 tabs). Viewers see the data tabs read-only.
   - **Export PDF** — in the project bar, for every project member: downloads the whole design as one printable PDF (`<stable_id>-design-<yyyy-MM-dd>.pdf`) built on the server from the active records, with a title page, a contents page with page numbers, one section per area (overview, people and RACI (listing every project person, also those without a RACI role), systems and endpoints, connections, credentials without secret values, mappings, SoR, flows, firewall, requirements and policies, risks, glossary), tables whose header repeats on each page, and a running header and `Page n of m` footer.
   - **Overview** — in-page tabs: **Description** (with client, an **Edit** button for those allowed, and the active counts at the bottom; **Edit** on the Projects list opens it in edit mode), the **Integration manager** (admins and client admins appoint or replace; the IM is linked to a contact on the People tab), the project's **RACI**, **Project roles** (`?tab=access`: grant editor or viewer to users or groups, change and remove grants; grants inherited from the client are shown read-only; managed by the integration manager, client admins and admins) and **People roles** (`?tab=people-roles`: the integration manager adds project-specific roles for people; built-in and client roles shown read-only; not while locked). Old `/projects/<id>/access` and `/members` links open these tabs.
   - **Systems** — each system row has **Manage people**: link project people as Manager, SME or Backup SME (any number of each), with their contact number shown.
   - Data tabs use a generic table with 100 rows per page and a "Show archived" checkbox. Lists and records never share a page: clicking a row or **Edit** opens the record on its own page (`<list>/<id>`, e.g. `/projects/2/mappings/14`) with its stable ID, the edit form and **Close**; **New** opens `<list>/new`. **Close**, **Save changes** and **Cancel** return to the list with the same page and **Show archived** setting (`?offset=N`, `?archived=1`). The same applies to Flows, Projects, Clients and Admin > Groups. Archived records are restored from the list before they can be opened.
   - Pages with several blocks (Overview, Validate, Map, a flow's page, a client page) show one at a time behind in-page tabs; the selected tab is kept in the URL as `?tab=<key>`, so reloads, Back and shared links keep it.
   - **Validate** — readiness check across every required field and reference.
   - **Map** — a relationship map of every active record in the project, drawn as a diagram grouped into People, Systems & endpoints (with SoR entries), Connections, Infrastructure (credentials, firewall rules, path intermediaries), Mappings and Flows. Checkboxes (with **Select all** / **Deselect all**) hide or show groups, and the shapes legend sits above the map. Clicking a record highlights it and the records directly linked to it, and the highlight stays while you scroll the map (hovering previews it). Ctrl+click (⌘+click) opens that record itself: its record page (`/projects/<id>/<tab>/<recordId>`; old `?open=` links redirect there), an endpoint in its system's **Manage endpoints** window, or a flow's own page. Requirements and business rules, which have no links, are listed on a separate **Unlinked** tab.
   - **Flows** — a flow's page has a **Details** tab with its edit form and a **Close** button back to the list. Open a flow to **Preflight** or **Run now** in the selected environment. Preflight returns hosts, ports, firewall rules, path intermediaries, credential presence and the responsible people. Run now queues a job and polls for the result.
   - **Dead-letter** — open failed records with per-row **Reprocess** and **Reprocess all on this page**.
   - **Audit** — every write in this project, logged atomically with the mutation.
   - **People** — the project's own people plus central (client or global) people added with **Add from directory**; a scope pill shows which. Central rows are read-only here (edit them in their directory) and can be removed from the project; an own person can be made central. Each person row has **Manage roles** / **View roles**: give a person one or more roles from the People roles list (built-ins plus client and project additions), with optional notes.
4. **Clients** — client list and client pages, with in-page tabs: details, the client's projects (with **New project in this client**), client roles (client admin / editor / viewer) for users and groups, **People roles**, where client admins add roles for people on every project of the client, and **People**, the client's contact directory for its projects.
5. **Admin** (platform admins) — **Users**: create users with a temporary password shown once, change the global role, reset passwords, deactivate / restore, and an **Access** view of every grant with its source. **Groups**: create, edit (each group on its own page, `/admin/groups/<id>`, with a **Members** button), archive and manage members. **People**: the global contact directory, usable on every project.
6. Click your name in the header to change your password.

See the [user guide](docs/user-guide.md) for a walkthrough.

[↑ Back to TOC](#table-of-contents)

### From the API

OpenAPI spec at `/openapi.json` (non-production). Login via `POST /api/v1/auth/login` (sets the `imp_session` cookie); all other endpoints except `/health` and the inbound webhook expect the cookie. Unsafe methods from a browser must come from an origin listed in `IMP_CORS_ORIGINS`. Lists are paged with `limit` / `offset` (default 100, max 1000). `GET /api/v1/projects/:projectId/relationship-map` returns the project's relationship map as `{nodes, edges}` (any project member; non-members get 404). `GET /api/v1/projects/:projectId/export.pdf` returns the design as a PDF download (same access). See the [API reference](docs/api-reference.md).

[↑ Back to TOC](#table-of-contents)

### Seed the ACME sample project

```sh
./scripts/seed.sh
```

This logs in as the bootstrap admin and POSTs everything (3 systems, their endpoints, connections, a firewall rule, 6 people with RACI, credential locations, an SoR entry, mappings and 3 flows — including a deliberately failing flow so the dead-letter screen is populated) through the **public REST API only**, with no SQL fixtures.

ACME projects seeded before migration 0007 have no hostnames or IPs. Fill them in (only empty fields, or hosts still holding an old seed value; safe to re-run):

```sh
./scripts/seed.sh --backfill
```

[↑ Back to TOC](#table-of-contents)

## Access control: clients, groups and roles

| Scope | Role | Grants |
|---|---|---|
| Platform (global) | `admin` | Everything: users, groups, clients, all projects and grants |
| | `editor` | May create projects (where they are client admin or editor) and run in PROD |
| | `viewer` | No extra platform rights |
| Client | `client_admin` | Edit the client, grant roles in it, appoint integration managers, create projects; integration manager on every project in it |
| | `editor` / `viewer` | Editor / viewer on every project in the client |
| Project | `integration_manager` | Editor rights plus managing the project's access and locking it. Exactly one per project, always a user |
| | `editor` / `viewer` | Change data and run flows / read-only |

A user's effective project role is the highest of their direct and group grants on the project and on its client (client admin counts as integration manager). Projects the user cannot see answer 404, actions they may not take answer 403. Users created or reset by an admin get a temporary password and must change it before any other request works (403 `password_change_required`). The UI hides controls by role, but the server enforces every rule. See the [user guide](docs/user-guide.md#15-roles-and-permissions).

An integration manager or a platform admin can **lock** a project against design edits (an admin lock can only be removed by an admin), and an approved project is locked until it is moved back to draft or in review. Runs, preflight, reprocessing, webhooks and access management keep working while locked. See [Locking a project](docs/user-guide.md#171-locking-a-project).

```mermaid
flowchart LR
  U[User] -->|member of| G[Group]
  U -->|grant| CR[Client role]
  G -->|grant| CR
  U -->|grant| PR[Project role]
  G -->|grant| PR
  CR -->|inherited| PR
  PR --> E[Effective project role]
```

[↑ Back to TOC](#table-of-contents)

## How a flow runs

1. `POST /api/v1/flows/:id/run?env=DEV` enqueues a job in `job_queue` and returns `202 {jobId, queued: true}`. With `inline=true` the request runs the job synchronously and returns `{jobId, run}`. Running needs project editor; running in PROD also needs global admin or editor.
2. The worker claims the job atomically (`FOR UPDATE SKIP LOCKED` + `UPDATE … WHERE status='ready'`), takes a lease and heartbeats it. A reaper returns expired leases to `ready`, or fails them after the last attempt.
3. The engine checks readiness, then records steps in `flow_run_step`: `preflight`, `validate-config`, one `extract-transform-load:<mapping>` per mapping, and `reconcile`. For each record it computes the v2 idempotency key (flow, environment, mapping, target endpoint, source system, source PK, source version), claims the `record_sync_log` row as `pending`, skips it if it already succeeded, calls the target connector's `load()`, and marks it succeeded or writes a deduplicated `dead_letter` row.
4. A reconciliation report is written, and the final run status (`succeeded`, `partial`, `failed`) is saved together with an outbox event (`flow.finished` / `flow.failed`) in one transaction.

Failed worker jobs are retried with exponential backoff up to `IMP_WORKER_MAX_ATTEMPTS`; config and readiness errors are not retried. Re-running a flow is safe: records that already succeeded are skipped. Reprocessing a dead letter replays only the stored record for its mapping. Details are in the [engine doc](docs/engine.md).

[↑ Back to TOC](#table-of-contents)

## How preflight works

`POST /api/v1/flows/:id/preflight?env=DEV` performs a read-only walk and stores the result in `preflight_report`:

- Flow → `flow_mapping` → mapping → source/target endpoint (resolved per environment via the overlay table) → connector preflight (for REST, `GET /health`; any status below 500 passes)
- Flow → `flow_connection` → connection (resolved per environment) → joined firewall rules (both `firewall_rule_connection` and `firewall_rule_flow`) → path intermediaries → credential location (checks that the env-var **name** is set; **never returns the value**) → RACI for the flow, each connection and each system

The report lists hosts, ports, firewall rule IDs, path intermediaries, credential presence, and the people responsible for each hop. Preflight needs project editor (and global admin or editor for PROD).

[↑ Back to TOC](#table-of-contents)

## How automated tests work

```sh
./scripts/test.sh                       # whole suite
./scripts/test.sh tests/transform.test.ts
```

`test.sh` never touches the dev database. It creates `imp_test` inside `imp-mariadb`, applies the migrations to it, starts a second API and worker inside `imp-dev` on pod-internal port 28611 with `IMP_DB_NAME=imp_test`, runs `bun test`, and stops them again (also on failure). Integration helpers refuse to reset any database whose name does not end in `_test`.

The suite has pure unit tests (transforms, idempotency, outbound network guard) and integration tests that drive everything through the public REST API, including:

- **validation:** fewer than 2 systems blocks the project
- **idempotency:** a flow re-run does not create duplicate `record_sync_log` rows
- **RACI:** a second Accountable on the same work item is rejected (409)
- **audit:** every mutation has a paired `audit_entry` row
- **genericness:** builds a brand-new project end-to-end through REST and runs it, **with zero project-specific code**

[↑ Back to TOC](#table-of-contents)

## How secrets work

The DB stores only **where** a secret lives, not the value. For each connection / endpoint, `credential_location.store_location` is something like `env:IMP_SYS_A_API_KEY` and `env_var_name = IMP_SYS_A_API_KEY`. Names must match `^IMP_SYS_[A-Z0-9_]+$`; the API rejects anything else with 422 and the engine refuses to read it. At run time the engine reads `process.env[envVarName]`. The values live in the repo-local `.env` (gitignored). The value is never persisted and never returned by any API response.

Inbound webhooks are signed with HMAC-SHA256. The secret comes from the env var named in `endpoint.webhook_secret_env_var` (`IMP_SYS_*` or `IMP_WEBHOOK_*`), falling back to `IMP_WEBHOOK_SHARED_SECRET`. The shared fallback is accepted only for non-PROD environments; PROD webhooks need a per-endpoint secret.

To rotate: change the value in `.env`, then `./scripts/restart.sh`.

[↑ Back to TOC](#table-of-contents)

## Multi-environment

Each project has DEV / TEST / STG / PROD environments created with the project. Env-varying fields live in overlay tables (`connection_env_overlay`, `endpoint_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay`). Env-invariant fields (mapping rules, RACI, business rules) stay on the parent. All resolution goes through `src/engine/resolve.ts`, by design. The scheduler only fires scheduled flows in DEV; other environments are run on demand.

[↑ Back to TOC](#table-of-contents)

## Where things live

- `Containerfile`, `.containerignore`, `.env.example` (copy to `.env`), `dev.sh`
- `quadlet/` — `imp-pod.pod`, `imp-mariadb.container`, `imp-dev.container`, `imp-stub-{crm,billing}.container`, `imp-{workspace,mariadb-data}.volume`
- `scripts/` — lifecycle scripts (`*.sh`) plus `migrate.ts`, `bootstrap-admin.ts`, `seed-acme.ts`, `dev-entrypoint.sh`
- `src/db/migrations/0001_initial.sql`, `0002_security_api.sql`, `0003_engine.sql`, …, `0005_clients_rbac.sql` (clients, groups, role assignments) — the schema (source of truth), with generated columns for active-uniqueness and the RACI single-Accountable index
- `src/db/client.ts` — `mysql2` pool (UTC session, strict mode)
- `src/repo/withAudit.ts` — the single mutation chokepoint (audit + uniqueness errors in one transaction); `src/repo/ids.ts` — stable ID issuer (PROJ-NN, SYS-A/B/…, MAP-NN, FLOW-NN, FW-NN, …); `src/repo/scope.ts` — project scoping; `src/repo/rbac.ts` — effective-role SQL shared by authorization and `/auth/me`
- `src/api/server.ts`, `src/api/auth.ts`, `src/api/routes/*.ts` — Elysia routes, authorization, OpenAPI spec
- `src/validate/readiness.ts` — readiness check
- `src/engine/lifecycle.ts` — job queue, run steps, retries, dead letters, outbox
- `src/engine/connectors/` — `Connector` interface + REST + Webhook implementations + NotImplemented stubs
- `src/engine/preflight.ts`, `resolve.ts`, `transform.ts`, `idempotency.ts`, `reconcile.ts`, `net.ts` (outbound SSRF guard)
- `src/worker/index.ts` — job loop, lease reaper, scheduler, outbox publisher
- `src/web/` — React app (Vite + Tailwind, theme tokens in `styles.css` / `tailwind.config.ts`); `src/web/access.ts` holds the UI-side role helpers, `src/web/screens/admin/` the Users and Groups pages
- `src/stubs/{crm,billing}/index.ts` — in-memory REST stubs
- `tests/` — `bun:test` suite

[↑ Back to TOC](#table-of-contents)

## Common operations

```sh
./scripts/restart.sh --build      # rebuild the image after a code change, then restart
./scripts/logs.sh imp-dev         # follow a unit's logs
./scripts/exec.sh bash            # shell into imp-dev
./scripts/exec.sh bun run typecheck
./scripts/migrate.sh              # apply DB migrations
./scripts/seed.sh                 # POST the ACME sample project via REST
./scripts/test.sh                 # run the tests against imp_test
./scripts/stop.sh                 # stop services
./scripts/uninstall.sh --purge --remove-quadlets   # remove everything, including data and units
systemctl --user status imp-pod-pod.service
```

More in the [operations guide](docs/operations.md).

[↑ Back to TOC](#table-of-contents)

## Security & reliability changes (2026-11-21)

- **Authorization:** new `project_member` table (editor / viewer). Non-members get 404 for a project's rows; viewers get 403 on writes. Run, preflight and dead-letter reprocess need project editor; PROD additionally needs global admin or editor. Project archive/restore is admin-only. New Members API and UI tab.
- **Sessions & login:** session tokens are stored as SHA-256 (all older sessions were revoked by migration 0002); the session is rotated at login; login failures are rate-limited per IP + email (`IMP_LOGIN_MAX_ATTEMPTS` per 15 minutes → 429); the bootstrap admin password has no default and must be at least 12 characters.
- **Browser hardening:** CORS allow-list from `IMP_CORS_ORIGINS`; unsafe requests from other origins get 403 `origin_not_allowed`; `/docs` and `/openapi.json` are off in production.
- **Webhooks:** HMAC-SHA256 signature over `env + "." + body` (`x-imp-signature`), per-endpoint secret, 1 MiB body limit, 503 when no secret is configured.
- **Outbound calls:** `safeFetch` blocks private, loopback, link-local and metadata addresses unless listed in `IMP_OUTBOUND_ALLOWLIST`, re-checks redirects, and enforces a timeout and response size cap.
- **Secrets:** credential env-var names are restricted to `IMP_SYS_*`.
- **API:** consistent error shape `{error, details?}` (422 for validation), `limit`/`offset` paging with stable ordering, audit scoped by project, PATCH `null` clears a field.
- **Engine:** atomic job claims with leases, heartbeats and a reaper; retries with backoff; graceful worker shutdown; idempotency key v2 including environment, mapping and target; per-record `pending` claims; deduplicated dead letters with attempt counts and single-record reprocess; outbox events written in the same transaction as the run result; minute-slot dedupe for scheduled runs; unknown transforms logged as warnings and prototype keys rejected.
- **Database:** Drizzle removed (raw `mysql2` + SQL migrations 0002 and 0003); UTC enforced on the server and on every connection; new foreign keys and indexes; MariaDB 12.3 LTS.
- **Containers & scripts:** Quadlet units moved to `quadlet/`; `Containerfile` on pinned UBI 10.3 with checksum-verified Bun 1.4.4, non-root, frozen lockfile; only 28600/28601 published on `127.0.0.1`; new `scripts/` lifecycle set; tests run against a separate `imp_test` database; dev container exits non-zero if any child process dies.
- **UI:** login form no longer prefilled and returns to the requested page; any 401 redirects to login; dark/light theme toggle; license footer; paging; "Show archived" filters; dead-letter attempts and bulk reprocess.

[↑ Back to TOC](#table-of-contents)

## Open assumptions resolved during the build

- The Vite dev server, the worker, and the API all run in the single `imp-dev` container during development (one fewer hop for iteration). A production split (separate API / worker / web containers) means duplicating the dev Quadlet unit with the relevant `Exec=`.
- The v1 secret store is the repo-local `.env` + env-var indirection. Moving to Vault (a sidecar in the same pod) would add a `vault:` store location and a Vault read path in `src/engine/resolve.ts`.
- `flow.operation_types` is a MariaDB `SET('create','read','update','delete','upsert')`; the API sends and receives it as a comma-separated string (`'upsert'`, `'create,update'`).
- Scheduling cron is minimal (`@minutely`, `@hourly`, `@daily`, `*/N * * * *`). Anything richer would mean adding a real cron parser.
- Reconciliation is intra-pipeline (counts over `record_sync_log`; `target_checksum` is left NULL) rather than a fresh re-pull of source and target.
- The outbox publisher only logs events; there is no external broker yet.

[↑ Back to TOC](#table-of-contents)

## Notes

This is a single, runnable build of the platform — not a sample integration. Adding a real integration is a config-only exercise: create a project, add the relevant systems and endpoints, link them with connections and mappings, attach the responsible people, validate, and run.

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
