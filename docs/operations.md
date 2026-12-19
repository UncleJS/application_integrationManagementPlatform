# Operations

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document is for the person running IMP — bringing the pod up, tailing logs, rotating secrets, backing up the PostgreSQL database, and planning a production split. IMP is a design and documentation platform: it runs no integrations, so there is no worker, queue or scheduler to operate. The only background job is the optional execution adapter's periodic read of linked n8n workflows (see [Execution adapter (n8n)](#execution-adapter-n8n)). Every command here is a `./scripts/*.sh` lifecycle script, a `podman` command or a `systemctl --user` command; the real work always happens inside containers.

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
  - [forgejo-admin.sh](#forgejo-adminsh)
  - [n8n-admin.sh](#n8n-adminsh)
  - [uninstall.sh](#uninstallsh)
  - [dev.sh (compatibility wrapper)](#devsh-compatibility-wrapper)
- [Dev loop](#dev-loop)
- [Quadlet unit layout](#quadlet-unit-layout)
- [Secrets](#secrets)
  - [The pattern](#the-pattern)
  - [Where the values live](#where-the-values-live)
  - [Rotating a secret](#rotating-a-secret)
  - [Production hardening](#production-hardening)
  - [Outbound safety](#outbound-safety)
- [Bootstrap admin](#bootstrap-admin)
- [Execution adapter (n8n)](#execution-adapter-n8n)
  - [Switching it on](#switching-it-on)
  - [Execution targets and API keys](#execution-targets-and-api-keys)
  - [Background sync and limits](#background-sync-and-limits)
  - [Bundled n8n container (optional)](#bundled-n8n-container-optional)
- [Git host (Forgejo, optional)](#git-host-forgejo-optional)
  - [Enabling the bundled Forgejo](#enabling-the-bundled-forgejo)
  - [Admin account and access token](#admin-account-and-access-token)
  - [Using it as a Git target from IMP](#using-it-as-a-git-target-from-imp)
  - [Data, backup and removal](#data-backup-and-removal)
- [Drift check in CI](#drift-check-in-ci)
  - [API token](#api-token)
  - [Forgejo Actions example](#forgejo-actions-example)
- [Generate and deploy](#generate-and-deploy)
  - [Switching it on and the n8n key](#switching-it-on-and-the-n8n-key)
  - [Deploy from CI](#deploy-from-ci)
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
  - [Upgrade an existing install](#upgrade-an-existing-install)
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

1. Copy `.env.example` to `.env` and `.env.postgres.example` to `.env.postgres` in the repo. In `.env`, set at least `IMP_BOOTSTRAP_ADMIN_EMAIL`, `IMP_BOOTSTRAP_ADMIN_PASSWORD` and `IMP_SESSION_SECRET`. Any address of the host (for example `http://192.168.1.20:28600`) works without further settings, because the browser talks to one origin. In `.env.postgres`, set `POSTGRES_PASSWORD`. Set `IMP_DB_PASSWORD` to the same value in both files.
2. Install and start:

   ```bash
   ./scripts/install.sh
   ./scripts/start.sh
   ```

   `start.sh` prints the URLs. By default the web UI is at `http://localhost:28600` and the API at `http://localhost:28601` (both ports serve the same app). The interactive docs at `/docs` are printed only when `IMP_API_DOCS=1` (set in `.env.example`; default off). On the first start of an empty data volume PostgreSQL creates the app role and database; then `imp-dev` runs the migrations and creates the admin user from the two `.env` values.
3. Optionally load the sample project:

   ```bash
   ./scripts/seed.sh
   ```

   This creates a project named `ACME Sync <number>` with six people (users), three systems (ACME CRM, ACME Billing, ACME Notifier), their endpoints, three connections, credential locations, one firewall rule, two SoR entries, three mappings with field rules, three flows, and RACI assignments (design data only; nothing is executed). The [user guide](./user-guide.md) uses this project as its running example.

To follow the logs while you work, use `./scripts/logs.sh`. To restart after changing `.env`, use `./scripts/restart.sh`.

[↑ Back to TOC](#table-of-contents)

## Lifecycle scripts reference

All scripts live in `scripts/`, work from any directory (they `cd` to the repo root), support `-h`/`--help`, and are idempotent. Shared names live in `scripts/common.sh`: pod `imp-pod` (unit `imp-pod-pod.service`), containers `imp-postgres` and `imp-dev`, images `localhost/imp-dev:latest` and `localhost/imp-postgres:latest`, volumes `imp-postgres-data` and `imp-workspace`, ports 28600 (web) and 28601 (API), test API port 28611. The optional bundled n8n adds container `imp-n8n` (image `docker.io/n8nio/n8n:2.46.5`, read from `quadlet/imp-n8n.container`), volume `imp-n8n-data` and port 28604 on loopback. The optional bundled Forgejo adds container `imp-forgejo` (image `codeberg.org/forgejo/forgejo:15.0.12-rootless`, read from `quadlet/imp-forgejo.container`), volume `imp-forgejo-data` and port 28605 on loopback. Everything carries the label `io.imp.project=imp`. Script log lines use `yyyy-MM-dd HH:mm:ss` in UTC. `common.sh` also lists the legacy names (`imp-mariadb`, `imp-stub-crm`, `imp-stub-billing`, volume `imp-mariadb-data`) so `install.sh` and `uninstall.sh` can clean up older installs.

[↑ Back to TOC](#table-of-contents)

### install.sh

`./scripts/install.sh [--no-build] [--with-n8n | --without-n8n] [--with-forgejo | --without-forgejo]`

1. Checks prerequisites: `podman` present and rootless, a working `systemctl --user` session, the repo-local `.env` and `.env.postgres` present (create them from the `.example` files), each holding only its own container's secrets, the same `IMP_DB_NAME`/`IMP_DB_USER`/`IMP_DB_PASSWORD` in both (compared, never printed), and no stale `~/.config/containers/systemd/imp.env`.
2. Builds both images via `build.sh` (skip with `--no-build`); the PostgreSQL base image `docker.io/library/postgres:18.7` is pulled by that build.
3. Removes stale legacy unit files (MariaDB and the CRM/Billing stubs) from `~/.config/containers/systemd/`, renders every unit in `quadlet/` there, replacing `@REPO_DIR@` with the checkout path, then runs `systemctl --user daemon-reload`.

It does not start anything; run `./scripts/start.sh` next.

The n8n flags (see [Bundled n8n container (optional)](#bundled-n8n-container-optional)):

- `--with-n8n` also installs the optional bundled n8n: `imp-n8n.container`, `imp-n8n-data.volume` and the pod drop-in `imp-pod.pod.d/50-imp-n8n.conf`, which publishes `127.0.0.1:28604`. It needs `.env.n8n` (`cp .env.n8n.example .env.n8n`) and pulls the n8n image unless `--no-build` is given.
- `--without-n8n` stops `imp-n8n` and removes its units. Its data (the `imp-n8n-data` volume and the `n8n` database) is kept.
- Without either flag, an installed n8n stays installed (its units are refreshed) and a host without it stays without it.

The Forgejo flags work the same way and can be combined with the n8n flags (see [Git host (Forgejo, optional)](#git-host-forgejo-optional)):

- `--with-forgejo` also installs the optional bundled Forgejo: `imp-forgejo.container`, `imp-forgejo-data.volume` and the pod drop-in `imp-pod.pod.d/60-imp-forgejo.conf`, which publishes `127.0.0.1:28605`. If `.env.forgejo` is missing, it is created from `.env.forgejo.example` with every `change-me…` value replaced by a random 64-character hex string (mode `0600`, values never printed). It pulls the Forgejo image unless `--no-build` is given.
- `--without-forgejo` stops `imp-forgejo` and removes its units. Its data (the `imp-forgejo-data` volume with the Git repositories, and the `forgejo` database) is kept.
- Without either flag, an installed Forgejo stays installed and a host without it stays without it.

Turning n8n or Forgejo on or off changes the pod's published ports, which only takes effect when the pod is recreated: run `./scripts/restart.sh` afterwards.

[↑ Back to TOC](#table-of-contents)

### build.sh

`./scripts/build.sh [--with-n8n] [--with-forgejo] [podman build args]` builds `localhost/imp-dev:latest` from the `Containerfile` and `localhost/imp-postgres:latest` from `db/Containerfile` (the official `postgres:18.7` image plus the first-init script `db/initdb/10-imp-role.sh`), and prunes dangling images carrying the project label. Extra arguments apply to both builds. The image is based on a pinned UBI 10.3 minimal image, installs Bun 1.4.4 from the release zip (verified against `SHASUMS256`), runs as user `bun` (uid 10001), installs dependencies with `bun install --frozen-lockfile`, then copies `tsconfig*`, `scripts/`, `tests/` and `src/`. Docs are not copied into the image. When the optional n8n is installed, or with `--with-n8n`, it also pulls the pinned `docker.io/n8nio/n8n:2.46.5` image (nothing is built for n8n). Likewise, when the optional Forgejo is installed, or with `--with-forgejo`, it pulls `codeberg.org/forgejo/forgejo:15.0.12-rootless`. The `imp-postgres` image also carries the ensure scripts for the optional n8n and Forgejo roles and databases (`db/imp-ensure-n8n-db.sh`, `db/imp-ensure-forgejo-db.sh`).

[↑ Back to TOC](#table-of-contents)

### start.sh, stop.sh, restart.sh

- `./scripts/start.sh` — `systemctl --user start` for the pod, `imp-postgres` and `imp-dev`, and `imp-n8n` and `imp-forgejo` when they are installed, then prints the URLs. It warns when n8n or Forgejo was enabled after the pod started and the pod does not publish 28604 or 28605 yet (run `restart.sh`).
- `./scripts/stop.sh` — stops the units. Quadlet removes the containers; images and named volumes are kept, so `start.sh` brings everything back with the same data.
- `./scripts/restart.sh [--build]` — `stop.sh` then `start.sh`; `--build` rebuilds the images first.

After start, the pod publishes only:

- `127.0.0.1:28601` — the app (loopback only)
- `0.0.0.0:28600` — the same app (built web UI and API), reachable from the network. Any host address is same-origin and needs no `IMP_CORS_ORIGINS` entry

- `127.0.0.1:28604` — n8n editor and public API, only when the optional n8n is installed (loopback only)
- `127.0.0.1:28605` — Forgejo web UI, API and HTTP Git, only when the optional Forgejo is installed (loopback only)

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

### forgejo-admin.sh

`./scripts/forgejo-admin.sh [--reset-password]` creates the admin account of the optional bundled Forgejo from `FORGEJO_ADMIN_USER`, `FORGEJO_ADMIN_PASSWORD` and `FORGEJO_ADMIN_EMAIL` in `.env.forgejo`, using `forgejo admin user create --admin` inside `imp-forgejo`. It waits for `/api/healthz` first and is idempotent: an existing account is left alone, unless `--reset-password` is given, which sets the password from `.env.forgejo` again. It then prints the URL and the command to generate an access token for IMP. See [Admin account and access token](#admin-account-and-access-token).

[↑ Back to TOC](#table-of-contents)

### n8n-admin.sh

`./scripts/n8n-admin.sh [--rotate-key] [--no-enable]` wires the optional bundled n8n into IMP automatically. It needs the pod running with n8n (`./scripts/install.sh --with-n8n`, then `./scripts/restart.sh`) and `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` in `.env`. Steps:

1. Owner credentials: `IMP_N8N_OWNER_EMAIL`, `IMP_N8N_OWNER_PASSWORD`, `IMP_N8N_OWNER_FIRST_NAME` and `IMP_N8N_OWNER_LAST_NAME` come from `.env.n8n`. Any that are missing are generated and appended there (`owner@imp.local`, a random password, `IMP` / `Owner`).
2. It sets up the n8n owner on the first run and signs in on later runs, then creates an n8n API key labelled `IMP` (scopes `workflow:read`, `workflow:list`, `execution:read`, `execution:list` for observing, plus `workflow:create`, `workflow:update`, `workflow:activate` and `workflow:deactivate` for Phase 4 deploys; the deploy scopes are left out with a note when the n8n version does not offer them) and saves it in `.env` as `IMP_SECRET_N8N_DEV`. A working existing key is kept.
3. It restarts `imp-dev` only when the key the app has loaded differs from `.env`.
4. Through IMP's API, signed in as the bootstrap admin (so the change is validated and audited), it creates, restores or updates the execution target **Bundled n8n** (`http://127.0.0.1:28604`, variable `IMP_SECRET_N8N_DEV`), runs the connection test, and switches the execution adapter on.

Flags:

- `--rotate-key` deletes the old `IMP` key in n8n, creates a new one and restarts `imp-dev`. Run it on an existing install after updating to Phase 4: an older, read-only key cannot deploy.
- `--no-enable` sets everything up but leaves the execution adapter switch (Admin › Settings) as it is.
- `-h`, `--help` prints the usage.

The script is idempotent: re-running it changes nothing that is already in place. The work runs inside `imp-dev`; the helper `scripts/n8n-wire.ts` is piped in on stdin, so no image rebuild is needed. Secrets travel in environment variables and are never printed. `install.sh --with-n8n` prints a hint to run it. `uninstall.sh` leaves the `.env` and `.env.n8n` lines alone (the target and the setting live in the database and go with `--purge`). See [Bundled n8n container (optional)](#bundled-n8n-container-optional).

[↑ Back to TOC](#table-of-contents)

### uninstall.sh

`./scripts/uninstall.sh [--purge] [--remove-quadlets]`

By default it stops the services, runs `systemctl --user reset-failed` for them, and removes the containers, the pod, the repo's images (and dangling layers and build cache), the pulled base images (PostgreSQL, UBI) unless another container still uses them, networks and secrets created by the repo, and any files the scripts wrote under `$HOME`. It also removes leftovers of older versions (the MariaDB and CRM/Billing stub units, containers and images). It keeps the volumes and the Quadlet units and says so. When the optional n8n or Forgejo is installed, the `imp-n8n` / `imp-forgejo` containers and their images (unless another container uses them) are removed too; their data is kept.

- `--purge` also removes the volumes `imp-postgres-data` and `imp-workspace`, the optional `imp-n8n-data` and `imp-forgejo-data` (all Forgejo Git repositories!), and the legacy `imp-mariadb-data` volume if it exists. **This drops the database**, including the `n8n` and `forgejo` databases, which live in `imp-postgres-data`.
- `--remove-quadlets` also removes the units from `~/.config/containers/systemd/` (the n8n and Forgejo units and the `imp-pod.pod.d/` drop-ins included) and runs `daemon-reload`.

At the end it checks `podman ps -a`, `pod ls`, `images`, `volume ls`, `network ls`, `secret ls` and the unit directory for anything left with the repo's names, reports what it found, and exits non-zero if something remains. `--purge --remove-quadlets` leaves the host as if IMP had never been installed (apart from the checkout).

[↑ Back to TOC](#table-of-contents)

### dev.sh (compatibility wrapper)

`./dev.sh <command>` forwards to the scripts: `up` (install + start), `down` (stop), `restart` (restart `--build`), `logs`, `exec`, `migrate`, `seed`, `test`, `lock`, `purge` (uninstall `--purge --remove-quadlets`). Prefer the scripts directly.

[↑ Back to TOC](#table-of-contents)

## Dev loop

The source is `COPY`'d into the image at build time (no bind mounts), so there is no hot reload, and the web UI is built into the image (no Vite dev server runs in the container). After editing any source or UI file:

```sh
./scripts/restart.sh --build          # or: ./scripts/build.sh && ./scripts/restart.sh
```

When `imp-dev` starts, `scripts/dev-entrypoint.sh` waits until PostgreSQL answers a query, applies migrations, runs the bootstrap admin, and then runs one Bun process (`src/api/server.ts`) with `IMP_WEB_LISTEN=1`, which serves the built UI and the API on both `IMP_API_PORT` (28601) and `IMP_WEB_PORT` (28600). It forwards SIGTERM/SIGINT to it; if it exits, the entrypoint exits non-zero so systemd (`Restart=on-failure`) restarts the container.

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
imp-n8n.container            # optional (install.sh --with-n8n): docker.io/n8nio/n8n:2.46.5, UTC, health check
imp-n8n-data.volume          # optional: mounted at /home/node/.n8n in imp-n8n
imp-pod.pod.d/50-imp-n8n.conf  # optional pod drop-in: publishes 127.0.0.1:28604 (n8n)
imp-forgejo.container        # optional (install.sh --with-forgejo): codeberg.org/forgejo/forgejo:15.0.12-rootless, UTC, health check
imp-forgejo-data.volume      # optional: mounted at /var/lib/gitea in imp-forgejo (repositories and app.ini)
imp-pod.pod.d/60-imp-forgejo.conf  # optional pod drop-in: publishes 127.0.0.1:28605 (Forgejo)
```

```mermaid
flowchart TB
  subgraph pod["imp-pod (0.0.0.0:28600 web, 127.0.0.1:28601 API)"]
    dev["imp-dev :28600 web, :28601 API"]
    db[("imp-postgres :5432 (pod-internal)")]
    n8n["imp-n8n :28604 (optional, 127.0.0.1 only)"]
    fj["imp-forgejo :28605 (optional, 127.0.0.1 only)"]
  end
  dev -->|"127.0.0.1:5432"| db
  n8n -->|"127.0.0.1:5432, database n8n"| db
  fj -->|"127.0.0.1:5432, database forgejo"| db
  dev -.->|"execution adapter, 127.0.0.1:28604"| n8n
  dev -.->|"Git over HTTP, 127.0.0.1:28605"| fj
  db --- vol1[["imp-postgres-data"]]
  dev --- vol2[["imp-workspace"]]
  n8n --- vol3[["imp-n8n-data"]]
  fj --- vol4[["imp-forgejo-data"]]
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

The optional execution adapter follows the same idea for the one secret IMP does use, the n8n API key: an execution target stores only the variable name (`api_key_secret_name`, matching `^IMP_SECRET_[A-Z0-9_]+$`), and the value lives in `.env`. IMP reads it from its environment when it calls n8n and never stores or returns it (see [Execution targets and API keys](#execution-targets-and-api-keys)).

[↑ Back to TOC](#table-of-contents)

### Where the values live

In repo-local env files in the working copy, all gitignored, so each container gets only its own secrets:

| File | Read by | Template |
|---|---|---|
| `.env` | `imp-dev` (`EnvironmentFile=@REPO_DIR@/.env`) | `.env.example` |
| `.env.postgres` | `imp-postgres` (`EnvironmentFile=@REPO_DIR@/.env.postgres`) | `.env.postgres.example` |
| `.env.n8n` | optional `imp-n8n` only (`EnvironmentFile=@REPO_DIR@/.env.n8n`); its start step hands the `DB_POSTGRESDB_*` values to `imp-postgres` to create or update the n8n role | `.env.n8n.example` |
| `.env.forgejo` | optional `imp-forgejo` only (`EnvironmentFile=@REPO_DIR@/.env.forgejo`); its start step hands the `FORGEJO__database__*` values to `imp-postgres` to create or update the Forgejo role; `scripts/forgejo-admin.sh` reads the `FORGEJO_ADMIN_*` values. Created by `install.sh --with-forgejo` with random secrets if missing | `.env.forgejo.example` |

The app never sees `POSTGRES_PASSWORD`, and the database container never sees the session secret or the bootstrap admin password. `install.sh` and `start.sh` enforce this. The important groups:

| Group | Variables |
|---|---|
| Database (app, `.env`) | `IMP_DB_HOST=127.0.0.1`, `IMP_DB_PORT=5432`, `IMP_DB_NAME=imp`, `IMP_DB_USER=imp`, `IMP_DB_PASSWORD`, `IMP_TEST_DB_NAME=imp_test` |
| PostgreSQL container (`.env.postgres`) | `POSTGRES_PASSWORD` (superuser), plus `IMP_DB_NAME`, `IMP_DB_USER` and `IMP_DB_PASSWORD`, which must match `.env`. The app role `IMP_DB_USER` and database `IMP_DB_NAME` are created from the `IMP_DB_*` values on the first start of an empty volume only; changing `IMP_DB_PASSWORD` later needs `ALTER ROLE` or a purge. |
| App | `IMP_API_PORT`, `IMP_WEB_PORT`, `IMP_SESSION_SECRET`, `IMP_LOG_LEVEL`, `IMP_NODE_ENV`, `IMP_PUBLIC_API_BASE_URL`, `IMP_CORS_ORIGINS=http://localhost:28600` (only for other front ends calling cross-origin; same-origin and LAN addresses need no entry) |
| Serving and docs | `IMP_API_DOCS=1` serves Swagger UI (`/docs`) and `/openapi.json`; default off in every environment, including production (`.env.example` sets it for development). `IMP_WEB_PORT` (default 28600) is the web UI port. `IMP_WEB_DIST` overrides the path of the built web UI (default `src/web/dist`). `IMP_WEB_LISTEN` is internal: `scripts/dev-entrypoint.sh` sets it to 1 so the process also listens on `IMP_WEB_PORT`; do not set it yourself (default off, so a second instance such as the test API does not bind `IMP_WEB_PORT`). `IMP_TEST_HOOKS=1` enables the test-only route `POST /api/v1/ci/__test/reset-caches` (clears in-memory caches and throttles); `scripts/test.sh` sets it for the test API only, never set it in a real install (default off: the route answers 404) |
| Security | `IMP_LOGIN_MAX_ATTEMPTS=10` (failures per IP + email per window). `IMP_LOGIN_MAX_ATTEMPTS_PER_IP` (failed logins per IP across all emails within the window; default 5 x `IMP_LOGIN_MAX_ATTEMPTS`, so 50). `IMP_LOGIN_WINDOW_MINUTES` (rate-limit window in minutes; default 15). The three limits take whole numbers above 0; anything else falls back to the default. Attempts are stored in the `login_attempt` table, so limits survive restarts and are shared. `IMP_TRUSTED_PROXY=1` trusts `X-Forwarded-For` / `X-Forwarded-Proto` from a reverse proxy you control (default off: the headers are ignored). `IMP_OUTBOUND_BLOCK_PRIVATE=1` makes outbound calls to n8n and Git targets also refuse loopback, RFC 1918 and IPv6 ULA addresses (link-local and cloud metadata addresses are always blocked); leave it unset when using the bundled loopback n8n/Forgejo (see [Outbound safety](#outbound-safety)) |
| Bootstrap admin | `IMP_BOOTSTRAP_ADMIN_EMAIL=admin@example.com`, `IMP_BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters) |
| Execution adapter (app, `.env`, optional) | `IMP_SECRET_<NAME>` (one per execution target, e.g. `IMP_SECRET_N8N_DEV`: the n8n API key), `IMP_EXECUTION_SYNC_MINUTES=15` (`0` = no background sync), `IMP_ADAPTER_TIMEOUT_MS=10000`, `IMP_MANUAL_REFRESH_THROTTLE_MS=30000` (minimum time between manual Refresh calls to n8n), `IMP_MAX_CONCURRENT_JOBS=4` (generate and deploy runs at once per app instance; each holds one database connection for its lock, capped at 12 so it stays well below the pool size of 20; further runs wait in memory) |
| n8n container (`.env.n8n`, optional) | `N8N_ENCRYPTION_KEY` (32+ random characters, keep it stable), `DB_POSTGRESDB_DATABASE=n8n`, `DB_POSTGRESDB_USER=n8n`, `DB_POSTGRESDB_PASSWORD`, and for `n8n-admin.sh` `IMP_N8N_OWNER_EMAIL` (default `owner@imp.local`), `IMP_N8N_OWNER_PASSWORD` (8-64 characters, one digit, one capital), `IMP_N8N_OWNER_FIRST_NAME` (`IMP`), `IMP_N8N_OWNER_LAST_NAME` (`Owner`); missing owner values are generated and appended by the script. Database and role must differ from `IMP_DB_NAME` / `IMP_DB_USER` |
| Forgejo container (`.env.forgejo`, optional) | `FORGEJO__database__NAME=forgejo`, `FORGEJO__database__USER=forgejo`, `FORGEJO__database__PASSWD`, `FORGEJO__security__SECRET_KEY` and `FORGEJO__security__INTERNAL_TOKEN` (32+ random characters each; keep `SECRET_KEY` stable), and for `forgejo-admin.sh` `FORGEJO_ADMIN_USER=imp-admin` (not `admin`, which Forgejo reserves), `FORGEJO_ADMIN_PASSWORD`, `FORGEJO_ADMIN_EMAIL`. Database and role must differ from the IMP and n8n ones. `FORGEJO__SECTION__KEY` variables are written into Forgejo's `app.ini` on every start |
| Git target token (app, `.env`, optional) | `IMP_SECRET_<NAME>`, e.g. `IMP_SECRET_FORGEJO_DEV`: a Forgejo access token for IMP's Git target (see [Using it as a Git target from IMP](#using-it-as-a-git-target-from-imp)) |

Replace every `change-me…` placeholder before real use. The database connection has no fallbacks: a missing `IMP_DB_*` variable stops the process at startup.

[↑ Back to TOC](#table-of-contents)

### Rotating a secret

1. Edit the value in `.env` (or `.env.postgres` for the superuser password; `IMP_DB_PASSWORD` goes in both).
2. `./scripts/restart.sh` — the containers re-read their env files on start.

The `credential_location` rows are unchanged. To rotate the *name* of the env var (rare), edit the `credential_location` row in the UI or via REST and add the new variable to `.env`.

For the bundled n8n, run `./scripts/n8n-admin.sh --rotate-key`: it creates a new key, saves it in `.env`, restarts `imp-dev` and deletes the old `IMP` key in n8n. For any other n8n, create a new key in n8n, put it in the same `IMP_SECRET_…` variable in `.env`, run `./scripts/restart.sh`, press **Test connection** on the target, then delete the old key in n8n. The n8n role password (`DB_POSTGRESDB_PASSWORD` in `.env.n8n`) is re-applied on every `imp-n8n` start, so a restart is enough. Never rotate `N8N_ENCRYPTION_KEY`.

To rotate a Forgejo access token, generate a new one (see [Admin account and access token](#admin-account-and-access-token)), put it in the same `IMP_SECRET_…` variable in `.env`, run `./scripts/restart.sh`, then delete the old token in Forgejo (**Settings › Applications**). The Forgejo role password (`FORGEJO__database__PASSWD` in `.env.forgejo`) is re-applied on every `imp-forgejo` start, so a restart is enough. Do not rotate `FORGEJO__security__SECRET_KEY`.

[↑ Back to TOC](#table-of-contents)

### Production hardening

- Set `IMP_NODE_ENV=production`: the session cookie becomes `Secure`. Leave `IMP_API_DOCS` unset so `/docs` and `/openapi.json` return 404 (they are off by default in every environment).
- Unsafe requests (POST/PUT/PATCH/DELETE) must carry an `Origin` (or `Referer`) that is same-origin or listed in `IMP_CORS_ORIGINS`, otherwise 403 `origin_not_allowed`; session-cookie requests with neither header get 403 `origin_required`. `IMP_CORS_ORIGINS` is only needed for other front ends calling cross-origin; LAN addresses of the web port need no entry. Scripts that use the session cookie must send an allowed `Origin` header; Bearer-token requests without the cookie are unaffected. The origin of `IMP_PUBLIC_API_BASE_URL` is always allowed (set it to the public URL behind a reverse proxy).
- Behind a reverse proxy you control, set `IMP_TRUSTED_PROXY=1`; otherwise `X-Forwarded-*` headers are ignored. IMP takes the client address from the rightmost `X-Forwarded-For` entry (the one the proxy appended), so the proxy must append the peer address (nginx `$proxy_add_x_forwarded_for`, Caddy and Traefik do by default) and there must be exactly one proxy hop in front of IMP. With more hops (a CDN in front of the proxy), every user would share one address and so one per-address limit; with the app port also reachable directly, the header could be forged. Users behind one NAT address also share the per-address limit (`IMP_LOGIN_MAX_ATTEMPTS_PER_IP`).
- Base URLs of n8n and Git targets must use https unless the host is loopback. Consider `IMP_OUTBOUND_BLOCK_PRIVATE=1` when no bundled loopback n8n/Forgejo is used. Details: [Outbound safety](#outbound-safety).
- A workflow generated into n8n is overwritten only if IMP created it. A project can only be approved by its integration manager or an admin, and granting a project role that includes the export permission requires the integration manager (or an admin).
- IMP makes no outbound calls to the systems it documents. The only outbound calls are the optional execution adapter's, and only to the base URLs of configured execution targets (n8n's `/api/v1`), with a timeout, a 5 MB response cap and no redirects followed. If you restrict egress, allow just those hosts.
- Put a production n8n behind https and set its `N8N_SECURE_COOKIE=true`; the bundled unit uses plain http on loopback for dev only.

[↑ Back to TOC](#table-of-contents)

### Outbound safety

Every call IMP makes to an n8n or a Git host (`src/shared/net.ts`, used by `src/adapters/n8n.ts`, `gitHost.ts` and `git.ts`) is checked twice.

- **When you save a target (transport rule, `422` otherwise):** the base or remote URL must use `https`. Plain `http` is accepted only for a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`). An **n8n execution target** may also use `http` to a private IP literal (RFC 1918, carrier-grade NAT or IPv6 ULA), for an n8n on the same LAN or container network; a Git target or Git host API may not.
- **Before every request:** the host name is resolved (all addresses) and the call is refused when any address is link-local (including the cloud metadata address `169.254.169.254`), unspecified, multicast or reserved. This also covers such addresses written as IPv4-mapped, NAT64 or 6to4 IPv6 and as decimal, octal or hex IPv4. It is always on and cannot be switched off.
- **`IMP_OUTBOUND_BLOCK_PRIVATE=1`** additionally refuses loopback, RFC 1918, carrier-grade NAT and IPv6 ULA addresses. Use it when every target is a public host. Leave it unset (the default) when you use the bundled loopback n8n or Forgejo.

The address check runs before the request and the HTTP client resolves the name again, so a DNS answer that changes in between (rebinding) is not covered; restrict egress at the network level as well.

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

## Execution adapter (n8n)

Phase 1 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-1-link-and-observe): an optional link from each flow to the n8n workflow that implements it, per environment, with the runs n8n reports shown as "observed in n8n". IMP never runs or schedules anything in n8n. It reads, and since Phase 4 it can also deploy a reviewed workflow (see [Generate and deploy](#generate-and-deploy)). It works with any reachable n8n (Community edition is enough, the public API must be on), with or without the bundled container below. Plan one n8n instance per environment.

[↑ Back to TOC](#table-of-contents)

### Switching it on

1. A platform admin opens **Admin › Settings** and presses **Switch on** under **Execution adapter (n8n)** (or `PATCH /api/v1/settings` with `{"executionAdapterEnabled": true}`). It is off by default; the change is audited.
2. While it is off, users see nothing new, the flow adapter routes answer `409 execution_adapter_disabled` and the background sync does nothing. Links and cached runs are kept and reappear when it is switched on again.
3. Admins may add execution targets under **Admin › Execution targets** before switching it on.

The tables come from migration `0002_execution_adapter.sql`, applied like every other migration on start.

[↑ Back to TOC](#table-of-contents)

### Execution targets and API keys

An execution target is one n8n instance. For the bundled n8n, `./scripts/n8n-admin.sh` does all of the following automatically (see [n8n-admin.sh](#n8n-adminsh)). For any other instance:

1. In n8n, create an API key (**Settings → n8n API**).
2. Put it in the app's `.env` under a name that starts with `IMP_SECRET_` and uses only `A–Z`, `0–9` and `_`, for example:

   ```sh
   IMP_SECRET_N8N_DEV=<the n8n API key>
   ```

3. Apply it with `./scripts/restart.sh` (the app reads `.env` only on start).
4. In **Admin › Execution targets**, press **New target**: a name, the base URL (`https`, or `http` only when the host is loopback; without `/api`, user name, query or fragment), the variable name (`IMP_SECRET_N8N_DEV`) and optionally a client to restrict it to. **Test connection** checks the URL and the key; the target shows **key set** once the variable is present.

The database holds only the variable name; the key value never reaches the database, the API, the UI or the audit log. Treat an n8n API key as powerful: it can create workflows that run code, which is why only platform admins manage targets and only integration managers link workflows.

[↑ Back to TOC](#table-of-contents)

### Background sync and limits

| Variable (`.env`) | Default | Effect |
|---|---|---|
| `IMP_EXECUTION_SYNC_MINUTES` | `15` | Minutes between background syncs of every active link on an active target. `0` turns the background sync off; **Refresh** on a flow still works. The sync is skipped while the adapter is switched off |
| `IMP_ADAPTER_TIMEOUT_MS` | `10000` | Timeout of each call to n8n. An invalid or non-positive value falls back to `10000` |

Per sync and link, IMP reads the workflow (name, active state, last change) and its runs newest first, 100 per page, until it reaches runs it already has (at most 5 pages). It re-reads up to 10 cached runs that are still running or waiting but have dropped out of that window, fetches the error message of up to 5 new failed runs, and keeps the newest 500 runs per link in `execution_observation`. Responses over 5 MB are refused and redirects are not followed. Cached runs are not audited; a newer successful run updates `flow.verified_working_at_UTC`, which is. Links of archived flows or projects, of archived targets, and of targets since restricted to another client are not synced. Failures are recorded on the link (`last_sync_ok`, `last_sync_message`; the message never names the secret variable, which only admins see under **Test connection**) and logged as `execution sync failed`; follow them with `./scripts/logs.sh`.

[↑ Back to TOC](#table-of-contents)

### Bundled n8n container (optional)

For dev and self-hosting, IMP can run its own n8n in the pod. Production usually points at a customer-owned n8n instead.

- **Enable:** `cp .env.n8n.example .env.n8n` and set `N8N_ENCRYPTION_KEY` to a stable random value of at least 32 characters (for example `openssl rand -hex 32`) and `DB_POSTGRESDB_PASSWORD`. Then run `./scripts/install.sh --with-n8n` and `./scripts/restart.sh`, then `./scripts/n8n-admin.sh` to wire it into IMP (see below). n8n runs as `imp-n8n` in `imp-pod`, pinned to `docker.io/n8nio/n8n:2.46.5`.
- **UI and public API:** `http://127.0.0.1:28604`, loopback only, published by the pod drop-in `quadlet/imp-pod.pod.d/50-imp-n8n.conf`.
- **Wire it into IMP (main path):** `./scripts/n8n-admin.sh` sets up the owner, creates a read-only API key, saves it as `IMP_SECRET_N8N_DEV`, creates the **Bundled n8n** target, tests it and switches the adapter on (see [n8n-admin.sh](#n8n-adminsh)).
- **Manual fallback (and for other n8n instances):** create the owner account on the first visit, then an API key under **Settings → n8n API**. Put it in `.env` as, for example, `IMP_SECRET_N8N_DEV` and restart. In IMP the target's base URL is `http://127.0.0.1:28604` (same pod).
- **Data:** its own database `n8n` and role `n8n` on the shared `imp-postgres` (no superuser, and it cannot connect to the `imp` database), created or updated idempotently on every `imp-n8n` start by `/usr/local/bin/imp-ensure-n8n-db` in the `imp-postgres` image. Files live in the `imp-n8n-data` volume. Everything runs in UTC.
- **Encryption key:** keep `N8N_ENCRYPTION_KEY` stable and backed up; losing or changing it makes every credential stored in n8n unreadable.
- **Backup:** `pg_dump` of the `n8n` database (see [Logical backup](#logical-backup-preferred)).
- **Disable:** `./scripts/install.sh` without a flag leaves n8n as it is; `./scripts/install.sh --without-n8n` removes its units and keeps its data. Run `./scripts/restart.sh` after either change.
- **Uninstall:** `./scripts/uninstall.sh` removes the `imp-n8n` container and the n8n image; only `--purge` deletes the `imp-n8n-data` volume and the `n8n` database.
- **License:** n8n is under the Sustainable Use License (fair-code, not open source); check it before shipping n8n to others.

Status: `systemctl --user status imp-n8n.service`, health check `podman healthcheck run imp-n8n` (`/healthz`).

[↑ Back to TOC](#table-of-contents)

## Git host (Forgejo, optional)

Phase 2 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-2-version-and-snapshot) keeps released design versions and exported workflows in Git. Any Git host reachable over HTTPS works (GitHub, GitLab, a customer's own Forgejo); for dev and self-hosting, IMP can also run its own Forgejo in the pod. Forgejo 15 is the current LTS line; the unit pins `codeberg.org/forgejo/forgejo:15.0.12-rootless`.

[↑ Back to TOC](#table-of-contents)

### Enabling the bundled Forgejo

```sh
./scripts/install.sh --with-forgejo   # creates .env.forgejo with random secrets if missing, pulls the image
./scripts/restart.sh                  # recreates the pod so it publishes 127.0.0.1:28605
./scripts/forgejo-admin.sh            # creates the admin account from .env.forgejo
```

- Runs as `imp-forgejo` in `imp-pod`, as the image's unprivileged user `git` (uid 1000 in the rootless user namespace).
- **UI, API and HTTP Git:** `http://127.0.0.1:28605` on the host, loopback only, published by the pod drop-in `quadlet/imp-pod.pod.d/60-imp-forgejo.conf`. Forgejo's `ROOT_URL` is `http://localhost:28605/`, so clone URLs shown in the UI use `localhost`.
- **Settings:** fixed in `quadlet/imp-forgejo.container` as `FORGEJO__SECTION__KEY` environment variables, which the image writes into `app.ini` on every start: PostgreSQL on `127.0.0.1:5432`, HTTP port 28605, SSH off (HTTP Git only), web installer locked (`INSTALL_LOCK=true`), registration off, sign-in required to view, new repositories private, `TZ=UTC`. Offline mode is on, Gravatar and federation are off and the update checker is disabled, so Forgejo makes no outbound calls of its own.
- **Config file:** the rootless image keeps `app.ini` at `/var/lib/gitea/custom/conf/app.ini`, inside the `imp-forgejo-data` volume, so it persists together with the secrets Forgejo generates on first start (JWT secrets).
- Status: `systemctl --user status imp-forgejo.service`, logs `./scripts/logs.sh forgejo`, health check `podman healthcheck run imp-forgejo` (`/api/healthz`).
- **License:** Forgejo is under GPL-3.0-or-later. It runs as a separate program that IMP talks to over HTTP and Git, so IMP's AGPL-3.0-or-later license is unaffected; if you ship the Forgejo image to others, the GPL's source-offer terms apply to it.

[↑ Back to TOC](#table-of-contents)

### Admin account and access token

`./scripts/forgejo-admin.sh` creates the admin (`FORGEJO_ADMIN_USER`, default `imp-admin`; `admin` is reserved by Forgejo) with `FORGEJO_ADMIN_PASSWORD` and `FORGEJO_ADMIN_EMAIL` from `.env.forgejo`. Re-running it is safe; `--reset-password` sets the password from the file again. The password reaches the container in an environment variable, but the Forgejo CLI takes it as a flag, so it shows in the process list while the command runs. Change it in the UI afterwards if that matters on your host.

Create an access token for IMP, either in the UI (**Settings › Applications › Generate new token**, permission *repository: read and write*) or with the CLI:

```sh
podman exec imp-forgejo forgejo admin user generate-access-token \
  --username imp-admin --token-name imp --scopes write:repository --raw
```

`write:repository` is enough to clone, fetch and push to existing repositories. Creating repositories through the API also needs `write:user` (for the user's own repositories) or `write:organization` (for an organisation's); otherwise create the repository in the UI first. Prefer a dedicated non-admin Forgejo user for IMP in shared setups and give it only the repositories it needs.

[↑ Back to TOC](#table-of-contents)

### Using it as a Git target from IMP

Put the token in `.env` as an `IMP_SECRET_…` variable, for example `IMP_SECRET_FORGEJO_DEV=<token>`, and run `./scripts/restart.sh`. IMP stores only the variable name, never the token. In IMP's Git target, use the in-pod remote URL (IMP runs in the same pod, so `127.0.0.1` reaches Forgejo directly):

```text
http://127.0.0.1:28605/<owner>/<repo>.git
```

For example `http://127.0.0.1:28605/imp-admin/acme-integrations.git`, with the target's user name set to the Forgejo account that owns the token (for example `imp-admin`) and its token secret name set to `IMP_SECRET_FORGEJO_DEV`. Plain http is fine here because the traffic never leaves the pod; use https for any Forgejo outside the pod.

[↑ Back to TOC](#table-of-contents)

### Data, backup and removal

- **Data:** its own database `forgejo` and role `forgejo` on the shared `imp-postgres` (no superuser, and it cannot connect to the `imp` database), created or updated idempotently on every `imp-forgejo` start by `/usr/local/bin/imp-ensure-forgejo-db` in the `imp-postgres` image (UTF8, schema `public` owned by the role). The Git repositories, LFS objects, `app.ini`, avatars and logs live in the `imp-forgejo-data` volume. Everything runs in UTC.
- **Secret key:** keep `FORGEJO__security__SECRET_KEY` stable and backed up with `.env.forgejo`; it encrypts secrets Forgejo stores in its database (for example 2FA and mirror credentials).
- **Backup:** both parts are needed: a `pg_dump` of the `forgejo` database (see [Logical backup](#logical-backup-preferred)) and an export of the `imp-forgejo-data` volume (see [Volume snapshot](#volume-snapshot-fast-version-locked)), taken together.
- **Disable:** `./scripts/install.sh` without a flag leaves Forgejo as it is; `./scripts/install.sh --without-forgejo` removes its units and keeps its data. Run `./scripts/restart.sh` after either change.
- **Uninstall:** `./scripts/uninstall.sh` removes the `imp-forgejo` container and the Forgejo image; only `--purge` deletes the `imp-forgejo-data` volume and the `forgejo` database.

[↑ Back to TOC](#table-of-contents)

## Drift check in CI

Phase 3 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-3-drift-check) compares each linked n8n workflow with the project's latest design release. It is on while both the execution adapter and the Git target are switched on (Admin › Settings); there is no extra setting and no extra container. Results are refreshed by the background sync (`IMP_EXECUTION_SYNC_MINUTES`), after each release and on **Check now**. A CI pipeline can run it too, over the token-only routes `GET|POST /api/v1/ci/projects/<PROJECT>/drift[/check]` ([API reference](./api-reference.md#ci)).

[↑ Back to TOC](#table-of-contents)

### API token

Create a token under Admin › **API tokens** with scope `drift:check` (and `drift:read` if the pipeline only reads the report), restricted to the client whose repository runs the pipeline. The token is shown once; store it as a secret in the CI system (in Forgejo: repository **Settings › Actions › Secrets**, for example `IMP_TOKEN`). IMP keeps only its SHA-256. Revoke it under Admin › API tokens when the pipeline goes away; a revoked or expired token gets `401` at once.

[↑ Back to TOC](#table-of-contents)

### Forgejo Actions example

Forgejo Actions needs a `forgejo-runner` that runs jobs in containers; IMP does not install one. The runner must reach IMP's API, so set `IMP_URL` (repository **Settings › Actions › Variables**) to an address the job container can reach, not `127.0.0.1`. A workflow such as `.forgejo/workflows/imp-drift.yml` in the client's design repository (IMP does not commit it for you):

```yaml
# Fails the job when a linked n8n workflow drifts from the latest design release.
name: imp-drift
on:
  push:
    tags: ["*-v*"]          # every IMP release tag, e.g. PROJ-01-v3
  schedule:
    - cron: "17 6 * * *"    # and once a day, UTC
  workflow_dispatch: {}
jobs:
  drift:
    runs-on: docker
    container:
      image: docker.io/library/alpine:3.22
    env:
      PROJECT: PROJ-01
    steps:
      - name: Drift check
        env:
          IMP_URL: ${{ vars.IMP_URL }}
          IMP_TOKEN: ${{ secrets.IMP_TOKEN }}
        run: |
          apk add --no-cache curl jq >/dev/null
          curl -sS --fail-with-body -X POST \
            -H "Authorization: Bearer ${IMP_TOKEN}" \
            "${IMP_URL}/api/v1/ci/projects/${PROJECT}/drift/check?failOn=drift" > drift.json
          jq '{ok, status, release: .release.tag, counts}' drift.json
          jq -r '.items[] | select(.status != "in_sync") | "\(.flow_stable_id) \(.environment): \(.status)",
                 (.findings[] | select(.severity != "info") | "  [\(.severity)] \(.rule): \(.message)")' drift.json
          jq -e '.ok' drift.json >/dev/null
```

- `failOn=drift` (default) fails on any error or warning; `failOn=error` lets warnings pass.
- A second run within 30 seconds of the last check of the same project waits for that check to finish and returns its stored report with `throttled: true` instead of checking again.
- The step fails on HTTP errors as well: `401` (token), `403` (scope), `404` (project unknown, archived or of another client) and `409 drift_check_disabled` (an adapter is off).
- Any CI system works the same way: one `POST` with the bearer token, then fail on `.ok == false`.

[↑ Back to TOC](#table-of-contents)

## Generate and deploy

Phase 4 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-4-generate-and-deploy): IMP generates an inactive n8n workflow skeleton for an approved flow and opens it as a pull request on the client's Git target; once it is reviewed and merged, IMP deploys it to the n8n of an environment, from Flow › **Deploy** or from CI. The n8n API keys stay in IMP; the Git host and its runner never hold them. There is no extra container.

[↑ Back to TOC](#table-of-contents)

### Switching it on and the n8n key

- It is on while both the execution adapter and the Git target are switched on (Admin › Settings), like the drift check. Otherwise the `GET` routes answer `enabled: false` and the `POST` routes `409 deploy_disabled`.
- The n8n API key of each target also needs the scopes `workflow:create`, `workflow:update`, `workflow:activate` and `workflow:deactivate`. For the bundled n8n, existing installs create a new key with `./scripts/n8n-admin.sh --rotate-key` (new installs get the scopes from the start). For another n8n, create a key with those scopes next to the read scopes under **Settings → n8n API** and update the `IMP_SECRET_…` variable in `.env`, then `./scripts/restart.sh`.
- The Git target's token needs permission to push branches and open pull requests. For a host that is not derived from an https remote URL, set **API base URL** on the Git target (Admin › Git targets).
- For the first deploy of a flow to an environment there is no link yet. Set **Deploy environment** (for example `DEV`) on the execution target that serves that environment (Admin › Execution targets); at most one active target per client scope and environment. IMP links the new workflow after deploying it. Later deploys update the linked workflow.
- Beyond DEV a deploy needs an approved or locked project. The workflow's endpoint base URLs (`__IMP_BASE_URL__[<endpoint>]__`) are resolved from the environment's documented base URL in the latest design release, so release the design after changing a base URL.

[↑ Back to TOC](#table-of-contents)

### Deploy from CI

Create a token under Admin › **API tokens** with scope `deploy:write` (see [API token](#api-token)), restricted to the client of the repository, and store it as a repository secret, for example `IMP_TOKEN`. The call is `POST /api/v1/ci/projects/<PROJECT>/flows/<FLOW>/deploy` with `{"environment": "DEV", "activate": true}` and an optional `commitSha` (default: the head of the Git target's branch). IMP reads the workflow files from Git itself, so the pipeline sends no workflow JSON. A flow and environment deploy at most once every 30 seconds (`429`); the deploy is recorded as `ci:<token name>`. A workflow such as `.forgejo/workflows/imp-deploy.yml` in the client's repository (IMP does not commit it for you): pushes to `main` that touch `projects/*/src/**` deploy to DEV, and `workflow_dispatch` promotes to another environment.

```yaml
# Deploys merged workflow skeletons through IMP. IMP holds the n8n keys.
name: imp-deploy
on:
  push:
    branches: [main]
    paths: ["projects/*/src/**"]
  workflow_dispatch:
    inputs:
      project:
        description: "Project stable ID, e.g. PROJ-01"
        required: true
      flow:
        description: "Flow stable ID, e.g. FLOW-01"
        required: true
      environment:
        description: "TEST, STG or PROD"
        required: true
        type: choice
        options: [TEST, STG, PROD]
jobs:
  deploy:
    runs-on: docker
    container:
      image: docker.io/library/node:22-alpine   # actions/checkout needs node
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Deploy
        env:
          IMP_URL: ${{ vars.IMP_URL }}
          IMP_TOKEN: ${{ secrets.IMP_TOKEN }}
          PROJECT: ${{ inputs.project }}
          FLOW: ${{ inputs.flow }}
          ENVIRONMENT: ${{ inputs.environment || 'DEV' }}
          SHA: ${{ github.sha }}
          BEFORE: ${{ github.event.before }}
        run: |
          apk add --no-cache curl jq git >/dev/null
          if [ "${{ github.event_name }}" = "push" ]; then
            # Deploy every flow whose files changed in this push.
            files=$(git diff --name-only "${BEFORE}" "${SHA}" -- 'projects/*/src/*.json' | grep -v '\.error\.json$' || true)
          else
            files="projects/${PROJECT}/src/${FLOW}.json"
          fi
          for f in ${files}; do
            p=$(echo "$f" | cut -d/ -f2); n=$(basename "$f" .json)
            curl -sS --fail-with-body -X POST \
              -H "Authorization: Bearer ${IMP_TOKEN}" -H "Content-Type: application/json" \
              -d "{\"environment\":\"${ENVIRONMENT}\",\"commitSha\":\"${SHA}\",\"activate\":true}" \
              "${IMP_URL}/api/v1/ci/projects/${p}/flows/${n}/deploy" | jq '{ok, flow, environment, workflowId, activated}'
          done
```

- The workflow runs on a `forgejo-runner` as described in [Forgejo Actions example](#forgejo-actions-example); `IMP_URL` must be reachable from the job container. The push job checks out the full history because it runs `git diff` between the push's `before` and `sha` to find the changed flows.
- Failures fail the step: `401` (token), `403` (scope), `404` (project or flow unknown, or of another client), `409` (`deploy_disabled`, `deploy_requires_approval`, `no_deploy_target`, `linked_workflow_missing`), `422` (`source_unavailable`, `source_rejected`), `429` (throttled) and `502` (n8n unreachable). A refused activation is not a failure: the step succeeds with `activated: false` and an `activationError`.
- Without CI, press **Deploy** on Flow › **Deploy**. Every attempt, from the UI or CI, is listed under Project › **Deployments** and in the audit log.

[↑ Back to TOC](#table-of-contents)

## Backups

The only volume that needs to survive is `imp-postgres-data` (plus `imp-n8n-data` when the optional n8n is installed; it holds n8n's local files, and `imp-forgejo-data` when the optional Forgejo is installed; it holds the Git repositories). All examples run inside the `imp-postgres` container; the app role and database names come from `.env` (`IMP_DB_USER`, `IMP_DB_NAME`), which the container has in its environment.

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

With the optional bundled n8n, back up its database the same way, as the PostgreSQL superuser over the local socket (the n8n credentials are only in `.env.n8n`), and keep `N8N_ENCRYPTION_KEY` with it:

```sh
podman exec --user postgres imp-postgres pg_dump -d n8n -Fc -f /tmp/n8n.dump
podman cp imp-postgres:/tmp/n8n.dump "n8n-backup-$(date -u +%Y-%m-%d_%H-%M-%S).dump"
podman exec imp-postgres rm /tmp/n8n.dump
```

With the optional bundled Forgejo, dump the `forgejo` database the same way and keep `.env.forgejo` (with `FORGEJO__security__SECRET_KEY`) with it. The Git repositories are not in the database; export the `imp-forgejo-data` volume as well (see [Volume snapshot](#volume-snapshot-fast-version-locked)):

```sh
podman exec --user postgres imp-postgres pg_dump -d forgejo -Fc -f /tmp/forgejo.dump
podman cp imp-postgres:/tmp/forgejo.dump "forgejo-backup-$(date -u +%Y-%m-%d_%H-%M-%S).dump"
podman exec imp-postgres rm /tmp/forgejo.dump
```

[↑ Back to TOC](#table-of-contents)

### Volume snapshot (fast, version-locked)

```sh
./scripts/stop.sh
podman volume export imp-postgres-data --output "imp-postgres-data-$(date -u +%Y-%m-%d_%H-%M-%S).tar"
./scripts/start.sh
```

With the optional Forgejo, export its volume in the same stop window: `podman volume export imp-forgejo-data --output "imp-forgejo-data-$(date -u +%Y-%m-%d_%H-%M-%S).tar"`. Unlike the PostgreSQL tarball it is not tied to a database format, but restore it together with the matching `forgejo` database dump.

Restore into an empty volume with `podman volume import imp-postgres-data <tar>` while the services are stopped. The tarball is tied to the PostgreSQL 18 on-disk format, so don't restore it into a different major version.

[↑ Back to TOC](#table-of-contents)

### What you do NOT need to back up

- `imp-workspace` — only holds ephemeral state.
- The dev image — `./scripts/build.sh` rebuilds it from the working copy.
- `.env`, `.env.postgres`, `.env.n8n` and `.env.forgejo` — gitignored; keep a copy in your offline secret store (for `.env.n8n` this is required: without `N8N_ENCRYPTION_KEY` an n8n backup's credentials are unreadable; likewise keep `FORGEJO__security__SECRET_KEY` from `.env.forgejo`). Never put them under version control.
- `execution_observation` rows — a cache of what n8n reports; the next sync refills it.

[↑ Back to TOC](#table-of-contents)

## PII redaction

There is no REST endpoint for redaction yet; it is a SQL operation that keeps the row, so audit history, RACI assignments and `project_user_role` links stay consistent. Run it inside the PostgreSQL container (`-P pager=off` and `-i` without `-t` keep it non-interactive):

```sh
podman exec -i imp-postgres sh -c 'psql -U "$IMP_DB_USER" -d "$IMP_DB_NAME" -v ON_ERROR_STOP=1 -P pager=off' <<'SQL'
UPDATE app_user SET
  display_name = 'Redacted #' || id,
  email = 'redacted+' || id || '@local.invalid',
  password_hash = '',
  login_enabled = false,
  phone = NULL, org = NULL, department = NULL, notes = NULL,
  redacted_at_UTC = now(),
  archived_at_UTC = now()
WHERE id = 123;
UPDATE user_channel SET archived_at_UTC = now() WHERE user_id = 123 AND archived_at_UTC IS NULL;
UPDATE app_session SET revoked_at_UTC = now() WHERE user_id = 123 AND revoked_at_UTC IS NULL;
SQL
```

A user is one row shared by every project they are on (`project_member`), so redacting it affects all of those projects. To see which projects first: `SELECT project_id FROM project_member WHERE user_id = 123 AND archived_at_UTC IS NULL;`. The statements set `login_enabled = false` and revoke open sessions so the redacted user cannot sign in. Direct SQL bypasses `withAudit`, so record the redaction in your change log. (PostgreSQL folds unquoted `_UTC` column names to lowercase, so the statements work as written.)

[↑ Back to TOC](#table-of-contents)

## Production split

The dev container runs one Bun process that serves the built UI and the API. If you prefer, split them for production into separate Quadlet units in the same pod, all built from one production image, next to `imp-postgres`.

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

- serve it with a small static server from the same image, or
- copy the `dist/` tree into a small static web server image at build time and serve it from a separate container in the pod (no bind mounts).

Either way the web server must proxy `/api/` to `localhost:28601`. This split is optional: the API process can serve the built UI itself.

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

In the dev setup the pod publishes the web UI (28600) on all interfaces and the API (28601) on 127.0.0.1 only. For a production-style setup, publish only the proxy: run an edge proxy container (for example Caddy) in the same pod that publishes 443 with TLS termination, set `IMP_TRUSTED_PROXY=1` and `IMP_PUBLIC_API_BASE_URL` to the public origin, and make the proxy pass the original `Host` so requests stay same-origin (`IMP_CORS_ORIGINS` is only for other front ends calling cross-origin). Containers in the pod share a network namespace, so `localhost:28601` keeps working between them.

[↑ Back to TOC](#table-of-contents)

## Health checks

- API: `GET http://localhost:28601/health` → `{"ok":true}`. No auth required.
- DB: `imp-postgres.container` has `HealthCmd=pg_isready -U postgres -h 127.0.0.1` every 10 s (10 retries, 30 s start period). Check with `podman healthcheck run imp-postgres`.
- Units: `systemctl --user status imp-pod-pod.service imp-postgres.service imp-dev.service` (plus `imp-n8n.service` and `imp-forgejo.service` when the optional n8n or Forgejo is installed).
- Optional n8n: `imp-n8n.container` checks `http://127.0.0.1:28604/healthz` every 15 s. Check with `podman healthcheck run imp-n8n`.
- Optional Forgejo: `imp-forgejo.container` checks `http://127.0.0.1:28605/api/healthz` (database and cache ping) every 15 s. Check with `podman healthcheck run imp-forgejo`.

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

### Upgrade an existing install

Migrations `0006_login_attempts.sql`, `0007_schema_fixes.sql`, `0008_raci_type_spelling.sql` and `0009_flow_implementation_origin.sql` apply automatically when `imp-dev` starts; run `./scripts/restart.sh --build` after pulling the new code.

The first-init script `db/initdb/10-imp-role.sh` now also revokes `CONNECT` and `TEMPORARY` on the app database from `PUBLIC`, so other roles on the server (the optional n8n and Forgejo ones) cannot open it. PostgreSQL runs initdb scripts only on an empty data volume, so an existing install applies the same statements once by hand (replace `imp` with your `IMP_DB_NAME` and `IMP_DB_USER` if you changed them):

```sh
podman exec imp-postgres psql -U postgres -v ON_ERROR_STOP=1 \
  -c 'REVOKE CONNECT, TEMPORARY ON DATABASE imp FROM PUBLIC' \
  -c 'GRANT CONNECT, TEMPORARY ON DATABASE imp TO imp'
```

The statements are safe to run again.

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
- Execution targets → IMP calls the base URL of every active target from inside the pod. Make sure each one is an n8n you mean to reach (the bundled one is `http://127.0.0.1:28604`).
- Git targets → IMP pushes design versions to the configured remotes. The bundled Forgejo (`http://127.0.0.1:28605/…`) keeps them on the box; any other remote sends data off it.
- Database dumps contain all design data → keep them off shared locations and out of git.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
