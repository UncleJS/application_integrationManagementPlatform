# Operations

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document is for the person running IMP — bringing the pod up, tailing logs, rotating secrets, backing up the PostgreSQL database, and planning a production split. IMP is a design and documentation platform: it runs no integrations, so there is no worker, queue or scheduler to operate. Every command here is a `./scripts/*.sh` lifecycle script, a `podman` command or a `systemctl --user` command; the real work always happens inside containers.

Operating rule: **local-only**. No public tunnels, no hosted deploys, and no image pushes off this box unless the owner explicitly asks for one at that moment.

## Table of Contents

- [Prerequisites](#prerequisites)
- [First start and sample data](#first-start-and-sample-data)
- [Lifecycle scripts reference](#lifecycle-scripts-reference)
  - [install.sh](#installsh)
  - [build.sh](#buildsh)
  - [start.sh, stop.sh, restart.sh](#startsh-stopsh-restartsh)
  - [logs.sh](#logssh)
  - [exec.sh](#execsh)
  - [migrate.sh](#migratesh)
  - [seed.sh](#seedsh)
  - [test.sh](#testsh)
  - [lock.sh](#locksh)
  - [uninstall.sh](#uninstallsh)
  - [dev.sh (compatibility wrapper)](#devsh-compatibility-wrapper)
- [Dev loop](#dev-loop)
- [Quadlet unit layout](#quadlet-unit-layout)
- [Secrets](#secrets)
  - [The pattern](#the-pattern)
  - [Where the values live](#where-the-values-live)
  - [Rotating a secret](#rotating-a-secret)
  - [Production hardening](#production-hardening)
- [Bootstrap admin](#bootstrap-admin)
- [Backups](#backups)
  - [Logical backup (preferred)](#logical-backup-preferred)
  - [Volume snapshot (fast, version-locked)](#volume-snapshot-fast-version-locked)
  - [What you do NOT need to back up](#what-you-do-not-need-to-back-up)
- [PII redaction](#pii-redaction)
- [Production split](#production-split)
  - [imp-api.container](#imp-apicontainer)
  - [imp-web.container](#imp-webcontainer)
  - [imp-migrate.container (one-shot)](#imp-migratecontainer-one-shot)
  - [Build the prod image](#build-the-prod-image)
  - [Reverse proxy (optional)](#reverse-proxy-optional)
- [Health checks](#health-checks)
- [Common operational tasks](#common-operational-tasks)
  - [Reset the database (drop + re-migrate)](#reset-the-database-drop--re-migrate)
  - [Upgrade from a MariaDB install](#upgrade-from-a-mariadb-install)
  - [Apply a new migration](#apply-a-new-migration)
  - [Re-bootstrap the admin](#re-bootstrap-the-admin)
  - [Look at the audit log](#look-at-the-audit-log)
  - [Open a psql session](#open-a-psql-session)
- [Local-only checklist](#local-only-checklist)
- [License](#license)

## Prerequisites

The host needs:

- rootless `podman` with Quadlet support (no daemon, never `sudo podman`)
- a systemd user session (`systemctl --user`); enable lingering if services must survive logout
- `git` and a POSIX shell

No Node, no Bun, no Python, no extra runtimes on the host. Everything in IMP lives inside its containers, and everything Podman creates stays in rootless user storage under `$HOME`.

[↑ Back to TOC](#table-of-contents)

## First start and sample data

The short path from a fresh checkout to a running IMP with sample data, on a host that meets the [prerequisites](#prerequisites). Each script is described in [Lifecycle scripts reference](#lifecycle-scripts-reference).

1. Copy `.env.example` to `.env` and `.env.postgres.example` to `.env.postgres` in the repo. In `.env`, set at least `IMP_BOOTSTRAP_ADMIN_EMAIL`, `IMP_BOOTSTRAP_ADMIN_PASSWORD` and `IMP_SESSION_SECRET`, and list every address people use to reach the web UI in `IMP_CORS_ORIGINS`. In `.env.postgres`, set `POSTGRES_PASSWORD`. Set `IMP_DB_PASSWORD` to the same value in both files.
2. Install and start:

   ```bash
   ./scripts/install.sh
   ./scripts/start.sh
   ```

   `start.sh` prints the URLs. By default the web UI is at `http://localhost:28600` and the API (with its interactive docs at `/docs`) at `http://localhost:28601`. On the first start of an empty data volume PostgreSQL creates the app role and database; then `imp-dev` runs the migrations and creates the admin user from the two `.env` values.
3. Optionally load the sample project:

   ```bash
   ./scripts/seed.sh
   ```

   This creates a project named `ACME Sync <number>` with six people, three systems (ACME CRM, ACME Billing, ACME Notifier), their endpoints, three connections, credential locations, one firewall rule, two SoR entries, three mappings with field rules, three flows, and RACI assignments (design data only; nothing is executed). The [user guide](./user-guide.md) uses this project as its running example.

To follow the logs while you work, use `./scripts/logs.sh`. To restart after changing `.env`, use `./scripts/restart.sh`.

[↑ Back to TOC](#table-of-contents)

## Lifecycle scripts reference

All scripts live in `scripts/`, work from any directory (they `cd` to the repo root), support `-h`/`--help`, and are idempotent. Shared names live in `scripts/common.sh`: pod `imp-pod` (unit `imp-pod-pod.service`), containers `imp-postgres` and `imp-dev`, images `localhost/imp-dev:latest` and `localhost/imp-postgres:latest`, volumes `imp-postgres-data` and `imp-workspace`, ports 28600 (web) and 28601 (API), test API port 28611. Everything carries the label `io.imp.project=imp`. Script log lines use `yyyy-MM-dd HH:mm:ss` in UTC. `common.sh` also lists the legacy names (`imp-mariadb`, `imp-stub-crm`, `imp-stub-billing`, volume `imp-mariadb-data`) so `install.sh` and `uninstall.sh` can clean up older installs.

[↑ Back to TOC](#table-of-contents)

### install.sh

`./scripts/install.sh [--no-build]`

1. Checks prerequisites: `podman` present and rootless, a working `systemctl --user` session, the repo-local `.env` and `.env.postgres` present (create them from the `.example` files), each holding only its own container's secrets, the same `IMP_DB_NAME`/`IMP_DB_USER`/`IMP_DB_PASSWORD` in both (compared, never printed), and no stale `~/.config/containers/systemd/imp.env`.
2. Builds both images via `build.sh` (skip with `--no-build`); the PostgreSQL base image `docker.io/library/postgres:18.7` is pulled by that build.
3. Removes stale legacy unit files (MariaDB and the CRM/Billing stubs) from `~/.config/containers/systemd/`, renders every unit in `quadlet/` there, replacing `@REPO_DIR@` with the checkout path, then runs `systemctl --user daemon-reload`.

It does not start anything; run `./scripts/start.sh` next.

[↑ Back to TOC](#table-of-contents)

### build.sh

`./scripts/build.sh [podman build args]` builds `localhost/imp-dev:latest` from the `Containerfile` and `localhost/imp-postgres:latest` from `db/Containerfile` (the official `postgres:18.7` image plus the first-init script `db/initdb/10-imp-role.sh`), and prunes dangling images carrying the project label. Extra arguments apply to both builds. The image is based on a pinned UBI 10.3 minimal image, installs Bun 1.4.4 from the release zip (verified against `SHASUMS256`), runs as user `bun` (uid 10001), installs dependencies with `bun install --frozen-lockfile`, then copies `tsconfig*`, `scripts/`, `tests/` and `src/`. Docs are not copied into the image.

[↑ Back to TOC](#table-of-contents)

### start.sh, stop.sh, restart.sh

- `./scripts/start.sh` — `systemctl --user start` for the pod, `imp-postgres` and `imp-dev`, then prints the URLs.
- `./scripts/stop.sh` — stops the units. Quadlet removes the containers; images and named volumes are kept, so `start.sh` brings everything back with the same data.
- `./scripts/restart.sh [--build]` — `stop.sh` then `start.sh`; `--build` rebuilds the images first.

After start, the pod publishes only:

- `127.0.0.1:28601` — API (loopback only)
- `0.0.0.0:28600` — Vite dev server (web UI), reachable from the network; it proxies `/api` and `/docs` to the API. List each address in `IMP_CORS_ORIGINS`

PostgreSQL (5432) is never published; it is reachable only inside the pod, where the app connects on `127.0.0.1:5432`.

[↑ Back to TOC](#table-of-contents)

### logs.sh

`./scripts/logs.sh [unit|all] [--no-follow] [journalctl args]` wraps `journalctl --user -o short-iso`. The default unit is `imp-dev`.

```sh
./scripts/logs.sh                       # follow imp-dev
./scripts/logs.sh imp-postgres          # follow PostgreSQL
./scripts/logs.sh all --no-follow -n 200
```

[↑ Back to TOC](#table-of-contents)

### exec.sh

```sh
./scripts/exec.sh                               # interactive bash in imp-dev
./scripts/exec.sh bun run typecheck             # tsc --noEmit
```

This is `podman exec -i[t] -w /workspace imp-dev <cmd>`.

[↑ Back to TOC](#table-of-contents)

### migrate.sh

Runs `scripts/migrate.ts` inside `imp-dev`. The migrator:

- Connects through Bun SQL at UTC and creates `schema_migrations(name, applied_at_UTC)` if missing (PostgreSQL stores the column as `applied_at_utc`).
- Lists `src/db/migrations/*.sql` in name order (currently only `0001_initial.sql`, the fresh baseline) and skips files already recorded.
- Runs each file and its `schema_migrations` row in one transaction, so a failed migration leaves nothing behind; it logs the error and exits non-zero.

Migrations also run automatically every time `imp-dev` starts. Because the source is baked into the image, a new migration file needs a rebuild first (see [Apply a new migration](#apply-a-new-migration)).

[↑ Back to TOC](#table-of-contents)

### seed.sh

Runs `scripts/seed-acme.ts` inside `imp-dev`. It logs in as the bootstrap admin and POSTs the ACME Sync sample project through the public REST API. The project name gets a timestamp suffix, so re-running creates a new project.

[↑ Back to TOC](#table-of-contents)

### test.sh

`./scripts/test.sh [bun test args]` runs the suite against a separate database, never the dev one:

1. Recreates `IMP_TEST_DB_NAME` (default `imp_test`; must end in `_test`) as the `postgres` superuser inside `imp-postgres`, owned by the app role.
2. Applies the migrations to it.
3. Starts a second API (pod-internal port 28611) inside `imp-dev` with `IMP_DB_NAME=imp_test` and a low login rate limit.
4. Runs `bun test`, then stops the test API (also on failure or Ctrl-C).

[↑ Back to TOC](#table-of-contents)

### lock.sh

`./scripts/lock.sh [--fresh]` regenerates `bun.lock` in a throwaway container made from the dev image, using `podman cp` (no bind mounts). Commit the new `bun.lock` and rebuild.

[↑ Back to TOC](#table-of-contents)

### uninstall.sh

`./scripts/uninstall.sh [--purge] [--remove-quadlets]`

By default it stops the services, runs `systemctl --user reset-failed` for them, and removes the containers, the pod, the repo's images (and dangling layers and build cache), the pulled base images (PostgreSQL, UBI) unless another container still uses them, networks and secrets created by the repo, and any files the scripts wrote under `$HOME`. It also removes leftovers of older versions (the MariaDB and CRM/Billing stub units, containers and images). It keeps the volumes and the Quadlet units and says so.

- `--purge` also removes the volumes `imp-postgres-data` and `imp-workspace`, and the legacy `imp-mariadb-data` volume if it exists. **This drops the database.**
- `--remove-quadlets` also removes the units from `~/.config/containers/systemd/` and runs `daemon-reload`.

At the end it checks `podman ps -a`, `pod ls`, `images`, `volume ls`, `network ls`, `secret ls` and the unit directory for anything left with the repo's names, reports what it found, and exits non-zero if something remains. `--purge --remove-quadlets` leaves the host as if IMP had never been installed (apart from the checkout).

[↑ Back to TOC](#table-of-contents)

### dev.sh (compatibility wrapper)

`./dev.sh <command>` forwards to the scripts: `up` (install + start), `down` (stop), `restart` (restart `--build`), `logs`, `exec`, `migrate`, `seed`, `test`, `lock`, `purge` (uninstall `--purge --remove-quadlets`). Prefer the scripts directly.

[↑ Back to TOC](#table-of-contents)

## Dev loop

The source is `COPY`'d into the image at build time (no bind mounts), so there is no hot reload. After editing code:

```sh
./scripts/restart.sh --build          # or: ./scripts/build.sh && ./scripts/restart.sh
```

When `imp-dev` starts, `scripts/dev-entrypoint.sh` waits until PostgreSQL answers a query, applies migrations, runs the bootstrap admin, and then runs the API and Vite (port 28600) side by side. It forwards SIGTERM/SIGINT to the children; if any child exits, it stops the others and exits non-zero so systemd (`Restart=on-failure`) restarts the container.

PostgreSQL keeps its data in the `imp-postgres-data` volume across restarts.

[↑ Back to TOC](#table-of-contents)

## Quadlet unit layout

The unit files live in the repo at `quadlet/`:

```
imp-pod.pod                  # pod; publishes 0.0.0.0:28600 (web) and 127.0.0.1:28601 (API) only
imp-postgres.container       # localhost/imp-postgres:latest (PostgreSQL 18), timezone UTC, health check
imp-dev.container            # localhost/imp-dev:latest; api + web + migrate + bootstrap
imp-workspace.volume         # mounted at /workspace-state in imp-dev
imp-postgres-data.volume     # mounted at /var/lib/postgresql in imp-postgres
```

```mermaid
flowchart TB
  subgraph pod["imp-pod (0.0.0.0:28600 web, 127.0.0.1:28601 API)"]
    dev["imp-dev :28600 web, :28601 API"]
    db[("imp-postgres :5432 (pod-internal)")]
  end
  dev -->|"127.0.0.1:5432"| db
  db --- vol1[["imp-postgres-data"]]
  dev --- vol2[["imp-workspace"]]
```

`./scripts/install.sh` renders them into `~/.config/containers/systemd/`, substituting `@REPO_DIR@`, and runs `systemctl --user daemon-reload`. After editing a unit, re-run `./scripts/install.sh --no-build` and then `./scripts/restart.sh`.

The Quadlet generator writes the resulting systemd units to `/run/user/$UID/systemd/generator/`. You rarely need to read them; `systemctl --user status imp-dev.service` and `./scripts/logs.sh` are usually enough. To see what Quadlet generated for one unit: `systemctl --user cat imp-dev.service`.

[↑ Back to TOC](#table-of-contents)

## Secrets

[↑ Back to TOC](#table-of-contents)

### The pattern

The DB stores **where** a secret lives, not the value:

- `credential_location.store_location` = `env:IMP_SYS_A_API_KEY`
- `credential_location.env_var_name` = `IMP_SYS_A_API_KEY` (must match `^IMP_SYS_[A-Z0-9_]+$`; the API returns 422 otherwise)

IMP only documents where a secret lives; it never reads, stores or returns the value.

[↑ Back to TOC](#table-of-contents)

### Where the values live

In two repo-local env files in the working copy, both gitignored, so each container gets only its own secrets:

| File | Read by | Template |
|---|---|---|
| `.env` | `imp-dev` (`EnvironmentFile=@REPO_DIR@/.env`) | `.env.example` |
| `.env.postgres` | `imp-postgres` (`EnvironmentFile=@REPO_DIR@/.env.postgres`) | `.env.postgres.example` |

The app never sees `POSTGRES_PASSWORD`, and the database container never sees the session secret or the bootstrap admin password. `install.sh` and `start.sh` enforce this. The important groups:

| Group | Variables |
|---|---|
| Database (app, `.env`) | `IMP_DB_HOST=127.0.0.1`, `IMP_DB_PORT=5432`, `IMP_DB_NAME=imp`, `IMP_DB_USER=imp`, `IMP_DB_PASSWORD`, `IMP_TEST_DB_NAME=imp_test` |
| PostgreSQL container (`.env.postgres`) | `POSTGRES_PASSWORD` (superuser), plus `IMP_DB_NAME`, `IMP_DB_USER` and `IMP_DB_PASSWORD`, which must match `.env`. The app role `IMP_DB_USER` and database `IMP_DB_NAME` are created from the `IMP_DB_*` values on the first start of an empty volume only; changing `IMP_DB_PASSWORD` later needs `ALTER ROLE` or a purge. |
| App | `IMP_API_PORT`, `IMP_WEB_PORT`, `IMP_SESSION_SECRET`, `IMP_LOG_LEVEL`, `IMP_NODE_ENV`, `IMP_PUBLIC_API_BASE_URL`, `IMP_CORS_ORIGINS=http://localhost:28600` |
| Security | `IMP_LOGIN_MAX_ATTEMPTS=10` (failures per IP + email per 15 minutes) |
| Bootstrap admin | `IMP_BOOTSTRAP_ADMIN_EMAIL=admin@example.com`, `IMP_BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters) |

Replace every `change-me…` placeholder before real use. The database connection has no fallbacks: a missing `IMP_DB_*` variable stops the process at startup.

[↑ Back to TOC](#table-of-contents)

### Rotating a secret

1. Edit the value in `.env` (or `.env.postgres` for the superuser password; `IMP_DB_PASSWORD` goes in both).
2. `./scripts/restart.sh` — the containers re-read their env files on start.

The `credential_location` rows are unchanged. To rotate the *name* of the env var (rare), edit the `credential_location` row in the UI or via REST and add the new variable to `.env`.

[↑ Back to TOC](#table-of-contents)

### Production hardening

- Set `IMP_NODE_ENV=production`: the session cookie becomes `Secure`, and `/docs` and `/openapi.json` return 404.
- Set `IMP_CORS_ORIGINS` to every real web origin (the web port is published on all interfaces); unsafe requests from other origins get 403 `origin_not_allowed`.
- IMP makes no outbound calls to the systems it documents, so it needs no outbound allow-list.

[↑ Back to TOC](#table-of-contents)

## Bootstrap admin

On every start, `scripts/bootstrap-admin.ts` (run by `scripts/dev-entrypoint.sh` after migrations) makes sure one admin user exists:

- `IMP_BOOTSTRAP_ADMIN_EMAIL` (`admin@example.com` in `.env.example`)
- `IMP_BOOTSTRAP_ADMIN_PASSWORD` (no default; at least 12 characters, otherwise startup fails)

Behaviour is **idempotent**:

- If an active (non-archived) user with that email exists, it logs "already exists" and **does not** change the password.
- Otherwise it creates the user with `role='admin'`.
- If either variable is unset it skips.

The seed script logs in with the same two variables.

[↑ Back to TOC](#table-of-contents)

## Backups

The only volume that needs to survive is `imp-postgres-data`. All examples run inside the `imp-postgres` container; the app role and database names come from `.env` (`IMP_DB_USER`, `IMP_DB_NAME`), which the container has in its environment.

[↑ Back to TOC](#table-of-contents)

### Logical backup (preferred)

Run `pg_dump` (custom format) inside the PostgreSQL container and copy the dump out with `podman cp`, so nothing is redirected through the host shell into the repo:

```sh
podman exec imp-postgres sh -c 'pg_dump -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -Fc -f /tmp/imp.dump'
podman cp imp-postgres:/tmp/imp.dump "imp-backup-$(date -u +%Y-%m-%d_%H-%M-%S).dump"
podman exec imp-postgres rm /tmp/imp.dump
```

Store the dump outside the repo checkout (or keep it out of git). A redirect also works if you prefer: `podman exec imp-postgres sh -c 'pg_dump -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -Fc' > imp.dump` (writes `imp.dump` into the current directory on the host).

Restore into the running database (stop writers first, for example `./scripts/stop.sh` then start only PostgreSQL, or restore into an empty database):

```sh
podman cp imp-backup-2026-11-21_14-05-09.dump imp-postgres:/tmp/imp.dump
podman exec imp-postgres sh -c 'pg_restore -U "$IMP_DB_USER" -d "$IMP_DB_NAME" --clean --if-exists --no-owner /tmp/imp.dump'
podman exec imp-postgres rm /tmp/imp.dump
```

`pg_dump` takes a consistent snapshot while writes continue, and the custom format can be restored into a newer PostgreSQL major version.

[↑ Back to TOC](#table-of-contents)

### Volume snapshot (fast, version-locked)

```sh
./scripts/stop.sh
podman volume export imp-postgres-data --output "imp-postgres-data-$(date -u +%Y-%m-%d_%H-%M-%S).tar"
./scripts/start.sh
```

Restore into an empty volume with `podman volume import imp-postgres-data <tar>` while the services are stopped. The tarball is tied to the PostgreSQL 18 on-disk format, so don't restore it into a different major version.

[↑ Back to TOC](#table-of-contents)

### What you do NOT need to back up

- `imp-workspace` — only holds ephemeral state.
- The dev image — `./scripts/build.sh` rebuilds it from the working copy.
- `.env` and `.env.postgres` — gitignored; keep a copy in your offline secret store. Never put it under version control.

[↑ Back to TOC](#table-of-contents)

## PII redaction

There is no REST endpoint for redaction yet; it is a SQL operation that keeps the row, so audit history, RACI assignments and `project_person` links stay consistent. Run it inside the PostgreSQL container (`-P pager=off` and `-i` without `-t` keep it non-interactive):

```sh
podman exec -i imp-postgres sh -c 'psql -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -v ON_ERROR_STOP=1 -P pager=off' <<'SQL'
UPDATE person SET
  full_name = 'Redacted #' || id,
  email = NULL, phone = NULL, channel = NULL, org = NULL, department = NULL,
  notes = NULL,
  redacted_at_UTC = now()
WHERE id = 123;
SQL
```

A client or global person (`scope_type` `client` or `global`) is one row shared by every project it is a member of (`project_person_member`), so redacting it affects all of those projects. To see which projects first: `SELECT project_id FROM project_person_member WHERE person_id = 123 AND archived_at_UTC IS NULL;`.

For an app user, the equivalent is to set `email = 'redacted+' || id || '@local.invalid'`, `display_name = 'Redacted #' || id`, `password_hash = ''`, `redacted_at_UTC = now()` and `archived_at_UTC = now()`, and to delete that user's `app_session` rows so open sessions end. Direct SQL bypasses `withAudit`, so record the redaction in your change log. (PostgreSQL folds unquoted `_UTC` column names to lowercase, so the statements work as written.)

[↑ Back to TOC](#table-of-contents)

## Production split

The dev container runs the API and Vite in one container. For production, split them into separate Quadlet units in the same pod, all built from one production image, next to `imp-postgres`.

[↑ Back to TOC](#table-of-contents)

### imp-api.container

```ini
[Container]
Image=localhost/imp:latest
ContainerName=imp-api
Pod=imp-pod.pod
Label=io.imp.project=imp
EnvironmentFile=@REPO_DIR@/.env
Exec=bun run src/api/server.ts
```

[↑ Back to TOC](#table-of-contents)

### imp-web.container

Build the static SPA at image build time with `RUN bun run build:web` (output in `src/web/dist`), then either:

- serve it with `vite preview` from the same image, or
- copy the `dist/` tree into a small static web server image at build time and serve it from a separate container in the pod (no bind mounts).

Either way the web server must proxy `/api/` to `localhost:28601`, as the Vite dev server does today.

[↑ Back to TOC](#table-of-contents)

### imp-migrate.container (one-shot)

A `Type=oneshot` service that runs `bun run scripts/migrate.ts` and exits. Give `imp-api.container` `Requires=imp-migrate.service` and `After=imp-migrate.service`.

[↑ Back to TOC](#table-of-contents)

### Build the prod image

Create a separate production Containerfile (or a second stage of the existing one) that:

- installs with `bun install --frozen-lockfile --production` to skip dev dependencies,
- runs `bun run build:web` to produce `dist/`,
- sets `ENV IMP_NODE_ENV=production`,
- keeps `USER bun` for non-root execution.

Tag it as `localhost/imp:<git-sha>`, update the Quadlet `Image=` lines, and add the new image to `scripts/common.sh` so `uninstall.sh` finds it.

[↑ Back to TOC](#table-of-contents)

### Reverse proxy (optional)

In the dev setup the pod publishes the web UI (28600) on all interfaces and the API (28601) on 127.0.0.1 only. For a production-style setup, publish only the proxy: run an edge proxy container (for example Caddy) in the same pod that publishes 443 with TLS termination, and set `IMP_CORS_ORIGINS` and `IMP_PUBLIC_API_BASE_URL` to the public origin. Containers in the pod share a network namespace, so `localhost:28601` keeps working between them.

[↑ Back to TOC](#table-of-contents)

## Health checks

- API: `GET http://localhost:28601/health` → `{"ok":true}`. No auth required.
- DB: `imp-postgres.container` has `HealthCmd=pg_isready -U postgres -h 127.0.0.1` every 10 s (10 retries, 30 s start period). Check with `podman healthcheck run imp-postgres`.
- Units: `systemctl --user status imp-pod-pod.service imp-postgres.service imp-dev.service`.

In production, point your monitor at the API `/health` endpoint behind the reverse proxy.

[↑ Back to TOC](#table-of-contents)

## Common operational tasks

[↑ Back to TOC](#table-of-contents)

### Reset the database (drop + re-migrate)

```sh
./scripts/stop.sh
podman volume rm imp-postgres-data
./scripts/start.sh        # Quadlet re-creates the volume; the first-init script and migrations run on start
```

Use `./scripts/uninstall.sh --purge` if you also want to drop the images and the workspace volume.

[↑ Back to TOC](#table-of-contents)

### Upgrade from a MariaDB install

There is no data copy from the old MariaDB schema; the new baseline is a fresh schema. On a host that ran the MariaDB version:

```sh
./scripts/uninstall.sh --purge --remove-quadlets   # also removes legacy imp-mariadb, imp-stub-* and imp-mariadb-data
./scripts/install.sh
./scripts/start.sh
./scripts/seed.sh                                  # optional sample data
```

[↑ Back to TOC](#table-of-contents)

### Apply a new migration

1. Add `src/db/migrations/000N_<name>.sql` (the next number after `0001_initial.sql`).
2. `./scripts/restart.sh --build` — rebuilds the image (which copies the new file in); the entrypoint applies it on start.
3. Optionally `./scripts/migrate.sh` to see a clean "skip/apply" log for every file.

[↑ Back to TOC](#table-of-contents)

### Re-bootstrap the admin

The bootstrap script only creates a user if no active user has that email. To reset the admin (this archives the old row; its history stays):

```sh
podman exec -i imp-postgres sh -c 'psql -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -P pager=off' <<'SQL'
UPDATE app_user SET archived_at_UTC = now()
 WHERE email = 'admin@example.com' AND archived_at_UTC IS NULL;
SQL
./scripts/restart.sh       # bootstrap runs again and creates a fresh admin
```

[↑ Back to TOC](#table-of-contents)

### Look at the audit log

The UI's **Audit** tab is the easiest interface; it shows the entries for one project (`audit_entry.project_id`). From SQL:

```sh
podman exec -i imp-postgres sh -c 'psql -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -P pager=off' <<'SQL'
SELECT occurred_at_UTC, project_id, actor_label, action, entity_type, entity_id
  FROM audit_entry ORDER BY id DESC LIMIT 50;
SQL
```

`occurred_at_UTC` is UTC; the UI converts it to local time.

[↑ Back to TOC](#table-of-contents)

### Open a psql session

Use `-i` and `-t` only when you really want an interactive shell, and turn the pager off so output never hangs:

```sh
podman exec -it imp-postgres sh -c 'psql -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -P pager=off'
```

For one-off statements prefer the heredoc form with `-i` only, as in the examples above.

[↑ Back to TOC](#table-of-contents)

## Local-only checklist

Before any action that could send data off the box, **stop and verify**:

- `./scripts/logs.sh` → only reads `journalctl --user`. Fine.
- `./scripts/seed.sh` → POSTs to `http://localhost:28601` inside the pod. Fine.
- `git push` → check the remote (`git remote -v`); it should be the private GitHub repository over SSH (`git@github.com:…`), and pushes go to the `development` branch only.
- `podman push` of any image → **don't**, unless the owner explicitly asks. Images stay on the box.
- Tunnels (ngrok, Cloudflare Tunnel, Tailscale Funnel) → **don't**.
- Database dumps contain all design data → keep them off shared locations and out of git.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
