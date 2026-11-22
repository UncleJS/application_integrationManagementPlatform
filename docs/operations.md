# Operations

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document is for the person running IMP — bringing the pod up, tailing logs, rotating secrets, backing up the database, and planning a production split. Every command here is a `./scripts/*.sh` lifecycle script, a `podman` command or a `systemctl --user` command; the real work always happens inside containers.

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
  - [Webhook secrets](#webhook-secrets)
  - [Production hardening](#production-hardening)
- [Bootstrap admin](#bootstrap-admin)
- [Backups](#backups)
  - [Logical backup (preferred)](#logical-backup-preferred)
  - [Volume snapshot (fast, version-locked)](#volume-snapshot-fast-version-locked)
  - [What you do NOT need to back up](#what-you-do-not-need-to-back-up)
- [PII redaction](#pii-redaction)
- [Watching the scheduler](#watching-the-scheduler)
- [Watching the worker generally](#watching-the-worker-generally)
- [Production split](#production-split)
  - [imp-api.container](#imp-apicontainer)
  - [imp-worker.container](#imp-workercontainer)
  - [imp-web.container](#imp-webcontainer)
  - [imp-migrate.container (one-shot)](#imp-migratecontainer-one-shot)
  - [Build the prod image](#build-the-prod-image)
  - [Reverse proxy (optional)](#reverse-proxy-optional)
- [Health checks](#health-checks)
- [Common operational tasks](#common-operational-tasks)
  - [Reset the database (drop + re-migrate)](#reset-the-database-drop--re-migrate)
  - [Apply a new migration](#apply-a-new-migration)
  - [Re-bootstrap the admin](#re-bootstrap-the-admin)
  - [Look at the audit log](#look-at-the-audit-log)
  - [Drain the job queue manually](#drain-the-job-queue-manually)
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

1. Copy `.env.example` to `.env` in the repo and set at least `IMP_BOOTSTRAP_ADMIN_EMAIL` and `IMP_BOOTSTRAP_ADMIN_PASSWORD`. The `IMP_SYS_*` and `IMP_WEBHOOK_SHARED_SECRET` values in the example match the bundled stub systems.
2. Install and start:

   ```bash
   ./scripts/install.sh
   ./scripts/start.sh
   ```

   `start.sh` prints the URLs. By default the web UI is at `http://localhost:28600` and the API (with its interactive docs at `/docs`) at `http://localhost:28601`. On first start the container runs the database migrations and creates the admin user from the two `.env` values.
3. Optionally load the sample project:

   ```bash
   ./scripts/seed.sh
   ```

   This creates a project named `ACME Sync <number>` with six people, three systems (ACME CRM, ACME Billing, ACME Notifier), their endpoints, three connections, credential locations, one firewall rule, two SoR entries, three mappings with field rules, three flows, and RACI assignments. The CRM and Billing systems point at the stub services that run in the pod. The [user guide](./user-guide.md) uses this project as its running example.

To follow the logs while you work, use `./scripts/logs.sh`. To restart after changing `.env`, use `./scripts/restart.sh`.

[↑ Back to TOC](#table-of-contents)

## Lifecycle scripts reference

All scripts live in `scripts/`, work from any directory (they `cd` to the repo root), support `-h`/`--help`, and are idempotent. Shared names live in `scripts/common.sh`: pod `imp-pod` (unit `imp-pod-pod.service`), containers `imp-mariadb`, `imp-dev`, `imp-stub-crm`, `imp-stub-billing`, image `localhost/imp-dev:latest`, volumes `imp-mariadb-data` and `imp-workspace`, ports 28600 (web) and 28601 (API), test API port 28611. Everything carries the label `io.imp.project=imp`. Script log lines use `yyyy-MM-dd HH:mm:ss`.

[↑ Back to TOC](#table-of-contents)

### install.sh

`./scripts/install.sh [--no-build]`

1. Checks prerequisites: `podman` present and rootless, a working `systemctl --user` session, the repo-local `.env` present (create it with `cp .env.example .env`), and no stale `~/.config/containers/systemd/imp.env` (the repo-local `.env` is the only env file).
2. Builds the image via `build.sh` (skip with `--no-build`) and pulls `docker.io/library/mariadb:12.3` if missing.
3. Renders every unit in `quadlet/` into `~/.config/containers/systemd/`, replacing `@REPO_DIR@` with the checkout path, then runs `systemctl --user daemon-reload`.

It does not start anything; run `./scripts/start.sh` next.

[↑ Back to TOC](#table-of-contents)

### build.sh

`./scripts/build.sh [podman build args]` builds `localhost/imp-dev:latest` from the `Containerfile` and prunes dangling images carrying the project label. The image is based on a pinned UBI 10.3 minimal image, installs Bun 1.4.4 from the release zip (verified against `SHASUMS256`), runs as user `bun` (uid 10001), installs dependencies with `bun install --frozen-lockfile`, then copies `tsconfig*`, `scripts/`, `tests/` and `src/`. Docs are not copied into the image.

[↑ Back to TOC](#table-of-contents)

### start.sh, stop.sh, restart.sh

- `./scripts/start.sh` — `systemctl --user start` for the pod, MariaDB, the stubs and `imp-dev`, then prints the URLs.
- `./scripts/stop.sh` — stops the units. Quadlet removes the containers; images and named volumes are kept, so `start.sh` brings everything back with the same data.
- `./scripts/restart.sh [--build]` — `stop.sh` then `start.sh`; `--build` rebuilds the image first.

After start, the pod publishes only:

- `127.0.0.1:28601` — API + webhook receiver
- `0.0.0.0:28600` — Vite dev server (web UI), reachable from the network; list each address in `IMP_CORS_ORIGINS`

MariaDB (3306) and the stubs (28602, 28603) are reachable only inside the pod.

[↑ Back to TOC](#table-of-contents)

### logs.sh

`./scripts/logs.sh [unit|all] [--no-follow] [journalctl args]` wraps `journalctl --user -o short-iso`. The default unit is `imp-dev`.

```sh
./scripts/logs.sh                       # follow imp-dev
./scripts/logs.sh imp-mariadb           # follow MariaDB
./scripts/logs.sh imp-stub-crm          # follow the CRM stub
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

- Connects at UTC and creates `schema_migrations(name, applied_at_UTC)` if missing.
- Lists `src/db/migrations/*.sql` in name order (`0001_initial.sql`, `0002_security_api.sql`, `0003_engine.sql`, …) and skips files already recorded.
- Splits each file into statements (respecting comments and quoted strings) and applies them one at a time.
- Records the file name on success; on failure it records nothing and exits non-zero.

Migrations also run automatically every time `imp-dev` starts. Because the source is baked into the image, a new migration file needs a rebuild first (see [Apply a new migration](#apply-a-new-migration)).

[↑ Back to TOC](#table-of-contents)

### seed.sh

Runs `scripts/seed-acme.ts` inside `imp-dev`. It logs in as the bootstrap admin and POSTs the ACME Sync sample project through the public REST API. The project name gets a timestamp suffix, so re-running creates a new project.

[↑ Back to TOC](#table-of-contents)

### test.sh

`./scripts/test.sh [bun test args]` runs the suite against a separate database, never the dev one:

1. Creates `IMP_TEST_DB_NAME` (default `imp_test`; must end in `_test`) as MariaDB root inside `imp-mariadb` and grants the app user on it.
2. Applies the migrations to it.
3. Starts a second API (pod-internal port 28611) and worker inside `imp-dev` with `IMP_DB_NAME=imp_test`, a random per-run webhook secret and a low login rate limit.
4. Runs `bun test`, then stops the test API and worker (also on failure or Ctrl-C).

[↑ Back to TOC](#table-of-contents)

### lock.sh

`./scripts/lock.sh [--fresh]` regenerates `bun.lock` in a throwaway container made from the dev image, using `podman cp` (no bind mounts). Commit the new `bun.lock` and rebuild.

[↑ Back to TOC](#table-of-contents)

### uninstall.sh

`./scripts/uninstall.sh [--purge] [--remove-quadlets]`

By default it stops the services, runs `systemctl --user reset-failed` for them, and removes the containers, the pod, the repo's images (and dangling layers and build cache), the pulled base images (MariaDB, UBI) unless another container still uses them, networks and secrets created by the repo, and any files the scripts wrote under `$HOME`. It keeps the volumes and the Quadlet units and says so.

- `--purge` also removes the volumes `imp-mariadb-data` and `imp-workspace`. **This drops the database.**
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

When `imp-dev` starts, `scripts/dev-entrypoint.sh` waits for MariaDB, applies migrations, runs the bootstrap admin, and then runs the API, the worker and Vite (port 28600) side by side. It forwards SIGTERM/SIGINT to the children; if any child exits, it stops the others and exits non-zero so systemd (`Restart=on-failure`) restarts the container. `StopTimeout=45` gives the worker time to finish or release its current job.

MariaDB keeps its data in the `imp-mariadb-data` volume across restarts. The stubs keep state in memory only, so a restart resets them (they also accept `POST /__reset`).

[↑ Back to TOC](#table-of-contents)

## Quadlet unit layout

The unit files live in the repo at `quadlet/`:

```
imp-pod.pod                  # pod; publishes 0.0.0.0:28600 (web) and 127.0.0.1:28601 (API) only
imp-mariadb.container        # docker.io/library/mariadb:12.3, --default-time-zone=+00:00, health check
imp-dev.container            # localhost/imp-dev:latest; api + worker + web + migrate + bootstrap
imp-stub-crm.container       # same image, Exec=bun run src/stubs/crm/index.ts (port 28602)
imp-stub-billing.container   # same image, Exec=bun run src/stubs/billing/index.ts (port 28603)
imp-workspace.volume         # mounted at /workspace-state in imp-dev
imp-mariadb-data.volume      # mounted at /var/lib/mysql in imp-mariadb
```

```mermaid
flowchart TB
  subgraph pod["imp-pod (127.0.0.1:28600, 127.0.0.1:28601)"]
    dev["imp-dev :28600 web, :28601 API"]
    db[("imp-mariadb :3306")]
    crm["imp-stub-crm :28602"]
    bill["imp-stub-billing :28603"]
  end
  dev --> db
  dev --> crm
  dev --> bill
  db --- vol1[["imp-mariadb-data"]]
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
- `credential_location.env_var_name` = `IMP_SYS_A_API_KEY` (must match `^IMP_SYS_[A-Z0-9_]+$`; the API returns 422 otherwise, and the engine refuses other names)

At run time, the engine reads `process.env[envVarName]`. The value never round-trips through MariaDB, and the API never returns it.

[↑ Back to TOC](#table-of-contents)

### Where the values live

In the repo-local `.env` in the working copy, which is gitignored. Every unit (`imp-dev`, `imp-mariadb`, `imp-stub-*`) loads it with `EnvironmentFile=@REPO_DIR@/.env`.

`.env.example` is the committed template. The important groups:

| Group | Variables |
|---|---|
| Database (app) | `IMP_DB_HOST`, `IMP_DB_PORT`, `IMP_DB_NAME=imp`, `IMP_DB_USER`, `IMP_DB_PASSWORD` (must equal `MARIADB_PASSWORD`), `IMP_TEST_DB_NAME=imp_test` |
| MariaDB container | `MARIADB_ROOT_PASSWORD`, `MARIADB_DATABASE`, `MARIADB_USER`, `MARIADB_PASSWORD` |
| App | `IMP_API_PORT`, `IMP_WEB_PORT`, `IMP_SESSION_SECRET`, `IMP_LOG_LEVEL`, `IMP_NODE_ENV`, `IMP_PUBLIC_API_BASE_URL`, `IMP_CORS_ORIGINS=http://localhost:28600` |
| Security | `IMP_LOGIN_MAX_ATTEMPTS=10` (failures per IP + email per 15 minutes) |
| Worker | `IMP_WORKER_LEASE_SECONDS=300`, `IMP_WORKER_MAX_ATTEMPTS=3`, `IMP_WORKER_SHUTDOWN_TIMEOUT_MS=30000` |
| Outbound calls | `IMP_OUTBOUND_ALLOWLIST=localhost:28602,localhost:28603`, `IMP_OUTBOUND_TIMEOUT_MS=10000`, `IMP_OUTBOUND_MAX_BYTES=5242880` |
| Bootstrap admin | `IMP_BOOTSTRAP_ADMIN_EMAIL=admin@example.com`, `IMP_BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters) |
| Stubs | `IMP_STUB_CRM_URL`, `IMP_STUB_BILLING_URL` |
| Seed / system secrets | `IMP_SYS_A_API_KEY`, `IMP_SYS_B_API_KEY`, `IMP_SYS_C_API_KEY` |
| Webhooks | `IMP_WEBHOOK_SHARED_SECRET` |

Replace every `change-me…` placeholder before real use. The database connection has no fallbacks: a missing `IMP_DB_*` variable stops the process at startup.

[↑ Back to TOC](#table-of-contents)

### Rotating a secret

1. Edit the value in `.env`.
2. `./scripts/restart.sh` — the containers re-read `.env` on start.

The `credential_location` rows are unchanged. To rotate the *name* of the env var (rare), edit the `credential_location` row in the UI or via REST and add the new variable to `.env`.

[↑ Back to TOC](#table-of-contents)

### Webhook secrets

Inbound `POST /api/v1/webhooks/:projectId/:endpointId` requests must carry `x-imp-signature: sha256=<hex HMAC-SHA256(secret, envCode + "." + rawBody)>`, where `envCode` is the `x-imp-environment` header (default `DEV`). The secret is the value of the env var named in `endpoint.webhook_secret_env_var` (must match `^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$`), falling back to `IMP_WEBHOOK_SHARED_SECRET`. The shared fallback only works for non-PROD environments: a PROD request verified with it returns 403 `webhook_prod_requires_endpoint_secret`, so give every endpoint that receives PROD traffic its own `IMP_WEBHOOK_<NAME>` variable. With no secret configured the route returns 503 `webhook_not_configured`; a bad signature returns 401.

To rotate: update the value in `.env`, `./scripts/restart.sh`, and give the new secret to the upstream system that posts to the webhook. To isolate one sender, set a dedicated `IMP_WEBHOOK_<NAME>` variable and put its name on that endpoint.

[↑ Back to TOC](#table-of-contents)

### Production hardening

- Set `IMP_NODE_ENV=production`: the session cookie becomes `Secure`, and `/docs` and `/openapi.json` return 404.
- Set `IMP_CORS_ORIGINS` to the real web origin; unsafe requests from other origins get 403 `origin_not_allowed`.
- Keep `IMP_OUTBOUND_ALLOWLIST` limited to the internal `host:port` pairs the connectors must reach; public addresses are allowed, private and metadata ranges are blocked unless listed.
- For application secrets, add a Vault sidecar in the same pod and extend `src/engine/resolve.ts` with a `vault:` store-location reader. The DB and UI don't change.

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

The only volume that needs to survive is `imp-mariadb-data`.

[↑ Back to TOC](#table-of-contents)

### Logical backup (preferred)

Run `mariadb-dump` inside the MariaDB container (the root password comes from the container's own environment):

```sh
podman exec imp-mariadb sh -c \
  'mariadb-dump --single-transaction --routines --triggers --quick --default-character-set=utf8mb4 \
     -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' \
  > "imp-backup-$(date -u +%Y-%m-%d_%H-%M-%S).sql"
```

Restore:

```sh
podman exec -i imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' \
  < imp-backup-2026-11-21_14-05-09.sql
```

This produces a portable SQL file you can restore into another MariaDB version, and `--single-transaction` keeps it consistent while writes are happening.

[↑ Back to TOC](#table-of-contents)

### Volume snapshot (fast, version-locked)

```sh
./scripts/stop.sh
podman volume export imp-mariadb-data --output "imp-mariadb-data-$(date -u +%Y-%m-%d_%H-%M-%S).tar"
./scripts/start.sh
```

Restore into an empty volume with `podman volume import imp-mariadb-data <tar>` while the services are stopped. The tarball is tied to the MariaDB 12.3 on-disk format, so don't restore it into a different major version.

[↑ Back to TOC](#table-of-contents)

### What you do NOT need to back up

- `imp-workspace` — only holds ephemeral state.
- The dev image — `./scripts/build.sh` rebuilds it from the working copy.
- `.env` — gitignored; keep a copy in your offline secret store. Never put it under version control.

[↑ Back to TOC](#table-of-contents)

## PII redaction

There is no REST endpoint for redaction yet; it is a SQL operation that keeps the row, so audit history, RACI assignments and `project_person` links stay consistent. Run it inside the MariaDB container:

```sh
podman exec -i imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"' <<'SQL'
UPDATE person SET
  full_name = CONCAT('Redacted #', id),
  email = NULL, phone = NULL, channel = NULL, org = NULL, department = NULL,
  notes = NULL,
  redacted_at_UTC = UTC_TIMESTAMP(6)
WHERE id = 123;
SQL
```

A client or global person (`scope_type` `client` or `global`) is one row shared by every project it is a member of (`project_person_member`), so redacting it affects all of those projects. To see which projects first: `SELECT project_id FROM project_person_member WHERE person_id = 123 AND archived_at_UTC IS NULL;`.

For an app user, the equivalent is to set `email = CONCAT('redacted+', id, '@local.invalid')`, `display_name = CONCAT('Redacted #', id)`, `password_hash = ''`, `redacted_at_UTC = UTC_TIMESTAMP(6)` and `archived_at_UTC = UTC_TIMESTAMP(6)`, and to delete that user's `app_session` rows so open sessions end. Direct SQL bypasses `withAudit`, so record the redaction in your change log.

[↑ Back to TOC](#table-of-contents)

## Watching the scheduler

The scheduler loop in `src/worker/index.ts` runs once a minute on the database's UTC clock. It considers active flows with `trigger_type IN ('schedule','poll')` and a `trigger_cron`, and enqueues them **in the project's DEV environment only**. Supported cron forms are `@minutely`, `@hourly`, `@daily` and `*/N * * * *`, evaluated in UTC. A job is not enqueued if one is already `ready` or `running` for that flow and environment, and the unique `job_queue.schedule_slot` (`<flowId>:<envId>:<yyyyMMddHHmm>`) prevents double-firing within one minute, even with several workers.

The worker logs one JSON line per event (`ts` is ISO 8601 UTC). To verify a scheduled flow is firing:

```sh
./scripts/logs.sh imp-dev | grep -E '"msg":"(scheduler enqueued|outbox)"'
```

You'll see lines like:

```
{"ts":"2026-11-21T14:05:00.012Z","level":"info","msg":"scheduler enqueued","flowId":4,"jobId":91,"slot":"4:13:202611211405"}
{"ts":"2026-11-21T14:05:03.420Z","level":"info","msg":"outbox","id":57,"topic":"flow.finished","payload":{"…":"…"}}
```

If the flow isn't firing:

- Check `trigger_cron` is one of the supported forms.
- Check the project has an active DEV environment.
- Check the readiness report (**Validate** tab) — a run of a flow that isn't ready fails without retry.
- Set `IMP_LOG_LEVEL=debug` to see "scheduler skipped" lines for slots that were already taken.

[↑ Back to TOC](#table-of-contents)

## Watching the worker generally

Log messages to grep for:

- `job claimed` — the job loop took a job off `job_queue`
- `job failed unexpectedly` — an unhandled error in a run
- `reaper recovered jobs` — expired leases were returned to `ready` (or failed after the last attempt)
- `scheduler enqueued` — the scheduler added a job
- `outbox` — the outbox loop published an event (`flow.finished`, `flow.failed`, `job.reaped`); publishing currently means logging
- `imp-worker stopping` / `shutdown timeout; releasing job` — graceful shutdown on SIGTERM; after `IMP_WORKER_SHUTDOWN_TIMEOUT_MS` the current job is released back to the queue

Job failures land in `last_error` on `job_queue`, in `error_summary` on `flow_run`, and as `flow.failed` outbox events. Failed worker jobs are retried with backoff up to `IMP_WORKER_MAX_ATTEMPTS`; see the [engine doc](engine.md) for the rules.

[↑ Back to TOC](#table-of-contents)

## Production split

The dev container runs the API, the worker and Vite in one container. For production, split them into separate Quadlet units in the same pod, all built from one production image.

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

### imp-worker.container

```ini
[Container]
Image=localhost/imp:latest
ContainerName=imp-worker
Pod=imp-pod.pod
Label=io.imp.project=imp
EnvironmentFile=@REPO_DIR@/.env
Exec=bun run src/worker/index.ts
StopTimeout=45
```

[↑ Back to TOC](#table-of-contents)

### imp-web.container

Build the static SPA at image build time with `RUN bun run build:web` (output in `src/web/dist`), then either:

- serve it with `vite preview` from the same image, or
- copy the `dist/` tree into a small static web server image at build time and serve it from a separate container in the pod (no bind mounts).

Either way the web server must proxy `/api/` to `localhost:28601`, as the Vite dev server does today.

[↑ Back to TOC](#table-of-contents)

### imp-migrate.container (one-shot)

A `Type=oneshot` service that runs `bun run scripts/migrate.ts` and exits. Give `imp-api.container` and `imp-worker.container` `Requires=imp-migrate.service` and `After=imp-migrate.service`.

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

The pod publishes 28601 and 28600 on 127.0.0.1 only. To expose IMP to other machines, run an edge proxy container (for example Caddy) in the same pod that publishes 443 with TLS termination, and set `IMP_CORS_ORIGINS` and `IMP_PUBLIC_API_BASE_URL` to the public origin. Containers in the pod share a network namespace, so `localhost:28601` keeps working between them.

[↑ Back to TOC](#table-of-contents)

## Health checks

- API: `GET http://localhost:28601/health` → `{"ok":true}`. No auth required.
- DB: `imp-mariadb.container` has `HealthCmd=healthcheck.sh --connect --innodb_initialized` every 10 s (10 retries, 30 s start period). Check with `podman healthcheck run imp-mariadb`.
- Stubs: `GET http://localhost:28602/health` and `http://localhost:28603/health`, pod-internal only (for example `./scripts/exec.sh curl -s http://localhost:28602/health`).
- Units: `systemctl --user status imp-pod-pod.service imp-mariadb.service imp-dev.service`.

In production, point your monitor at the API `/health` endpoint behind the reverse proxy.

[↑ Back to TOC](#table-of-contents)

## Common operational tasks

[↑ Back to TOC](#table-of-contents)

### Reset the database (drop + re-migrate)

```sh
./scripts/stop.sh
podman volume rm imp-mariadb-data
./scripts/start.sh        # Quadlet re-creates the volume; migrations run on entrypoint
```

Use `./scripts/uninstall.sh --purge` if you also want to drop the images and the workspace volume.

[↑ Back to TOC](#table-of-contents)

### Apply a new migration

1. Add `src/db/migrations/000N_<name>.sql`.
2. `./scripts/restart.sh --build` — rebuilds the image (which copies the new file in); the entrypoint applies it on start.
3. Optionally `./scripts/migrate.sh` to see a clean "skip/apply" log for every file.

[↑ Back to TOC](#table-of-contents)

### Re-bootstrap the admin

The bootstrap script only creates a user if no active user has that email. To reset the admin (this archives the old row; its history stays):

```sh
podman exec imp-mariadb sh -c \
  'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" \
     -e "UPDATE app_user SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE email = '\''admin@example.com'\'' AND archived_at_UTC IS NULL"'
./scripts/restart.sh       # bootstrap runs again and creates a fresh admin
```

[↑ Back to TOC](#table-of-contents)

### Look at the audit log

The UI's **Audit** tab is the easiest interface; it shows the entries for one project (`audit_entry.project_id`). From SQL:

```sh
podman exec imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" -e "
  SELECT occurred_at_UTC, project_id, actor_label, action, entity_type, entity_id
    FROM audit_entry ORDER BY id DESC LIMIT 50"'
```

`occurred_at_UTC` is UTC; the UI converts it to local time.

[↑ Back to TOC](#table-of-contents)

### Drain the job queue manually

If a flow keeps failing, archive the flow in the UI (the scheduler stops enqueuing archived flows, and the engine fails runs of archived flows without retry), then cancel its waiting jobs:

```sh
podman exec imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE" -e "
  UPDATE job_queue SET status = '\''cancelled'\'' WHERE flow_id = 42 AND status = '\''ready'\''"'
```

The worker only claims `ready` jobs, so cancelled ones are ignored. Running jobs finish (or are reaped after their lease expires).

[↑ Back to TOC](#table-of-contents)

## Local-only checklist

Before any action that could send data off the box, **stop and verify**:

- `./scripts/logs.sh` → only reads `journalctl --user`. Fine.
- `./scripts/seed.sh` → POSTs to `http://localhost:28601` inside the pod. Fine.
- `git push` → check the remote (`git remote -v`); it should be the private GitHub repository over SSH (`git@github.com:…`), and pushes go to the `development` branch only.
- `podman push` of any image → **don't**, unless the owner explicitly asks. Images stay on the box.
- Tunnels (ngrok, Cloudflare Tunnel, Tailscale Funnel) → **don't**.
- Outbound connector calls → limited by `safeFetch` and `IMP_OUTBOUND_ALLOWLIST`; only add hosts you intend the engine to reach.

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
