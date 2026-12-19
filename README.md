# Integration Management Platform (IMP)

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

A standalone **integration design and documentation platform**: a team uses it to **define, document, validate and review many integration projects**. Each project is captured as data (systems, endpoints, connections, mappings, flows, RACI, firewall rules, credential locations, requirements, risks, …) through the UI or API — never through code. IMP does **not execute** integrations: there is no engine, worker, job queue, webhook receiver or run history. The design can be checked for completeness, exported (PDF, JSON, YAML) and handed to whatever runs the integration. An optional **n8n execution adapter** (off by default) links each flow, per environment, to the n8n workflow that implements it and shows the runs n8n reports; IMP only reads from n8n. A Git adapter is a planned later phase (see [`docs/integration-adapters-design.md`](docs/integration-adapters-design.md)).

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
- [Completeness checks, mapping preview and export](#completeness-checks-mapping-preview-and-export)
- [How automated tests work](#how-automated-tests-work)
- [How secrets work](#how-secrets-work)
- [Multi-environment](#multi-environment)
- [Execution adapter (n8n, optional)](#execution-adapter-n8n-optional)
- [Git host (Forgejo, optional)](#git-host-forgejo-optional)
- [Drift check (optional)](#drift-check-optional)
- [Generate and deploy (optional)](#generate-and-deploy-optional)
- [Where things live](#where-things-live)
- [Common operations](#common-operations)
- [Security & reliability changes (2026-11-21)](#security--reliability-changes-2026-11-21)
- [Design decisions](#design-decisions)
- [Notes](#notes)
- [License](#license)

## Architecture in one paragraph

Everything is **design data** stored in PostgreSQL 18: project, user and contact details, system, endpoint, connection, mapping, flow, firewall rule, credential location, RACI, requirements, risks, … A single Bun process (Elysia) inside the `imp-dev` container serves both the built web UI and the API, so the browser talks to one origin; there is no execution engine or worker. PostgreSQL (rather than MariaDB) was chosen because the design relies on `jsonb`, `timestamptz` and partial unique indexes (uniqueness among non-archived rows only, for archive-only data), and the optional n8n and Forgejo share the same PostgreSQL server. Secrets are never stored: a credential location holds only the *name* of an environment variable that documents where a secret lives. Data is archive-only (`archived_at_UTC IS NULL` = active; the app never issues `DELETE` on configuration). Every UTC datetime column ends in `_UTC`. Access is role-based: projects are grouped into **clients**, and roles are granted to a user or a group on a client or a project (`role_assignment`); each project has one integration manager, and global admins bypass all of it (see [Access control](#access-control-clients-groups-and-roles)).

```mermaid
flowchart LR
  Browser -->|":28600 (UI + API)"| API["imp-dev: Bun process (built UI + Elysia API)"]
  API -->|"127.0.0.1:5432"| DB[("PostgreSQL 18")]
```

[↑ Back to TOC](#table-of-contents)

## Container topology (rootless Podman + Quadlet)

| Container | Image | Ports | Notes |
|---|---|---|---|
| `imp-pod` (pod) | — | publishes `0.0.0.0:28600` (web, network-reachable) and `127.0.0.1:28601` (API, loopback) only | one pod, no host network |
| `imp-postgres` | `localhost/imp-postgres:latest` (built from `db/Containerfile`, `FROM postgres:18.7`) | `5432`, pod-internal only, never published | named volume `imp-postgres-data`; server and app-role time zone UTC; first-init script `db/initdb/10-imp-role.sh` creates the app role and database; health check `pg_isready` |
| `imp-dev` | `localhost/imp-dev:latest` | 28600, 28601 (via the pod) | waits for the DB, runs migrations and the bootstrap admin, then one Bun process serving the built UI and the API on both ports; named volume `imp-workspace` at `/workspace-state` |

The units live in [`quadlet/`](quadlet/) and carry the label `io.imp.project=imp`. No bind mounts: the source is `COPY`d into the image at build time (UBI 10.3 minimal + Bun 1.4.4, checksum-verified, running as the non-root user `bun`). There is no hot reload and no Vite dev server in the container (the UI is built into the image): after any code or UI change run `./scripts/restart.sh --build` (or `./scripts/build.sh && ./scripts/restart.sh`).

[↑ Back to TOC](#table-of-contents)

## Tech stack

- **Runtime:** Bun 1.4.4
- **API:** Elysia + OpenAPI (spec at `/openapi.json`, Swagger UI at `/docs`; both are served only when `IMP_API_DOCS=1`, default off in every environment)
- **DB:** PostgreSQL 18 through Bun's built-in SQL client (`src/db/client.ts`; `?` placeholders are rewritten to `$n`, sessions run at UTC), with a single hand-written baseline migration `src/db/migrations/0001_initial.sql`. PostgreSQL folds `created_at_UTC` to lowercase on disk; the client maps `_utc` keys back to `_UTC`.
- **Frontend:** React 18 + TypeScript + Tailwind, built with Vite at image build time and served by the API process; dark theme by default with a light toggle in the header (saved in `localStorage`)
- **Auth:** local email + password (argon2id via `Bun.password`), HttpOnly session cookie `imp_session` (12 h), global roles `admin | editor | viewer`, client roles `client_admin | editor | viewer` and project roles `integration_manager | editor | viewer`, granted to users or groups; temporary passwords force a change at first sign-in
- **Containers:** rootless Podman + systemd user services via Quadlet

IMP only describes integrations; it never calls the systems it documents. The only outbound calls are the optional execution adapter's read-only calls to the configured n8n targets.

[↑ Back to TOC](#table-of-contents)

## First-time setup

Prerequisites: rootless `podman` with Quadlet support and a systemd user session (`systemctl --user`).

```sh
git clone <your-fork>
cd application_integrationManagementPlatform
cp .env.example .env                    # app settings and secrets (imp-dev)
cp .env.postgres.example .env.postgres  # database secrets (imp-postgres only)
./scripts/install.sh      # build the images, install Quadlet units, daemon-reload
./scripts/start.sh        # start the pod and print the URLs
./scripts/logs.sh         # follow the imp-dev logs
```

Each container gets only its own secrets. In `.env.postgres`, set `POSTGRES_PASSWORD` (the PostgreSQL superuser; only `imp-postgres` reads this file). Set `IMP_DB_PASSWORD` (the app role, created on the first start of an empty data volume; changing it later needs an `ALTER ROLE` or `./scripts/uninstall.sh --purge`) to the same value in both files; `install.sh` and `start.sh` refuse to run if `IMP_DB_NAME`, `IMP_DB_USER` or `IMP_DB_PASSWORD` differ. In `.env`, also set `IMP_SESSION_SECRET` and `IMP_BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters). People can reach the web UI by any address of the host (for example `http://192.168.1.20:28600`): the browser talks to one origin, so nothing needs to be added to `IMP_CORS_ORIGINS` (that variable is only for other front ends calling cross-origin). Both env files stay out of git.

Optional `.env` settings added with the single-origin serving model:

- `IMP_API_DOCS=1` serves Swagger UI (`/docs`) and `/openapi.json`; default off in every environment, including production. `.env.example` sets it for development.
- `IMP_WEB_DIST` overrides the path of the built web UI. `IMP_WEB_LISTEN` is internal: `scripts/dev-entrypoint.sh` sets it so the same process also serves the app on `IMP_WEB_PORT` (28600).
- `IMP_OUTBOUND_BLOCK_PRIVATE=1` also blocks outbound calls to n8n and Git targets that resolve to loopback, RFC 1918 or IPv6 ULA addresses (link-local and cloud metadata addresses are always blocked). Leave it unset when using the bundled loopback n8n/Forgejo. Target base URLs must use https unless the host is loopback.
- `IMP_TRUSTED_PROXY=1` trusts `X-Forwarded-For` / `X-Forwarded-Proto` from a reverse proxy you control; default off (the headers are ignored).
- `IMP_LOGIN_MAX_ATTEMPTS_PER_IP` limits failed logins per IP across all emails within `IMP_LOGIN_WINDOW_MINUTES` (default 15); unset uses the built-in default. Attempts are stored in the `login_attempt` table, so limits survive restarts.
- `IMP_MANUAL_REFRESH_THROTTLE_MS` is the minimum time between manual Refresh calls to n8n (default 30000).

**Upgrading from a MariaDB install:** there is no data copy. Run `./scripts/uninstall.sh --purge`, then `./scripts/install.sh`, `./scripts/start.sh` and `./scripts/seed.sh` again (legacy MariaDB and stub units, containers and the `imp-mariadb-data` volume are removed by these scripts; the volume only with `--purge`).

`./scripts/install.sh` renders the units from `quadlet/` (replacing `@REPO_DIR@`) into `~/.config/containers/systemd/` and runs `systemctl --user daemon-reload`. It does not start anything. When `imp-dev` starts it waits for PostgreSQL, applies migrations, creates the bootstrap admin, and launches one Bun process that serves the built UI and the API.

Once it is up:

- Web UI: <http://localhost:28600>
- API: <http://localhost:28601> (the same app is also served on 28600)
- API docs (Swagger UI, only when `IMP_API_DOCS=1`, which `.env.example` sets for development): <http://localhost:28601/docs>
- Login: the `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` you set in `.env`

[↑ Back to TOC](#table-of-contents)

## Lifecycle scripts

All scripts live in [`scripts/`](scripts/), work from any directory, support `-h`/`--help`, and only call `podman` and `systemctl --user`. Shared names (pod, units, images, volumes, ports) are in `scripts/common.sh`.

| Script | Does |
|---|---|
| `install.sh [--no-build] [--with-n8n \| --without-n8n] [--with-forgejo \| --without-forgejo]` | Check prerequisites, build both images, install the Quadlet units (removing stale legacy MariaDB/stub units), `daemon-reload`. `--with-n8n` also installs the optional `imp-n8n` container (needs `.env.n8n`); `--without-n8n` removes its units and keeps its data; without either flag n8n is left as it is. `--with-forgejo` / `--without-forgejo` do the same for the optional `imp-forgejo` Git host (`--with-forgejo` creates `.env.forgejo` with random secrets if missing). The n8n and Forgejo flags can be combined. |
| `build.sh [--with-n8n] [--with-forgejo] [podman build args]` | Build `localhost/imp-dev:latest` and `localhost/imp-postgres:latest` and prune dangling labelled images. `--with-n8n` / `--with-forgejo` also pull the pinned n8n / Forgejo image (done automatically when installed). |
| `start.sh` | `systemctl --user start` the pod (and `imp-n8n` / `imp-forgejo` when installed) and print the URLs. |
| `stop.sh` | Stop the units (containers are removed; images and volumes are kept). |
| `restart.sh [--build]` | Stop, then start; `--build` rebuilds the images first. |
| `uninstall.sh [--purge] [--remove-quadlets]` | Remove containers, pod, images (base images unless still used), networks, secrets and files under `$HOME`, including legacy MariaDB/stub leftovers. The optional `imp-n8n` / `imp-forgejo` containers and their images are removed too. Volumes (and the legacy `imp-mariadb-data`), the n8n and Forgejo databases and units are kept unless the flags are given (`--purge` also drops `imp-n8n-data`, `imp-forgejo-data` with all Forgejo repositories, and the `n8n` and `forgejo` databases). Ends with a leftover check and exits non-zero if anything remains. |
| `test.sh [bun test args]` | Run the test suite against the `imp_test` database with a second API on pod-internal port 28611. |
| `logs.sh [unit\|all] [--no-follow] [journalctl args]` | `journalctl --user -o short-iso` for a unit (default `imp-dev`; also `imp-postgres`, and `imp-n8n` / `imp-forgejo` when installed). |
| `exec.sh [cmd]` | Run a command inside `imp-dev` (default `bash`), e.g. `./scripts/exec.sh bun run typecheck`. |
| `migrate.sh` | Apply DB migrations (they also run automatically when `imp-dev` starts). |
| `seed.sh` | Seed the ACME Sync sample project through the API. `--backfill` fills demo hostnames/IPs into ACME projects seeded before 0007. |
| `lock.sh [--fresh]` | Regenerate `bun.lock` in a throwaway container. |
| `n8n-admin.sh [--rotate-key] [--no-enable]` | Wire the optional bundled n8n into IMP: set up the n8n owner (`IMP_N8N_OWNER_*` in `.env.n8n`, generated if missing), create the API key (read scopes plus the workflow create, update, activate and deactivate scopes that Phase 4 deploys need) saved as `IMP_SECRET_N8N_DEV` in `.env`, restart `imp-dev` only if the key changed, create the "Bundled n8n" execution target through IMP's API as the bootstrap admin, test it and switch the execution adapter on. `--rotate-key` replaces the key (run it on an existing install after updating to Phase 4); `--no-enable` leaves the adapter switch alone. Idempotent. |
| `forgejo-admin.sh [--reset-password]` | Create the optional Forgejo's admin account from `FORGEJO_ADMIN_*` in `.env.forgejo` (idempotent), then print the URL and how to generate an access token for IMP. |

Script log timestamps are UTC (`yyyy-MM-dd HH:mm:ss`). `./dev.sh` is a compatibility wrapper (`up`, `down`, `restart`, `logs`, `exec`, `migrate`, `seed`, `test`, `lock`, `purge`) that forwards to these scripts.

[↑ Back to TOC](#table-of-contents)

## How to drive it

[↑ Back to TOC](#table-of-contents)

### From the UI

1. Sign in. You land on **Home**, a full-width dashboard: up to 10 recent projects and a getting-started checklist, side by side on wide screens. The app name in the header always links back to Home. The header also has **Projects**, **Clients**, **Admin** (platform admins only), **API docs** and **Documents**, which opens the [user guide](docs/user-guide.md) inside the app at `/documents/user-guide` (its table of contents works; links to other repo files open on GitHub).
2. **Projects** groups projects by client, with a client filter. **New project** opens its own page (`/projects/new`) → enter a name and pick a client (needs global admin or editor, plus client admin or editor on that client). Four environments (DEV/TEST/STG/PROD), a default error-handling policy and a stable ID `PROJ-NN` are created, and you become the project's integration manager.
3. Project tabs, in the order you fill them in: **Overview, Systems** (with nested Endpoints and people), **Connections, SoR, Mappings, Credentials, Firewall, Path, Functional reqs, Non-functional, Business rules, Error handling, Environments, Glossary, Flows, Completeness, RACI, People, Map, Audit** (20 tabs; risks, assumptions and open questions live on the Overview). Viewers see the data tabs read-only.
   - **Export PDF / JSON / YAML** — in the project bar, for project members (`can_export` on the project: admins, or a Product owner, Project manager or Integration developer project role): the PDF downloads the whole design as one printable PDF (`<stable_id>-design-<yyyy-MM-dd>.pdf`) built on the server from the active records, with a title page, a contents page with page numbers, one section per area (overview, people and RACI (listing every project person, also those without a RACI role), systems and endpoints, connections, credentials without secret values, mappings, SoR, flows, firewall, requirements and policies, risks, glossary), tables whose header repeats on each page, and a running header and `Page n of m` footer. JSON and YAML (`export.json`, `export.yaml`) carry the same design as a stable, id-free data model.
   - **Overview** — in-page tabs: **Description** (with client, an **Edit** button for those allowed, and the active counts at the bottom; **Edit** on the Projects list opens it in edit mode), the **Integration manager** (admins and client admins appoint or replace; any user can be appointed, including one with no sign-in or application access, and is added to the People tab), the project's **RACI**, **Project roles** (`?tab=access`: grant editor or viewer to users or groups, change and remove grants; grants inherited from the client are shown read-only; managed by the integration manager, client admins and admins) and **People roles** (`?tab=people-roles`: the integration manager adds project-specific roles for people; built-in and client roles shown read-only; not while locked). Old `/projects/<id>/access` and `/members` links open these tabs.
   - **Systems** — each system row has **Manage people**: link people from the project's People list as Manager, SME or Backup SME (any number of each), with their contact number shown.
   - Data tabs use a generic table with 100 rows per page and a "Show archived" checkbox. Lists and records never share a page: clicking a row or **Edit** opens the record on its own page (`<list>/<id>`, e.g. `/projects/2/mappings/14`) with its stable ID, the edit form and **Close**; **New** opens `<list>/new`. **Close**, **Save changes** and **Cancel** return to the list with the same page and **Show archived** setting (`?offset=N`, `?archived=1`). The same applies to Flows, Projects, Clients and Admin > Groups. Archived records are restored from the list before they can be opened.
   - Pages with several blocks (Overview, Completeness, Map, a flow's page, a client page) show one at a time behind in-page tabs; the selected tab is kept in the URL as `?tab=<key>`, so reloads, Back and shared links keep it.
   - **Completeness** — checks the design across every required field and reference and reports `complete`, `warnings` or `incomplete`, with a per-flow verdict.
   - **Map** — a relationship map of every active record in the project, drawn as a diagram grouped into People, Systems & endpoints (with SoR entries), Connections, Infrastructure (credentials, firewall rules, path intermediaries), Mappings and Flows. Checkboxes (with **Select all** / **Deselect all**) hide or show groups, and the shapes legend sits above the map. Clicking a record highlights it and the records directly linked to it, and the highlight stays while you scroll the map (hovering previews it). Ctrl+click (⌘+click) opens that record itself: its record page (`/projects/<id>/<tab>/<recordId>`; old `?open=` links redirect there), an endpoint in its system's **Manage endpoints** window, or a flow's own page. Requirements and business rules, which have no links, are listed on a separate **Unlinked** tab.
   - **Flows** — a flow's page has a **Details** tab with its edit form and a **Close** button back to the list. Flows are documentation only: IMP never runs them.
   - **Mappings** — a mapping's field rules (its row panel) can be tried out with **preview**: paste a sample source record and see the transformed result (read-only, nothing is stored; viewers may use it).
   - **Audit** — every write in this project, logged atomically with the mutation.
   - **People** — the project's People list: users added with **Add user** (pick an existing user) or **New** (an existing email reuses that user; a new person becomes a user with "Project access only" and login off). Each row shows contact details and channels; integration managers edit those for users without application access or sign-in, admins for anyone. Each row has **Manage roles** / **View roles**: give a person one or more roles from the People roles list (built-ins plus client and project additions), with optional notes.
4. **Clients** — client list and client pages, with in-page tabs: details, the client's projects (with **New project in this client**), client roles (client admin / editor / viewer) for users and groups, **People roles**, where client admins add roles for people on every project of the client.
5. **Admin** (platform admins) — **Users**: the single table of people. Create a user with email (required, unique), contact details and channels (Slack, Teams, Google Chat, Mattermost, Discord, WhatsApp, Signal, Telegram, SMS, other), a global role (admin, editor, viewer, or "Project access only") and a **Login** switch (off by default; turning it off ends the user's sessions and sign-in answers a generic 401). Every user has a password: one you enter (12-256 characters) or a random 50-character one shown once; the user must change it at first sign-in. **Reset password** generates a new 50-character one;  deactivate / restore, and an **Access** view of every grant with its source. **Groups**: create, edit (each group on its own page, `/admin/groups/<id>`, with a **Members** button), archive and manage members.
6. Click your name in the header to change your password.

See the [user guide](docs/user-guide.md) for a walkthrough.

[↑ Back to TOC](#table-of-contents)

### From the API

OpenAPI spec at `/openapi.json` (only when `IMP_API_DOCS=1`). Login via `POST /api/v1/auth/login` (sets the `imp_session` cookie); all other endpoints except `/health` expect the cookie. Unsafe methods (POST/PUT/PATCH/DELETE) need an `Origin` (or `Referer`) that is the same origin as the request or listed in `IMP_CORS_ORIGINS`; scripts that use the session cookie must send an allowed `Origin` header, while Bearer-token requests are unaffected. Lists are paged with `limit` / `offset` (default 100, max 1000). `GET /api/v1/projects/:projectId/relationship-map` returns the project's relationship map as `{nodes, edges}` (any project member; non-members get 404). `GET /api/v1/projects/:projectId/export.pdf`, `export.json` and `export.yaml` return the design as a download (project members with the export permission). See [Completeness checks, mapping preview and export](#completeness-checks-mapping-preview-and-export). See the [API reference](docs/api-reference.md).

[↑ Back to TOC](#table-of-contents)

### Seed the ACME sample project

```sh
./scripts/seed.sh
```

This logs in as the bootstrap admin and POSTs everything (3 systems, their endpoints, connections, a firewall rule, 6 people (users) with RACI, credential locations, an SoR entry, mappings and 3 flows) through the **public REST API only**, with no SQL fixtures.

ACME projects seeded before migration 0007 have no hostnames or IPs. Fill them in (only empty fields, or hosts still holding an old seed value; safe to re-run):

```sh
./scripts/seed.sh --backfill
```

[↑ Back to TOC](#table-of-contents)

## Access control: clients, groups and roles

| Scope | Role | Grants |
|---|---|---|
| Platform (global) | `admin` | Everything: users, groups, clients, all projects and grants |
| | `editor` | May create projects (where they are client admin or editor) |
| | `viewer` | No extra platform rights |
| | `none` ("Project access only") | No application access; only the client and project grants the user holds |
| Client | `client_admin` | Edit the client, grant roles in it, appoint integration managers, create projects; integration manager on every project in it |
| | `editor` / `viewer` | Editor / viewer on every project in the client |
| Project | `integration_manager` | Editor rights plus managing the project's access and locking it. Exactly one per project, always a user |
| | `editor` / `viewer` | Change design data / read-only |

A user's effective project role is the highest of their direct and group grants on the project and on its client (client admin counts as integration manager). Projects the user cannot see answer 404, actions they may not take answer 403. Every user has a password (entered, or a generated random 50-character one shown once); a generated or reset password must be changed at first sign-in before any other request works (403 `password_change_required`). A user with login off cannot sign in at all (generic 401). The UI hides controls by role, but the server enforces every rule. See the [user guide](docs/user-guide.md#11-roles-and-permissions).

An integration manager or a platform admin can **lock** a project against design edits (an admin lock can only be removed by an admin), and an approved project is locked until it is moved back to draft or in review. Access management keeps working while locked. See [Locking a project](docs/user-guide.md#131-locking-a-project).

A project can only be approved by its integration manager or an admin. Granting a project role that includes the export permission requires the integration manager (or an admin).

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

## Completeness checks, mapping preview and export

- **Completeness:** `POST /api/v1/projects/:projectId/completeness` evaluates the design (`src/validate/completeness.ts`) and returns a status `complete`, `warnings` or `incomplete`, the findings, and a per-flow `complete` flag. The UI shows it on the **Completeness** tab.
- **Mapping preview:** `POST /api/v1/mappings/:id/preview` with `{record}` applies the mapping's field rules to a sample record (`src/mapping/transform.ts`, pure). It is read-only, allowed for viewers, and limited to 64 KiB.
- **Design export:** `GET /api/v1/projects/:projectId/export.pdf`, `export.json` and `export.yaml`. JSON and YAML are the same stable, id-free model (`src/api/export/serialize.ts`). Access: admins, or a user with the Product owner, Project manager or Integration developer project role (permission flag `can_export`).

[↑ Back to TOC](#table-of-contents)

## How automated tests work

```sh
./scripts/test.sh                       # whole suite
./scripts/test.sh tests/transform.test.ts
```

`test.sh` never touches the dev database. It recreates `imp_test` inside `imp-postgres` (owned by the app role), applies the migrations to it, starts a second API inside `imp-dev` on pod-internal port 28611 with `IMP_DB_NAME=imp_test`, runs `bun test`, and stops it again (also on failure). Integration helpers refuse to reset any database whose name does not end in `_test`.

The suite has pure unit tests (mapping transforms, pagination, rendering) and integration tests that drive everything through the public REST API, including:

- **validation:** fewer than 2 systems blocks the project
- **completeness:** the checks flag missing design data
- **RACI:** a second Accountable on the same work item is rejected (409)
- **audit:** every mutation has a paired `audit_entry` row
- **genericness:** builds a brand-new project end-to-end through REST, **with zero project-specific code**
- **execution adapter:** links, sync, access rules and the on/off switch against a mock n8n served by the test process (key passed as `IMP_SECRET_N8N_TEST`)

[↑ Back to TOC](#table-of-contents)

## How secrets work

The DB stores only **where** a secret lives, not the value. For each connection / endpoint, `credential_location.store_location` is something like `env:IMP_SYS_A_API_KEY` and `env_var_name = IMP_SYS_A_API_KEY`. Names must match `^IMP_SYS_[A-Z0-9_]+$`; the API rejects anything else with 422. IMP never reads or uses the value: the record documents where the owner of the integration keeps it, and no secret value is persisted or returned by any API response. IMP's own secrets (`POSTGRES_PASSWORD`, `IMP_DB_PASSWORD`, `IMP_SESSION_SECRET`, the bootstrap admin password) live in the repo-local `.env` (gitignored). The one value IMP does read is an n8n API key for the optional execution adapter: the target stores only its variable name (`^IMP_SECRET_[A-Z0-9_]+$`), the value lives in `.env`, and it is never stored or returned.

To rotate an IMP secret: change the value in `.env` (or `.env.postgres`), then `./scripts/restart.sh` (a changed `IMP_DB_PASSWORD` also needs an `ALTER ROLE` or a fresh volume).

[↑ Back to TOC](#table-of-contents)

## Multi-environment

Each project has DEV / TEST / STG / PROD environments created with the project. Env-varying fields live in overlay tables (`connection_env_overlay`, `endpoint_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay`). Env-invariant fields (mapping rules, RACI, business rules) stay on the parent. The design is documented per environment; nothing is executed in any of them.

[↑ Back to TOC](#table-of-contents)

## Execution adapter (n8n, optional)

Off by default. A platform admin switches it on under **Admin › Settings** and adds **execution targets** (one n8n instance each, ideally one per environment) under **Admin › Execution targets**. A target stores the base URL and only the *name* of the env var with the n8n API key (`IMP_SECRET_…`, in `.env`). Integration managers then link a flow to an n8n workflow per environment on the flow's **Implementation** tab; everyone who can see the flow sees the last runs, marked "observed in n8n". IMP reads the workflows and runs (every `IMP_EXECUTION_SYNC_MINUTES`, default 15, or on **Refresh**) and changes nothing in n8n unless you deploy a workflow ([Generate and deploy](#generate-and-deploy-optional)). A newer successful run updates the flow's `verified_working_at_UTC`.

For dev and self-hosting, IMP can also run n8n in its own pod:

```sh
cp .env.n8n.example .env.n8n      # set N8N_ENCRYPTION_KEY (e.g. openssl rand -hex 32) and DB_POSTGRESDB_PASSWORD
./scripts/install.sh --with-n8n
./scripts/restart.sh
./scripts/n8n-admin.sh            # owner, API key, "Bundled n8n" target, adapter on
```

n8n (`docker.io/n8nio/n8n:2.46.5`) then runs as `imp-n8n` at <http://127.0.0.1:28604> (loopback only), with its own `n8n` database and role on `imp-postgres` and files in the `imp-n8n-data` volume. Keep `N8N_ENCRYPTION_KEY` stable and backed up. n8n is under the Sustainable Use License (fair-code); check it before shipping n8n to others. Details in the [operations guide](docs/operations.md#execution-adapter-n8n).

[↑ Back to TOC](#table-of-contents)

## Git host (Forgejo, optional)

For Phase 2 ("Version and snapshot", see [`docs/integration-adapters-design.md`](docs/integration-adapters-design.md)) IMP can keep design versions in any Git host. For dev and self-hosting it can also run its own Forgejo in the pod:

```sh
./scripts/install.sh --with-forgejo   # creates .env.forgejo with random secrets if missing
./scripts/restart.sh
./scripts/forgejo-admin.sh            # admin account from .env.forgejo, prints the token command
```

Forgejo 15 LTS (`codeberg.org/forgejo/forgejo:15.0.12-rootless`) then runs as `imp-forgejo` at <http://127.0.0.1:28605> (loopback only, HTTP Git only, no SSH, registration off), with its own `forgejo` database and role on `imp-postgres` and the repositories in the `imp-forgejo-data` volume. Put a Forgejo access token in `.env` as `IMP_SECRET_…` (e.g. `IMP_SECRET_FORGEJO_DEV`) and use the in-pod remote URL `http://127.0.0.1:28605/<owner>/<repo>.git`. Back up both the `forgejo` database and the `imp-forgejo-data` volume. Forgejo is under GPL-3.0-or-later and runs as a separate program. Details in the [operations guide](docs/operations.md#git-host-forgejo-optional).

[↑ Back to TOC](#table-of-contents)

## Drift check (optional)

When both the execution adapter and the Git target are on, IMP compares each linked n8n workflow with the project's latest design release (Phase 3): trigger type and schedule, the hosts the workflow calls, the n8n credentials it uses (documented as credential store location `n8n:<name>`) and whether the mapping target fields appear. An undocumented host or a wrong trigger is an error. Results show on the flow's and the project's **Drift** tabs and are refreshed after each sync, after each release and on **Check now**. CI pipelines run the same check with an API token (Admin › **API tokens**, shown once, stored as a hash): `POST /api/v1/ci/projects/<PROJECT>/drift/check` answers `ok: false` on drift. A Forgejo Actions example is in the [operations guide](docs/operations.md#drift-check-in-ci).

[↑ Back to TOC](#table-of-contents)

## Generate and deploy (optional)

Phase 4. With both the execution adapter and the Git target on, an integration manager can press **Generate skeleton** on an approved or locked project's flow (**Flow › Deploy**; `POST /api/v1/flows/<id>/generate`). IMP builds an inactive n8n workflow from the latest design release (trigger, HTTP nodes with the policy's retry settings, a Code node that inlines the field-rule runtime, an error workflow), pushes it to the branch `imp/<PROJECT>-<FLOW>-g<id>` of the client's repository as `projects/<PROJECT>/src/<FLOW>.json` and opens a pull request on Forgejo, GitHub or GitLab. After review and merge, **Deploy** (or `POST /api/v1/flows/<id>/deploy`) reads the merged files from Git, resolves the per-environment base URLs and creates or updates the workflow in that environment's n8n; the n8n keys never leave IMP. Anything beyond DEV needs an approved or locked project. Every attempt is listed on **Flow › Deploy** and **Project › Deployments** and audited.

CI deploys through IMP too: `POST /api/v1/ci/projects/<PROJECT>/flows/<FLOW>/deploy` with an API token of scope `deploy:write` (Admin › **API tokens**). A Forgejo Actions example is in the [operations guide](docs/operations.md#deploy-from-ci). The n8n API key needs the workflow create, update, activate and deactivate scopes; existing installs run `./scripts/n8n-admin.sh --rotate-key`. Details in the [operations guide](docs/operations.md#generate-and-deploy) and the [API reference](docs/api-reference.md#deploy).

[↑ Back to TOC](#table-of-contents)

## Where things live

- `Containerfile`, `.containerignore`, `.env.example` (copy to `.env`), `.env.postgres.example` (copy to `.env.postgres`), `dev.sh`
- `db/` — `Containerfile` (PostgreSQL 18 image) and `initdb/10-imp-role.sh` (first-init: app role and database)
- `quadlet/` — `imp-pod.pod`, `imp-postgres.container`, `imp-dev.container`, `imp-{workspace,postgres-data}.volume`
- `scripts/` — lifecycle scripts (`*.sh`) plus `migrate.ts`, `bootstrap-admin.ts`, `seed-acme.ts`, `dev-entrypoint.sh`
- `src/db/migrations/0001_initial.sql` — the single baseline schema (source of truth), with partial unique indexes for active-uniqueness and the RACI single-Accountable index
- `src/db/client.ts` — Bun SQL client (UTC session, `?` to `$n`, `_utc` to `_UTC` key mapping)
- `src/repo/withAudit.ts` — the single mutation chokepoint (audit + uniqueness errors in one transaction); `src/repo/ids.ts` — stable ID issuer (PROJ-NN, SYS-A/B/…, MAP-NN, FLOW-NN, FW-NN, …); `src/repo/scope.ts` — project scoping; `src/repo/rbac.ts` — effective-role SQL shared by authorization and `/auth/me`
- `src/api/server.ts`, `src/api/auth.ts`, `src/api/routes/*.ts` — Elysia routes, authorization, OpenAPI spec; `src/api/export/` — design export (PDF, JSON, YAML)
- `src/validate/completeness.ts` — completeness checks
- `src/mapping/` — `transform.ts` (pure field-rule transforms) and `load.ts` (mapping preview)
- `src/web/` — React app (Tailwind, built with Vite; theme tokens in `styles.css` / `tailwind.config.ts`); `src/web/access.ts` holds the UI-side role helpers, `src/web/screens/admin/` the Users and Groups pages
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
podman exec imp-postgres pg_isready -U postgres -h 127.0.0.1   # database health
./scripts/stop.sh                 # stop services
./scripts/uninstall.sh --purge --remove-quadlets   # remove everything, including data and units
systemctl --user status imp-pod-pod.service
```

More in the [operations guide](docs/operations.md).

[↑ Back to TOC](#table-of-contents)

## Security & reliability changes (2026-11-21)

- **Authorization:** non-members get 404 for a project's rows; viewers get 403 on writes; project archive/restore is admin-only. Exports need the export permission.
- **Sessions & login:** session tokens are stored as SHA-256; the session is rotated at login; login failures are rate-limited per IP + email (`IMP_LOGIN_MAX_ATTEMPTS` per 15 minutes → 429); the bootstrap admin password has no default and must be at least 12 characters.
- **Browser hardening:** unsafe requests whose `Origin` (or `Referer`) is neither same-origin nor in `IMP_CORS_ORIGINS` get 403 `origin_not_allowed`; session-cookie requests with neither header get 403 `origin_required`; `/docs` and `/openapi.json` are served only when `IMP_API_DOCS=1`.
- **Secrets:** credential env-var names are restricted to `IMP_SYS_*`.
- **API:** consistent error shape `{error, details?}` (422 for validation), `limit`/`offset` paging with stable ordering, audit scoped by project, PATCH `null` clears a field.
- **Database:** PostgreSQL 18 with a single baseline migration; UTC enforced on the server and the app role; foreign keys and indexes.
- **Containers & scripts:** Quadlet units in `quadlet/`; `Containerfile` on pinned UBI 10.3 with checksum-verified Bun 1.4.4, non-root, frozen lockfile; only 28600 (all interfaces) and 28601 (`127.0.0.1`) published; the `scripts/` lifecycle set; tests run against a separate `imp_test` database; dev container exits non-zero if any child process dies.
- **UI:** login form no longer prefilled and returns to the requested page; any 401 redirects to login; dark/light theme toggle; license footer; paging; "Show archived" filters.

[↑ Back to TOC](#table-of-contents)

## Design decisions

- One Bun process in the single `imp-dev` container serves the built UI and the API on the same origin (no Vite dev server, no proxy). A production split means separate API and web units in the same pod (see the [operations guide](docs/operations.md#production-split)).
- IMP is a design platform, not an executor. Running integrations is left to whatever runs them; the optional n8n adapter only links and observes (Phase 1), the optional Git target only commits and tags design releases (Phase 2), the drift check only compares the two (Phase 3), and generate and deploy (Phase 4) delivers a reviewed workflow skeleton through Git and deploys it to n8n only through IMP; see [`docs/integration-adapters-design.md`](docs/integration-adapters-design.md).
- The database is PostgreSQL 18 for everything. There is no data copy from older MariaDB installs: purge and re-seed.
- The v1 secret handling is name-only: the DB records which environment variable documents a secret, never the value.
- The outbox/broker, scheduler and reconciliation of the former engine were removed together with it.

[↑ Back to TOC](#table-of-contents)

## Notes

This is a single, runnable build of the platform — not a sample integration. Documenting a real integration is a config-only exercise: create a project, add the relevant systems and endpoints, link them with connections and mappings, attach the responsible people, check completeness, and export the design.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
