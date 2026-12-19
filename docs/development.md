# Development

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document is for the engineer extending IMP — adding entities, transform operators, schema changes, or just understanding the local dev loop. Read [`architecture.md`](architecture.md) first if you haven't; it has the layered map this doc references.

## Table of Contents

- [Repo layout](#repo-layout)
- [Workflow](#workflow)
  - [Bun, inside the container only](#bun-inside-the-container-only)
  - [Run commands inside the container, not on the host](#run-commands-inside-the-container-not-on-the-host)
  - [The dev loop](#the-dev-loop)
  - [Tests](#tests)
  - [Typecheck](#typecheck)
  - [Add a dependency](#add-a-dependency)
- [Schema changes](#schema-changes)
  - [The migrator](#the-migrator)
  - [Patterns to follow](#patterns-to-follow)
- [Adding a new entity](#adding-a-new-entity)
- [Adding a transform operator](#adding-a-transform-operator)
- [Frontend conventions](#frontend-conventions)
  - [Theme: dark by default, light toggle](#theme-dark-by-default-light-toggle)
  - [Date and time inputs](#date-and-time-inputs)
  - [Entity screens](#entity-screens)
  - [API client](#api-client)
- [Code style](#code-style)
- [Common workflows](#common-workflows)
  - ["I want to add field X to the Customer mapping in the seed"](#i-want-to-add-field-x-to-the-customer-mapping-in-the-seed)
  - ["The build is wedged after a Bun update"](#the-build-is-wedged-after-a-bun-update)
  - ["I changed an enum in src/shared/enums.ts"](#i-changed-an-enum-in-srcsharedenumsts)
  - ["I want a new error class"](#i-want-a-new-error-class)
- [What you should NOT do](#what-you-should-not-do)
- [License](#license)

## Repo layout

```
.
├── .containerignore
├── .env / .env.example                 # app env file for imp-dev (.env is gitignored)
├── .env.postgres / .env.postgres.example # imp-postgres env file (gitignored)
├── Containerfile                       # dev image: UBI 10.3 minimal + Bun 1.4.4, COPY src
├── LICENSE
├── README.md                           # front door + lifecycle scripts
├── bun.lock                            # text lockfile (installed with --frozen-lockfile)
├── bunfig.toml                         # bun config (test preload)
├── db/
│   ├── Containerfile                   # imp-postgres image: postgres:18.7 + first-init script
│   └── initdb/10-imp-role.sh           # creates the app role and database on an empty volume
├── dev.sh                              # compatibility wrapper around scripts/*.sh
├── docs/                               # the long-form docs (this directory)
├── package.json                        # bun scripts + dependency list
├── quadlet/                            # Quadlet units, rendered into ~/.config/containers/systemd/
├── scripts/
│   ├── common.sh                       # shared names (pod, units, image, volumes, ports)
│   ├── install.sh build.sh start.sh stop.sh restart.sh uninstall.sh
│   ├── test.sh logs.sh exec.sh migrate.sh seed.sh lock.sh
│   ├── bootstrap-admin.ts              # idempotent first-admin creator
│   ├── dev-entrypoint.sh               # in-container entrypoint (wait for DB, migrate, bootstrap, serve the built UI + API)
│   ├── migrate.ts                      # tracked migration runner
│   └── seed-acme.ts                    # POSTs ACME via REST
├── src/
│   ├── api/                            # Elysia server, auth helpers, pagination, route modules
│   │   └── export/                     # design export: load, model, render (PDF), serialize (JSON/YAML)
│   ├── auth/                           # passwords + sessions
│   ├── db/                             # Bun SQL client + migrations/ (0001_initial.sql)
│   ├── mapping/                        # transform.ts (pure field-rule transforms) + load.ts (mapping preview)
│   ├── repo/                           # withAudit, ids, raci, context, scope
│   ├── seed/                           # ImpClient (used by scripts/seed-acme.ts)
│   ├── shared/                         # enums, errors, log
│   ├── validate/                       # completeness.ts (design completeness checks)
│   └── web/                            # React + Tailwind UI (built with Vite at image build time)
├── tests/
│   ├── helpers.ts                      # login, project setup, *_test DB guard and reset
│   ├── setup.ts                        # preload (DB-free; warns on a non-test DB name)
│   └── *.test.ts                       # unit tests + integration tests through REST
├── tsconfig.json / tsconfig.base.json
```

[↑ Back to TOC](#table-of-contents)

## Workflow

[↑ Back to TOC](#table-of-contents)

### Bun, inside the container only

`bun install`, `bun run` and `bun test` run inside the `imp-dev` container, never on the host. The image installs a pinned Bun 1.4.4 (checked against the release `SHASUMS256`) and runs as the non-root user `bun`. There is no Node in the image.

[↑ Back to TOC](#table-of-contents)

### Run commands inside the container, not on the host

```sh
./scripts/exec.sh bun run typecheck            # tsc --noEmit
./scripts/test.sh                              # the whole suite, against imp_test
./scripts/test.sh tests/transform.test.ts      # one file
./scripts/exec.sh                              # interactive bash shell
```

The host needs only `podman` (rootless, with Quadlet), a systemd user session, `git`, and a POSIX shell. Do every build, install, dependency fetch, run and test inside containers; nothing from the repo is installed on the host.

[↑ Back to TOC](#table-of-contents)

### The dev loop

The source is `COPY`'d into the image at build time (no bind mounts), so there is **no hot reload**, including for frontend files: the UI is built into the image and served by the same Bun process as the API (no Vite dev server, no proxy in the container). To iterate:

1. Edit the file in your working copy.
2. `./scripts/restart.sh --build` (or `./scripts/build.sh && ./scripts/restart.sh`) — rebuilds `localhost/imp-dev:latest` and restarts the units.
3. Open <http://localhost:28600> (the UI and API are the same origin). The new code is running; the DB volume and the workspace volume are unchanged.

Set `IMP_API_DOCS=1` in `.env` (it is on in `.env.example`) to get Swagger UI at `/docs` and the spec at `/openapi.json`; with it unset, both return 404 in every environment. The Vite dev server config in `src/web/vite.config.ts` remains only as an optional local aid (it binds `127.0.0.1`, and `fs.allow` is limited to `src/web`, `docs/user-guide.md` and `node_modules`).

Rebuilds are quick because the dependency layer (`package.json`, `bunfig.toml`, `bun.lock` → `bun install --frozen-lockfile`) is cached and only the source `COPY` layers change.

[↑ Back to TOC](#table-of-contents)

### Tests

```sh
./scripts/test.sh          # bun test, all files, against the imp_test database
```

`scripts/test.sh` recreates `imp_test` (from `IMP_TEST_DB_NAME`; the name must end in `_test`) as the `postgres` superuser inside `imp-postgres`, owned by the app role, applies the migrations, starts a second API inside `imp-dev` on pod-internal port 28611 with `IMP_DB_NAME=imp_test`, runs `bun test`, and stops it again (also on failure or Ctrl-C). The dev database is never touched.

- `tests/setup.ts` is the preload. It stays DB-free so pure unit tests run without a database; it only warns when `IMP_DB_NAME` is not a `*_test` database.
- `tests/helpers.ts` provides login, project setup, and the reset helper, which refuses to run unless connected to a `*_test` database.
- `tests/web-serving.test.ts` covers static serving of the built UI (cache headers, SPA fallback, path traversal refusal) and the CSRF Origin check (`origin_not_allowed`, `origin_required`).
- `tests/safe-href.test.ts` covers the client URL allow-list (`src/web/safeHref.ts`): only `http`/`https` links from server data are rendered as links.
- Unit tests cover the transform DSL, pagination and rendering; authorization tests cover project membership and roles.
- Integration tests drive entire flows through REST and assert DB state: completeness checks, mapping preview, design export, RACI (a second Accountable is rejected with 409), atomic audit rows, and **genericness** — a brand-new project with 3 systems and a flow built only through REST. If that test fails, the platform is no longer generic.

[↑ Back to TOC](#table-of-contents)

### Typecheck

```sh
./scripts/exec.sh bun run typecheck
```

This is `tsc --noEmit`. The project is strict — any TS error fails the typecheck.

[↑ Back to TOC](#table-of-contents)

### Add a dependency

```sh
# 1. edit package.json (add the dependency and version)
./scripts/lock.sh            # regenerate bun.lock in a throwaway container
git add package.json bun.lock
./scripts/restart.sh --build
```

`bun.lock` is Bun's text lockfile; the image installs with `--frozen-lockfile`, so a stale lockfile fails the build. `./scripts/lock.sh --fresh` regenerates it from scratch. Default to Bun-native libraries; avoid Node-only native modules.

[↑ Back to TOC](#table-of-contents)

## Schema changes

The schema lives in `src/db/migrations/` as hand-written PostgreSQL SQL: a single fresh baseline, `0001_initial.sql` (the table reference is in [data-model.md](./data-model.md#schema-source-and-migrations)). New changes go into the next number (`0002_<name>.sql`), and so on. These files are the only source of truth for the schema (there is no ORM schema to keep in sync). Installs made with the old MariaDB schema are not migrated: run `./scripts/uninstall.sh --purge`, reinstall and re-seed.

The database client is Bun's built-in SQL (`src/db/client.ts`). Write `?` placeholders; the client rewrites them to `$1…$n`. PostgreSQL folds unquoted identifiers to lowercase, so `created_at_UTC` is stored as `created_at_utc`; the client maps result keys ending in `_utc` back to `_UTC`, so application code always sees `_UTC`.

[↑ Back to TOC](#table-of-contents)

### The migrator

`scripts/migrate.ts` (run by `./scripts/migrate.sh`, and automatically when `imp-dev` starts):

- Connects through Bun SQL with the session time zone `UTC`.
- Creates `schema_migrations(name, applied_at_UTC)` if absent.
- Reads `src/db/migrations/*.sql` in name order and skips files already recorded.
- Runs each file and its `schema_migrations` row in **one transaction**: PostgreSQL DDL is transactional, so a failed migration leaves nothing behind; the error is logged and the script exits non-zero.

There is no down-migration mechanism. If you need to revert, write a forward migration. The archive-only invariant on application data means a revert rarely loses data.

[↑ Back to TOC](#table-of-contents)

### Patterns to follow

If you add a new table:

- Include `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` if it's an entity (most are).
- If you need uniqueness among active rows, add a partial unique index (`WHERE archived_at_UTC IS NULL`) or a generated `*_active` column, as the baseline does — see [`data-model.md`](data-model.md#uniqueness-among-active-rows-partial-unique-indexes).
- If env-varying, split the variable fields into `<table>_env_overlay` with UNIQUE on `(<parent_id>, env_active)`.
- If it has a stable ID, add `stable_id VARCHAR(32)`, add a prefix to `ENTITY_PREFIX` in `src/repo/ids.ts`, and call `issueProjectScopedStableId(conn, projectId, 'your_entity')` in the create route. Stable IDs are always server-issued.
- If it belongs to a project, add `project_id` with a foreign key so `src/api/auth.ts` (`projectIdFor`, `authorizeRow`) and `src/repo/scope.ts` can scope access by membership.
- Foreign-key everything that's a real reference; PostgreSQL enforces them.

If you add a column:

- Use the `_UTC` suffix for any `timestamptz` or date column; sessions run at UTC, so `now()` is UTC.
- Default `NOT NULL DEFAULT <sensible>` where you can.
- Generated columns are computed by the DB; the app never writes them.

If you add a relationship:

- Add the FK at the DB level.
- Write it through `withAudit` with an entity type, so the audit log (scoped by `audit_entry.project_id`) shows it.

[↑ Back to TOC](#table-of-contents)

## Adding a new entity

Adding a new project-scoped entity should be a small change:

1. **Schema**: add the table (with archive + uniqueness + stable ID if needed) in a new `src/db/migrations/000N_<name>.sql`.
2. **API route**: add a file in `src/api/routes/<name>.ts`. For pure CRUD, use `crudRoutes()` from `src/api/crud.ts` — `src/api/routes/entities.ts` is a long list of these and is the easiest template. `crudRoutes` already applies project read/write authorization, paging and auditing.
3. **Wire in server**: `src/api/server.ts` — add `.use(yourRoutes)` inside the `/api/v1` group (after `authPlugin()`).
4. **Frontend**: append an entry to `entityScreens` in `src/web/entitySchemas.ts` (path, label, list/create URLs, fields, columns) and add a tab to `ORDERED_TABS` in `src/web/screens/ProjectShell.tsx`. The route is generated automatically in `src/web/main.tsx` (`entityScreens.map(... <EntityScreen schema={es} />)`).

[↑ Back to TOC](#table-of-contents)

## Adding a transform operator

In `src/mapping/transform.ts`, add the operator to `KNOWN_TRANSFORMS` and its implementation. Unknown operators pass the value through with a compile-time warning, so forgetting the list entry shows up in the logs. Document the operator and its `transform_args` shape in [`architecture.md`](architecture.md#mapping-transform); the mapping preview (`POST /api/v1/mappings/:id/preview`) applies it. Add a unit test in `tests/transform.test.ts` (it asserts the exact operator list) and a field rule using it in an integration test.

[↑ Back to TOC](#table-of-contents)

## Frontend conventions

[↑ Back to TOC](#table-of-contents)

### Theme: dark by default, light toggle

Theme tokens are CSS variables in `src/web/styles.css` (dark on `:root` and `[data-theme="dark"]`, light on `[data-theme="light"]`), mapped to Tailwind names in `src/web/tailwind.config.ts`. `src/web/index.html` ships `<html data-theme="dark">` plus a tiny inline script that applies the saved choice (`localStorage` key `imp-theme`) before first paint. `ThemeToggle` sits in the header and on the login page; `Footer` shows the license line on every page.

Use only `text-foreground` for text — **never `text-muted-foreground`, `text-zinc-*`, `text-gray-*`, or `text-slate-*`**. Background tokens: `bg-surface` (page), `bg-elevated` (cards / inputs), `border-border`, `accent` (brand accent, with `accent-hover` and `accentFg` for readable hover text), `danger`. Primary button hover styles use specific selectors so a generic hover rule cannot make their text unreadable.

[↑ Back to TOC](#table-of-contents)

### Date and time inputs

Use `DateTimeInput` (`src/web/components/DateTimeInput.tsx`) for any date or date-time field; `EntityForm` already does for datetime fields. It takes keyboard input as `yyyy-MM-dd` (independent of browser locale) and opens one dropdown with grid selectors:

- Hour grid: 6 cols × 4 rows (00–23)
- Minute grid: 4 cols × 3 rows in 5-minute increments
- Second grid: 4 cols × 3 rows in 5-second increments

Values are the viewer's local time; convert with `localToUTCISO` before saving. Tables render UTC values with `formatUTCToLocal` as local `yyyy-MM-dd HH:mm:ss`. **Never use `dd-MM-yyyy`, `MM-dd-yyyy` or 12-hour times.**

[↑ Back to TOC](#table-of-contents)

### Entity screens

If you're adding a new CRUD-style tab:

1. Add an entry to `entityScreens` in `src/web/entitySchemas.ts` describing fields (label, type, FK target if any) and table columns (header + cell renderer).
2. Add a tab to `ORDERED_TABS` in `src/web/screens/ProjectShell.tsx`.

`EntityScreen` handles the paged list (100 rows, Prev/Next via `usePagedList` + `Pager`), an inline create card, an inline edit card, archive/restore, and a "Show archived" checkbox. `EntityTable` and `EntityForm` are the presentational components it composes. `Modal` is only used by `EndpointsRowPanel` (endpoints nested in the Systems row).

[↑ Back to TOC](#table-of-contents)

### API client

`src/web/api.ts` exposes `api.get`, `api.post` and `api.patch` with a typed JSON body and credentials included (cookie), plus helpers (`errorMessage`, `statusOf`, `withPage`, `safeNext`). It throws an `ApiError` (with `status` and `details`) on non-2xx, and any 401 outside the auth endpoints redirects to `/login?next=…`. Pages should `try/catch` and surface errors via `<ErrorBox>`.

[↑ Back to TOC](#table-of-contents)

## Code style

The repo's idioms (not enforced by a linter; pick them up from the existing files):

- No unnecessary comments; identifier names should be self-explanatory. Comments document *why*, not *what*.
- Validate at the system boundary (Elysia body schemas with `maxLength`s and `t.Numeric` params); trust internal callers.
- Routes are small and read top-to-bottom: validate → authorize (`requireProjectRead` / `requireProjectWrite` / `authorizeRow`) → look up → mutate via `withAudit` → return.
- Database access goes through the Bun SQL client in `src/db/client.ts` with parameterized queries (`?` placeholders). Every session runs at UTC.
- Errors are explicit subclasses of `HttpError` in `src/shared/errors.ts` (`BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `PayloadTooLargeError`, `ValidationError`, `TooManyRequestsError`, `ServiceUnavailableError`). `onError` turns them into the right status and `{error, details?}` JSON.
- Logic is testable. `apply()` for the transform DSL in `src/mapping/transform.ts` is pure, and the completeness checks and design serializer take plain data.

[↑ Back to TOC](#table-of-contents)

## Common workflows

[↑ Back to TOC](#table-of-contents)

### "I want to add field X to the Customer mapping in the seed"

Edit `scripts/seed-acme.ts` to add a field rule, rebuild (`./scripts/restart.sh --build`), then run `./scripts/seed.sh` again. It creates a fresh project; the old one stays for comparison.

[↑ Back to TOC](#table-of-contents)

### "The build is wedged after a Bun update"

```sh
./scripts/uninstall.sh --purge --remove-quadlets   # removes containers, images, volumes, units
./scripts/install.sh && ./scripts/start.sh          # full rebuild
```

The DB is gone, so run `./scripts/seed.sh` again to repopulate.

[↑ Back to TOC](#table-of-contents)

### "I changed an enum in src/shared/enums.ts"

Run `./scripts/exec.sh bun run typecheck`. The enums are shared by Elysia body schemas and the frontend's select options, so any usage gets flagged. If the enum mirrors a database check or enum type, change it in a new migration too.

[↑ Back to TOC](#table-of-contents)

### "I want a new error class"

Add the subclass to `src/shared/errors.ts`. It picks up the status / details translation in `onError` automatically because it extends `HttpError`.

[↑ Back to TOC](#table-of-contents)

## What you should NOT do

These would each break an invariant the platform relies on:

- **Add a `DELETE` to a configuration table** — breaks the archive-only lifecycle. Use `archived_at_UTC` instead.
- **Write a generated `*_active` column from TypeScript** — they're computed by the DB.
- **Mutate without `withAudit`** — the audit log is the source of truth for "who did what". A bare `UPDATE` is invisible to users.
- **Skip the project authorization helpers** — every project-scoped route must check membership (non-member → 404, viewer writing → 403).
- **Put secrets in the DB** — store `env:IMP_SYS_…` as a name only.
- **Add code that executes integrations** — IMP only designs and documents; execution belongs to optional adapters (see [`integration-adapters-design.md`](integration-adapters-design.md)).
- **Add a bind mount to a Quadlet unit** — use named volumes (`.volume` units) only, and copy source into the image.
- **Publish the PostgreSQL port** — 5432 stays inside the pod; only 28600 (web, all interfaces) and 28601 (API, `127.0.0.1`) are published.
- **Install a runtime on the host or use `sudo`** — every dependency lives in the image; the host has `podman`, `systemctl --user`, `git` and a shell.
- **Push the dev image, publish a package, or open a tunnel** — local-only.
- **Add AI or tool attribution** to commits, PRs, code comments or docs.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
