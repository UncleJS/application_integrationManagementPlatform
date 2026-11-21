# Development

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document is for the engineer extending IMP — adding entities, connectors, transform operators, schema changes, or just understanding the local dev loop. Read [`architecture.md`](architecture.md) first if you haven't; it has the layered map this doc references.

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
- [Adding a connector](#adding-a-connector)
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
  - ["I want to test a webhook locally"](#i-want-to-test-a-webhook-locally)
  - ["I changed an enum in src/shared/enums.ts"](#i-changed-an-enum-in-srcsharedenumsts)
  - ["I want a new error class"](#i-want-a-new-error-class)
- [What you should NOT do](#what-you-should-not-do)
- [License](#license)

## Repo layout

```
.
├── .containerignore
├── .env / .env.example                 # repo-local env file (.env is gitignored)
├── Containerfile                       # dev image: UBI 10.3 minimal + Bun 1.4.4, COPY src
├── LICENSE.md
├── README.md                           # front door + lifecycle scripts
├── bun.lock                            # text lockfile (installed with --frozen-lockfile)
├── bunfig.toml                         # bun config (test preload)
├── dev.sh                              # compatibility wrapper around scripts/*.sh
├── docs/                               # the long-form docs (this directory)
├── package.json                        # bun scripts + dependency list
├── quadlet/                            # Quadlet units, rendered into ~/.config/containers/systemd/
├── scripts/
│   ├── common.sh                       # shared names (pod, units, image, volumes, ports)
│   ├── install.sh build.sh start.sh stop.sh restart.sh uninstall.sh
│   ├── test.sh logs.sh exec.sh migrate.sh seed.sh lock.sh
│   ├── bootstrap-admin.ts              # idempotent first-admin creator
│   ├── dev-entrypoint.sh               # in-container entrypoint (migrate, bootstrap, api, worker, vite)
│   ├── migrate.ts                      # tracked migration runner
│   └── seed-acme.ts                    # POSTs ACME via REST
├── src/
│   ├── api/                            # Elysia server, auth helpers, pagination, route modules
│   ├── auth/                           # passwords + sessions
│   ├── db/                             # mysql2 client + migrations/ (0001–0007)
│   ├── engine/                         # lifecycle, connectors, transform, resolve, net, ...
│   ├── repo/                           # withAudit, ids, raci, context, scope
│   ├── seed/                           # ImpClient (used by scripts/seed-acme.ts)
│   ├── shared/                         # enums, errors, log
│   ├── stubs/                          # in-memory CRM + Billing services
│   ├── validate/                       # readiness rules
│   ├── web/                            # React + Vite + Tailwind UI
│   └── worker/                         # job, reaper, scheduler and outbox loops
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

The source is `COPY`'d into the image at build time (no bind mounts), so there is **no hot reload**, including for frontend files. To iterate:

1. Edit the file in your working copy.
2. `./scripts/restart.sh --build` (or `./scripts/build.sh && ./scripts/restart.sh`) — rebuilds `localhost/imp-dev:latest` and restarts the units.
3. The new code is running. The DB volume, the stubs' image and the workspace volume are unchanged.

Rebuilds are quick because the dependency layer (`package.json`, `bunfig.toml`, `bun.lock` → `bun install --frozen-lockfile`) is cached and only the source `COPY` layers change.

[↑ Back to TOC](#table-of-contents)

### Tests

```sh
./scripts/test.sh          # bun test, all files, against the imp_test database
```

`scripts/test.sh` creates `imp_test` (from `IMP_TEST_DB_NAME`; the name must end in `_test`) as MariaDB root inside `imp-mariadb`, grants the app user, applies the migrations, starts a second API and worker inside `imp-dev` on pod-internal port 28611 with `IMP_DB_NAME=imp_test`, runs `bun test`, and stops them again (also on failure or Ctrl-C). The dev database is never touched.

- `tests/setup.ts` is the preload. It stays DB-free so pure unit tests run without a database; it only warns when `IMP_DB_NAME` is not a `*_test` database.
- `tests/helpers.ts` provides login, project setup, and the reset helper, which refuses to run unless connected to a `*_test` database.
- Unit tests cover the transform DSL, the idempotency key and the outbound network guard; authorization tests cover project membership and roles.
- Integration tests drive entire flows through REST and assert DB state: readiness validation (fewer than 2 systems blocks), RACI (a second Accountable is rejected with 409), idempotent re-runs, atomic audit rows, and **genericness** — a brand-new project with 3 systems and a flow built only through REST runs end-to-end. If that test fails, the platform is no longer generic.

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

The schema lives in `src/db/migrations/` as hand-written SQL: `0001_initial.sql` through `0007_network_addresses.sql` (the full list with what each adds is in [data-model.md](./data-model.md#schema-source-and-migrations)). New changes go into the next number (`0008_<name>.sql`), and so on. These files are the only source of truth for the schema (there is no ORM schema to keep in sync).

[↑ Back to TOC](#table-of-contents)

### The migrator

`scripts/migrate.ts` (run by `./scripts/migrate.sh`, and automatically when `imp-dev` starts):

- Connects with `timezone: "Z"` and `SET time_zone = '+00:00'`.
- Creates `schema_migrations(name, applied_at_UTC)` if absent.
- Reads `src/db/migrations/*.sql` in name order and skips files already recorded.
- Splits each file into statements (respecting `--`/`#`/`/* */` comments and quoted text) and applies them one at a time. Procedures and triggers (`DELIMITER`) are not supported.
- Records the file name with `UTC_TIMESTAMP(6)` on success. On failure it records nothing and exits non-zero; MariaDB DDL commits implicitly, so fix any partially applied statements before re-running.

There is no down-migration mechanism. If you need to revert, write a forward migration. The archive-only invariant on application data means a revert rarely loses data.

[↑ Back to TOC](#table-of-contents)

### Patterns to follow

If you add a new table:

- Include `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` if it's an entity (most are).
- If you need uniqueness among active rows, add a STORED generated column `*_active` and put the UNIQUE on that — see [`data-model.md`](data-model.md#uniqueness-among-active-rows-generated-_active-columns).
- If env-varying, split the variable fields into `<table>_env_overlay` with UNIQUE on `(<parent_id>, env_active)`.
- If it has a stable ID, add `stable_id VARCHAR(32)`, add a prefix to `ENTITY_PREFIX` in `src/repo/ids.ts`, and call `issueProjectScopedStableId(conn, projectId, 'your_entity')` in the create route. Stable IDs are always server-issued.
- If it belongs to a project, add `project_id` with a foreign key so `src/api/auth.ts` (`projectIdFor`, `authorizeRow`) and `src/repo/scope.ts` can scope access by membership.
- Foreign-key everything that's a real reference; MariaDB enforces them.

If you add a column:

- Use the `_UTC` suffix for any DATETIME or DATE, and write it with `UTC_TIMESTAMP(6)` (never `NOW()`).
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

## Adding a connector

See [`engine.md`](engine.md#adding-a-new-connector) for the full walk-through. Summary:

1. Implement `Connector` in `src/engine/connectors/<Name>Connector.ts` (including `validateConfig` and `preflight`). Any outbound HTTP call must go through `safeFetch` in `src/engine/net.ts`.
2. Register it in `src/engine/connectors/registry.ts`.
3. If the mechanism is new, add the ENUM value to `endpoint.mechanism` in a fresh migration.
4. Add a test that defines a project using the new connector via REST and asserts the flow runs.

[↑ Back to TOC](#table-of-contents)

## Adding a transform operator

In `src/engine/transform.ts`, add the operator to `KNOWN_TRANSFORMS` and its implementation. Unknown operators pass the value through with a compile-time warning, so forgetting the list entry shows up in the logs. Document the operator and its `transform_args` shape in [`engine.md`](engine.md#the-transform-dsl). Add a unit test in `tests/transform.test.ts` (it asserts the exact operator list) and a field rule using it in an integration test.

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
- Validate at the system boundary (Elysia body schemas with `maxLength`s and `t.Numeric` params, webhook headers); trust internal callers.
- Routes are small and read top-to-bottom: validate → authorize (`requireProjectRead` / `requireProjectWrite` / `authorizeRow`) → look up → mutate via `withAudit` → return.
- Database access goes through the `mysql2` pool in `src/db/client.ts` with parameterized queries. Every pooled connection runs at UTC with a strict `sql_mode`.
- Errors are explicit subclasses of `HttpError` in `src/shared/errors.ts` (`BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `PayloadTooLargeError`, `ValidationError`, `TooManyRequestsError`, `ServiceUnavailableError`). `onError` turns them into the right status and `{error, details?}` JSON.
- Engine code is testable. `apply()` for the transform DSL is pure; connectors are interface-pinned; the lifecycle is exercised by `runFlowInline` directly from tests.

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

### "I want to test a webhook locally"

The receiver is `POST /api/v1/webhooks/<projectId>/<endpointId>`. Requests must be signed: `x-imp-signature: sha256=<hex HMAC-SHA256(secret, envCode + "." + rawBody)>`, with `x-imp-environment` (default `DEV`). The ACME seed points its webhook endpoint at `IMP_WEBHOOK_SHARED_SECRET`. Send a signed request from inside the container:

```sh
./scripts/exec.sh bun -e '
const { createHmac } = await import("node:crypto");
const env = "DEV";
const body = JSON.stringify({ id: "o-9001", customerId: "c-1001", total: "42.50", currency: "usd", status: "paid" });
const sig = createHmac("sha256", process.env.IMP_WEBHOOK_SHARED_SECRET).update(env + "." + body).digest("hex");
const r = await fetch("http://localhost:28601/api/v1/webhooks/<projectId>/<endpointId>", {
  method: "POST",
  headers: { "content-type": "application/json", "x-imp-environment": env, "x-imp-signature": "sha256=" + sig },
  body,
});
console.log(r.status, await r.text());'
```

You should get `202 {"jobId":…,"queued":true}` and see a new run on the flow in the UI once the worker picks it up. See the [API reference](api-reference.md) for every error status.

[↑ Back to TOC](#table-of-contents)

### "I changed an enum in src/shared/enums.ts"

Run `./scripts/exec.sh bun run typecheck`. The enums are shared by Elysia body schemas and the frontend's select options, so any usage gets flagged. If the enum mirrors a SQL `ENUM`, change the column in a new migration too.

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
- **Put secrets in the DB** — store `env:IMP_SYS_…` and read at run time.
- **Call `fetch` directly from a connector** — use `safeFetch`, which enforces the SSRF guard, timeout and size cap.
- **Add a bind mount to a Quadlet unit** — use named volumes (`.volume` units) only, and copy source into the image.
- **Publish the MariaDB port** — 3306 stays inside the pod; only 28600 and 28601 are published, on `127.0.0.1`.
- **Install a runtime on the host or use `sudo`** — every dependency lives in the image; the host has `podman`, `systemctl --user`, `git` and a shell.
- **Push the dev image, publish a package, or open a tunnel** — local-only.
- **Add AI or tool attribution** to commits, PRs, code comments or docs.

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
