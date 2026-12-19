# Architecture

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This is the technical map of IMP: what runs where, how the pieces fit together, and why the structure looks the way it does. IMP is a standalone integration **design and documentation** platform. It records how systems should be integrated; it never connects to those systems or moves data.

## Table of Contents

- [A design platform, not a runtime](#a-design-platform-not-a-runtime)
- [Container topology](#container-topology)
  - [Quadlet units](#quadlet-units)
  - [Why rootless Podman + Quadlet](#why-rootless-podman--quadlet)
- [The application container (`imp-dev`)](#the-application-container-imp-dev)
  - [Production split](#production-split)
- [Logical layers](#logical-layers)
  - [Web](#web)
  - [API](#api)
  - [Authorization (roles and grants)](#authorization-roles-and-grants)
  - [Repo (the mutation chokepoint)](#repo-the-mutation-chokepoint)
  - [Mapping transform](#mapping-transform)
  - [Completeness check](#completeness-check)
  - [Design export](#design-export)
  - [DB](#db)
- [Cross-cutting non-functional decisions](#cross-cutting-non-functional-decisions)
  - [Sessions in a table](#sessions-in-a-table)
  - [Migrations (one baseline)](#migrations-one-baseline)
  - [No-DELETE invariant](#no-delete-invariant)
  - [Credentials are names only](#credentials-are-names-only)
- [Where things live (file map)](#where-things-live-file-map)
- [License](#license)

## A design platform, not a runtime

IMP holds the **design** of an integration programme and nothing else. Every entity in the data model lives in PostgreSQL: project, environment, user (people), system, endpoint, connection, mapping, field rule, flow, RACI, firewall rule, credential location, requirements, and so on. The web UI edits it and the REST API gives programs access to it.

What IMP does with that design:

- Checks it for **completeness** (what is still missing or inconsistent) and shows the result per project and per flow.
- **Previews** a mapping: a sample source record goes through the mapping's field rules and the result is shown. Nothing is sent anywhere.
- **Exports** it as a PDF, JSON or YAML document.
- Keeps an **audit log** of every change.

What IMP does not do: it has no engine, worker, job queue, webhook receiver, run history, dead-letter handling or reconciliation, and no mock systems. Fields such as `trigger_cron`, `idempotency_key_jsonpath`, `version_jsonpath`, `webhook_secret_env_var` and the error-handling policy are **documentation**: they describe how the real integration is meant to behave. Credential `env_var_name` values are names written down for the people who will build the integration; IMP never reads those variables.

[↑ Back to TOC](#table-of-contents)

## Container topology

Every container runs inside one rootless **Podman pod**, managed as systemd user services through Quadlet. The pod shares one network namespace and one lifecycle.

```mermaid
graph TB
  subgraph host["Host (user session, rootless Podman)"]
    subgraph pod["imp-pod (Podman pod)"]
      pg["imp-postgres<br/>localhost/imp-postgres:latest (PostgreSQL 18)<br/>pod-internal :5432, UTC"]
      dev["imp-dev<br/>localhost/imp-dev:latest<br/>one Bun process<br/>built UI + API on :28600 and :28601"]
    end
    workspaceVol[("imp-workspace<br/>named volume")]
    pgVol[("imp-postgres-data<br/>named volume")]
    envFile[".env (repo-local)"]
  end
  browser["Browser at host:28600"] --> dev
  apiClient["API client at 127.0.0.1:28601"] --> dev
  dev --> pg
  dev --- workspaceVol
  pg --- pgVol
  dev -. EnvironmentFile .-> envFile
  pg -. EnvironmentFile .-> envFile
```

The pod publishes two ports, and both are served by the same Bun process (`src/api/server.ts`), which delivers the built web UI and the API. The browser talks to one origin; there is no Vite dev server and no proxy in the container:

- `0.0.0.0:28600` (`IMP_WEB_PORT`): the app, reachable from the network. Any address people use (for example `http://192.168.1.20:28600`) is same-origin, so it needs no entry in `IMP_CORS_ORIGINS`
- `127.0.0.1:28601` (`IMP_API_PORT`): the same app, loopback only

PostgreSQL on 5432 stays **inside the pod** and is never published. `imp-dev` reaches it over `127.0.0.1:5432`.

[↑ Back to TOC](#table-of-contents)

### Quadlet units

The unit files live in `quadlet/` in the repo. `./scripts/install.sh` copies them into `~/.config/containers/systemd/`, replaces `@REPO_DIR@` with the absolute path of the checkout, and runs `systemctl --user daemon-reload`.

| File | Type | What it defines |
|---|---|---|
| `imp-pod.pod` | Pod | The pod. Publishes `0.0.0.0:28600` and `127.0.0.1:28601`, labelled `io.imp.project=imp` |
| `imp-postgres.container` | Container | PostgreSQL 18 from `localhost/imp-postgres:latest` (the official image plus the first-init script in `db/`), started with `-c timezone=UTC -c log_timezone=UTC`. Data volume at `/var/lib/postgresql`. Health check: `pg_isready` |
| `imp-dev.container` | Container | The application container (one Bun process serving the built UI and the API) from `localhost/imp-dev:latest`. Starts after PostgreSQL |
| `imp-workspace.volume` | Volume | Named volume mounted at `/workspace-state` in `imp-dev` |
| `imp-postgres-data.volume` | Volume | Named volume for the PostgreSQL data directory |

Both containers read the **repo-local** `.env` via `EnvironmentFile=@REPO_DIR@/.env`; there is no env file on the host outside the repo.

[↑ Back to TOC](#table-of-contents)

### Why rootless Podman + Quadlet

- **No daemon, no root.** Containers run under the invoking user's UID, isolated by user namespaces, and all Podman storage stays under `$HOME`.
- **systemd user services.** You get standard logs (`journalctl --user -u imp-dev.service`), restart policies (`Restart=on-failure`) and dependency ordering (`After=`, `Requires=`).
- **No bind mounts.** The `Containerfile` `COPY`s the source into the image at build time, so a container runs exactly the code its image was built from. There is **no hot reload**. To pick up a change, rebuild and restart with `./scripts/build.sh && ./scripts/restart.sh`, or in one step with `./scripts/restart.sh --build` (see [`operations.md`](./operations.md#dev-loop)). State that must survive a restart lives in named volumes (`imp-workspace`, `imp-postgres-data`).

[↑ Back to TOC](#table-of-contents)

## The application container (`imp-dev`)

The image is built from `Containerfile`:

- UBI 10 minimal base with a pinned Bun 1.4.4. The downloaded Bun is checked against its `SHASUMS256.txt`.
- Runs as the non-root user `bun` (UID 10001).
- Installs dependencies with `bun install --frozen-lockfile` against `bun.lock`.
- Copies `src/`, `scripts/` and `tests/` into the image and builds the web UI at image build time (`bun x vite build --config src/web/vite.config.ts`, output `src/web/dist`; `IMP_WEB_DIST` overrides the path).

Before anything starts, `scripts/dev-entrypoint.sh`:

1. Waits up to about 120 s until PostgreSQL answers an authenticated query as the app role.
2. Runs `scripts/migrate.ts`, which applies any pending SQL migrations from `src/db/migrations/`.
3. Runs `scripts/bootstrap-admin.ts`. It's idempotent: it creates the admin user only if no user with that email exists.

It then starts one long-running process: the **Bun server** (`src/api/server.ts`), started with `IMP_WEB_LISTEN=1`. It listens on `IMP_API_PORT` (28601, published on `127.0.0.1` only) and, because of that flag, also on `IMP_WEB_PORT` (28600, published on `0.0.0.0`). Both ports serve the same app: the built web UI and the API.

Static serving rules:

- Only `GET` and `HEAD`. `/assets/*` gets `Cache-Control: public, max-age=31536000, immutable`; `index.html` and other files get `no-cache`.
- An unknown non-API path requested with `Accept: text/html` gets `index.html` (SPA fallback). An unknown `/api` path keeps the JSON `404`.
- Paths with dot segments or dot files, NUL bytes or backslashes are refused.
- HTML responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY` and the CSP `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`.

If the process exits, the entrypoint exits non-zero, so systemd restarts the container. `SIGTERM` and `SIGINT` are forwarded to it. The second API instance started by `scripts/test.sh` (port 28611) does not set `IMP_WEB_LISTEN`, so it binds only 28611 (and still serves the built UI there).

[↑ Back to TOC](#table-of-contents)

### Production split

The dev container already serves the built UI and the API from one process. A production deployment may still split them: the API and a static copy of the web UI as separate units from the same image, plus a one-shot migration unit that the API depends on. They share the same pod, `.env` and database. See [`operations.md`](./operations.md#production-split) for the concrete unit files.

[↑ Back to TOC](#table-of-contents)

## Logical layers

Inside the application container, the code is split into layers:

```mermaid
graph LR
  subgraph web["Web (React + Tailwind, built with Vite)"]
    pages["Screens<br/>ProjectList, ProjectShell, ProjectOverview,<br/>EntityScreen, Flows, FlowDetail, Completeness,<br/>RelationshipMap, Raci, Audit, Admin, Login"]
    comps["Components<br/>EntityTable, EntityForm, DateTimeInput,<br/>Modal, Pager, ThemeToggle, Footer, ui"]
  end
  subgraph api["API (Elysia, optional Swagger)"]
    routes["Routes /api/v1/*<br/>24 modules in src/api/routes/"]
    authplugin["authPlugin<br/>imp_session cookie to Actor"]
    authz["auth.ts<br/>requireProjectRole, authorizeRow"]
  end
  subgraph repo["Repo (mutation chokepoint)"]
    withAudit["withAudit.ts<br/>tx + audit_entry"]
    ids["ids.ts<br/>stable ID issuer"]
  end
  subgraph design["Design services"]
    transform["mapping/transform.ts<br/>field-rule DSL (pure)"]
    mload["mapping/load.ts<br/>buildTransformForMapping"]
    complete["validate/completeness.ts<br/>completeness check"]
    export["api/export/<br/>load, model, render, serialize"]
  end
  db[("PostgreSQL 18<br/>archive-only, partial unique indexes,<br/>generated stable_id_dotted")]

  comps --> pages
  pages --> routes
  pages -. imports .-> transform
  routes --> authplugin
  routes --> authz
  routes --> repo
  routes --> mload
  routes --> complete
  routes --> export
  mload --> transform
  mload --> db
  complete --> db
  export --> db
  repo --> db
```

[↑ Back to TOC](#table-of-contents)

### Web

`src/web/` is a React + TypeScript + Tailwind app, built with Vite at image build time and served as static files by the API process. The Vite dev server config remains only as an optional local aid (it binds `127.0.0.1`, and its `fs.allow` is limited to `src/web`, `docs/user-guide.md` and `node_modules`). Links built from server data are rendered only when they are `http` or `https` (`src/web/safeHref.ts`).

**Theme.** The design tokens are CSS variables in `src/web/styles.css`: `--bg`, `--surface`, `--elevated`, `--border`, `--fg`, `--accent`, `--accent-hover`, `--accent-fg`, `--success`, `--warning`, `--danger`, `--danger-hover`, `--archived`, `--backdrop`.
- Dark is the default (`:root, [data-theme="dark"]`); light is `[data-theme="light"]`.
- `tailwind.config.ts` maps the variables to utility colours (`bg-surface`, `text-foreground`, `border-border`, `bg-accent`, …).
- `ThemeToggle` in the header switches the theme and saves the choice in `localStorage`. A small inline script in `index.html` applies it before the first paint.

**Screens.** Routes are defined in `src/web/main.tsx`. Screens are generic where possible:
- `EntityScreen` is a single screen that serves many entity types, configured from `src/web/entitySchemas.ts`. The config lists fields, FK pickers (`fk.ts`) and columns, and the screen renders the paged list (`usePagedList.ts`, `Pager`), create and edit modals, and archive/restore controls. `EntityForm` and `EntityTable` are the components it's built from.
- Flows (`Flows.tsx`, `FlowDetail.tsx`), Completeness, the relationship map, RACI, Audit, access management, the admin area and the project overview each have their own screen.
- The field-rule panel imports `KNOWN_TRANSFORMS` from `src/mapping/transform.ts`, the same module the API uses, so the operator list cannot drift.

Timestamps arrive from the API in UTC. The UI shows them in the viewer's local time as `yyyy-MM-dd HH:mm:ss`, and `DateTimeInput` converts what the user enters back to UTC.

[↑ Back to TOC](#table-of-contents)

### API

`src/api/server.ts` is a single Elysia app. In outline:

```ts
new Elysia()
  .use(cors({ origin: (req) => allowed(req.headers.get("origin")), credentials: true }))
  .onRequest(/* unless IMP_API_DOCS=1: 404 for /docs, /docs/*, /openapi.json */)
  .onRequest(/* unsafe method + foreign Origin → 403 origin_not_allowed; no Origin/Referer + session cookie → 403 origin_required */)
  .use(swagger({ path: "/docs", documentation: { tags: [...] } }))
  .onRequest(/* GET/HEAD static files from the built UI, SPA fallback */)
  .onError(/* HttpError → status; VALIDATION → 422; PARSE → 400; NOT_FOUND → 404; else 500 */)
  .get("/health", () => ({ ok: true }))
  .get("/openapi.json", ...)
  .group("/api/v1", (g) => g
    .use(authRoutes)        // login / logout / me
    .use(authPlugin())      // everything below needs a session
    .use(projectRoutes)
    /* ...one .use() per route module... */
  )
  .listen({ port: 28601 }); // plus IMP_WEB_PORT when IMP_WEB_LISTEN=1
```

- **CORS and Origin check.** `IMP_CORS_ORIGINS` is an allow-list for other front ends calling cross-origin. For `POST`, `PUT`, `PATCH` and `DELETE`, the `Origin` (or, if missing, the origin of `Referer`) must be on that list or equal the host the request was sent to (same-origin), otherwise `403 origin_not_allowed`. With neither header, a request carrying the `imp_session` cookie gets `403 origin_required` (even with an `Authorization` header); Bearer-token requests without the cookie are unaffected. The origin of `IMP_PUBLIC_API_BASE_URL` is always on the allow-list.
- **Swagger UI and the OpenAPI JSON** are served only when `IMP_API_DOCS=1` (default off in every environment, including production); otherwise they return `404`.
- **Sessions.** The session cookie is `imp_session`: HttpOnly, `SameSite=Lax`, `Secure` in production or over HTTPS, 12-hour TTL. Login is rate-limited per IP + email (`IMP_LOGIN_MAX_ATTEMPTS`, default 10 per 15 minutes) and per IP across all emails (`IMP_LOGIN_MAX_ATTEMPTS_PER_IP`); failures on one account from all IPs only add a delay (up to 3 s), so nobody can lock another user out; attempts are stored in the `login_attempt` table, so limits survive restarts.
- **Errors.** Anything thrown that extends `HttpError` (`src/shared/errors.ts`) becomes `{ error, details? }` with that error's status. Anything else becomes a generic `500` and is logged on the server only.

The complete contract is in [`api-reference.md`](./api-reference.md).

[↑ Back to TOC](#table-of-contents)

### Authorization (roles and grants)

`authPlugin()` reads `imp_session` and calls `loadActor()` in `src/auth/sessions.ts`, which attaches an `Actor` (global role `admin`/`editor`/`viewer`) to the request. Per-project and per-client access comes from `role_assignment` grants (users and groups, at client or project scope); `src/repo/rbac.ts` holds the single definition of the effective role, and `src/api/auth.ts` applies it:

- `requireProjectRole(actor, projectId, ...)` (and the `requireProjectRead` / `requireProjectWrite` / `requireProjectManage` shortcuts) is used on routes scoped to a project.
  - Global admins and internal system actors always count as integration managers.
  - Everyone else needs an applying grant.
- `authorizeRow(table, id, mode)` is used on routes addressed by a child row id (e.g. `/flows/:id`). It looks up the row's project and applies the same check.
- `visibleProjectsFilter` limits `GET /projects` to the projects the caller can see.
- `requireProjectExport` gates the design export: read access plus global admin, or the Product owner, Project manager or Integration developer role on the project.

A non-member gets `404`, the same as for a row that doesn't exist, so the API doesn't reveal which projects exist. A member with too low a role gets `403`. Some actions also have global-role rules:
- Creating a project needs global `admin`/`editor`.
- Archiving or restoring a project needs global `admin`.

The effective-role rules are described in [`data-model.md`](./data-model.md).

[↑ Back to TOC](#table-of-contents)

### Repo (the mutation chokepoint)

Every write goes through `withAudit` in `src/repo/withAudit.ts`. In **one transaction** it:

1. Loads the row's *before* state (when a table and entity id are given).
2. Runs the caller's mutation.
3. Loads the *after* state.
4. Inserts an `audit_entry` row with `project_id`, `actor_user_id`, `actor_label`, `entity_type`, `entity_id`, `action`, `before_json`, `after_json` and `request_id`.
5. Commits.

Driver errors are translated before they reach the client, using the PostgreSQL SQLSTATE:
- A unique violation (`23505`) becomes `409 uniqueness_violation`. This is how rules like exactly one Accountable and one active SoR per entity show up in the API.
- Data errors (bad value, value too long, check or foreign-key violation, …) become `422`.

`src/repo/ids.ts` is the only place stable IDs are issued. It locks the counter row in `id_sequence` with `SELECT ... FOR UPDATE` inside the create transaction, so concurrent creates can't collide.

[↑ Back to TOC](#table-of-contents)

### Mapping transform

`src/mapping/transform.ts` is the field-rule DSL. It is **pure**: no database or server-only imports, so the web app imports it too (for `KNOWN_TRANSFORMS`). `src/mapping/load.ts` provides `buildTransformForMapping(mappingId)`, which reads a mapping and its active field rules and compiles them.

The only caller is the mapping preview, `POST /api/v1/mappings/:id/preview`. It is read-only (no audit row, so it also works on a locked project), takes a sample record of at most 64 KiB and answers with the transformed record or the field errors. The operators are described in [`concepts.md`](./concepts.md#the-transform-dsl).

[↑ Back to TOC](#table-of-contents)

### Completeness check

`src/validate/completeness.ts` reads the design of one project and lists what is missing or inconsistent. It only looks at active rows, never calls a designed system, never resolves a secret and never reads `process.env`. `POST /api/v1/projects/:projectId/completeness` runs it for any project member. The rules and the report shape are in [`concepts.md`](./concepts.md#the-completeness-check).

[↑ Back to TOC](#table-of-contents)

### Design export

`src/api/export/` builds the downloadable design document from the current, active records:

| File | Role |
|---|---|
| `load.ts` | `loadDesign(projectId)`: plain data from the database |
| `model.ts` | `buildDocument(design)`: a flat list of blocks for the PDF |
| `paginate.ts`, `render.ts` | Measure, paginate and draw the PDF |
| `serialize.ts` | `serializeDesign(design)`: the stable, id-free JSON/YAML model (`formatVersion` 1) |

The routes are `GET /api/v1/projects/:projectId/export.pdf`, `export.json` and `export.yaml`. The JSON and YAML models contain **no numeric database ids**: references use stable IDs (`SYS-A`, `SYS-A.E1`, `CONN-01`, `MAP-01`, `FLOW-01`, …), environments are referenced by code and people (users) by a unique `ref`. Children are nested under their parent, keys and rows have a fixed order so two exports diff cleanly, and timestamps are ISO 8601 UTC with `Z`. Archived records are left out.

[↑ Back to TOC](#table-of-contents)

### DB

**Server.** PostgreSQL 18, started with `-c timezone=UTC -c log_timezone=UTC`. Every timestamp column is named `*_UTC`, is a `timestamptz` and holds UTC.

**Client.** `src/db/client.ts` wraps Bun's built-in SQL client (`SQL` from `bun`) behind a small interface (`query`, `exec`, `insertReturningId`, `transaction`). All queries are hand-written, parameterised SQL with `?` placeholders that the client rewrites to `$1..$n`. PostgreSQL folds unquoted identifiers to lower case, so `created_at_UTC` is physically `created_at_utc`; the client renames result keys ending in `_utc` back to `_UTC`, so API and audit JSON keep their documented names. There is no ORM and no TypeScript schema mirror.

**Schema.** It's defined only by the SQL migration in `src/db/migrations/`. Partial unique indexes (`WHERE archived_at_UTC IS NULL`) enforce uniqueness among active rows. See [`data-model.md`](./data-model.md) for the table reference.

[↑ Back to TOC](#table-of-contents)

## Cross-cutting non-functional decisions

These small structural choices shape the whole system. They're written down so a developer picking up the codebase doesn't have to work them out again.

[↑ Back to TOC](#table-of-contents)

### Sessions in a table

`app_session` stores `sha256(token)`, never the token itself, together with `expires_at_UTC` (12 h) and `revoked_at_UTC`. `loadActor()` joins `app_session` with `app_user` and checks both. Revocation is real: logout sets `revoked_at_UTC`, and login revokes any session the client presented. Login and logout are audited. Every hour the API deletes sessions that expired or were revoked more than 7 days earlier.

[↑ Back to TOC](#table-of-contents)

### Migrations (one baseline)

The schema is a **single baseline migration**, `src/db/migrations/0001_initial.sql`. It holds the final design-data schema without any runtime tables.

The migrator (`scripts/migrate.ts`) is deliberately simple:
- It creates `schema_migrations` if missing, applies the files in sorted order and records each one. Files already recorded are skipped.
- Each file runs inside a transaction. If it fails, the transaction rolls back, nothing is recorded and the migrator exits non-zero.

Never edit a migration that has shipped; add the next `000N_*.sql` instead. See [`development.md`](./development.md).

[↑ Back to TOC](#table-of-contents)

### No-DELETE invariant

Domain data is never deleted. Every "remove" is `UPDATE ... SET archived_at_UTC = now()`, and the API has no `DELETE` verb. Uniqueness among live rows uses partial unique indexes (`WHERE archived_at_UTC IS NULL`), so an archived row doesn't block a new one.

The only `DELETE` in the code base is the hourly cleanup of old `app_session` rows (`src/auth/sessions.ts`), and sessions aren't domain data. See [`concepts.md`](./concepts.md#archive-only-lifecycle).

[↑ Back to TOC](#table-of-contents)

### Credentials are names only

A credential location stores where a secret lives and the **name** of an environment variable (it must match `^IMP_SYS_[A-Z0-9_]+$`). IMP never reads that variable and no table holds a secret value. The name is documentation for the team that builds the integration, and the completeness check verifies that it is documented and well formed.

[↑ Back to TOC](#table-of-contents)

## Where things live (file map)

```
.containerignore
.env.example                           # copy to .env (repo-local, git-ignored)
Containerfile                          # the image: UBI 10 minimal + pinned Bun, COPY src
bun.lock                               # frozen lockfile used in the image build
db/                                    # PostgreSQL image: Containerfile + first-init script
quadlet/                               # Quadlet units, installed by scripts/install.sh
  imp-pod.pod
  imp-postgres.container
  imp-dev.container
  imp-workspace.volume
  imp-postgres-data.volume
scripts/
  common.sh                            # shared names (pod, units, images, volumes, ports)
  install.sh  build.sh  start.sh  stop.sh  restart.sh  uninstall.sh
  exec.sh  logs.sh  migrate.sh  seed.sh  test.sh  lock.sh
  dev-entrypoint.sh                    # in-container: wait for DB, migrate, bootstrap, start api + web
  migrate.ts                           # in-container migrator
  bootstrap-admin.ts                   # in-container admin bootstrap
  seed-acme.ts                         # POSTs the ACME sample through the REST API
src/
  api/
    server.ts                          # Elysia app, CORS, Origin check, Swagger, static UI, error mapping
    auth.ts                            # authPlugin, project-role checks
    crud.ts                            # generic CRUD, overlays, link/unlink
    pagination.ts                      # limit/offset parsing
    routes/                            # 24 route modules
    export/                            # design export: load, model, paginate, render, serialize
  auth/
    passwords.ts                       # argon2id via Bun.password
    sessions.ts                        # hashed-token sessions, 12 h TTL
  db/
    client.ts                          # Bun SQL client wrapper, ?-to-$n rewrite, _UTC key mapping
    migrations/                        # 0001_initial.sql (baseline)
  mapping/
    transform.ts                       # pure transform DSL, KNOWN_TRANSFORMS (shared with the web app)
    load.ts                            # buildTransformForMapping
  repo/
    context.ts  ids.ts  platformSettings.ts  projectRoles.ts
    raci.ts  rbac.ts  scope.ts  users.ts
    withAudit.ts                       # the mutation chokepoint
  seed/
    client.ts                          # ImpClient used by scripts/seed-acme.ts
  shared/                              # enums.ts, errors.ts, log.ts, net.ts
  validate/
    completeness.ts                    # the completeness check
  web/                                 # React app (built with Vite) (screens/, components/, styles.css, main.tsx)
tests/                                 # bun:test suite (run with ./scripts/test.sh)
```

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
