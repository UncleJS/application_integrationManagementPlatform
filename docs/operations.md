# Operations

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

This document is for the person running IMP — bringing the pod up, tailing logs, rotating secrets, backing up the database, and cutting over from dev to a production split. All commands run on the host; nothing here requires logging into a container directly except via `./dev.sh exec`.

Hard rule, repeated from `~/.claude/CLAUDE.md`: **local-only**. No public tunnels, no hosted deploys, no image pushes off this box without explicit user approval at the moment of the action.

## Table of Contents

- [Prerequisites](#prerequisites)
- [`./dev.sh` reference](#devsh-reference)
- [Quadlet unit layout](#quadlet-unit-layout)
- [Secrets](#secrets)
- [Bootstrap admin](#bootstrap-admin)
- [Backups](#backups)
- [PII redaction](#pii-redaction)
- [Watching the scheduler](#watching-the-scheduler)
- [Watching the worker generally](#watching-the-worker-generally)
- [Production split](#production-split)
- [Health checks](#health-checks)
- [Common operational tasks](#common-operational-tasks)
- [Local-only checklist](#local-only-checklist)
- [License](#license)

## Prerequisites

The host needs:

- `podman` (rootless, no daemon)
- `systemd` user services (every modern RHEL has these)
- `git`, a POSIX shell, and `bun` (for invoking Claude Code itself; not required for IMP at runtime)

No Node, no npm, no Python, no extra runtimes on the host. Everything in IMP lives inside its containers.

[↑ Back to top](#table-of-contents)

## `./dev.sh` reference

`./dev.sh` is the only thing you need to interact with IMP day-to-day. The full subcommand surface:

```sh
./dev.sh up           # build image + install quadlet + start pod
./dev.sh down         # stop the services (containers + pod stay around)
./dev.sh restart      # rebuild image + restart imp-dev only
./dev.sh logs [unit]  # tail journalctl for a unit (default: imp-dev)
./dev.sh exec ...     # run a command inside imp-dev
./dev.sh migrate      # apply DB migrations
./dev.sh seed         # POST the ACME sample project via REST
./dev.sh test         # run bun test inside imp-dev
./dev.sh purge        # stop + remove containers + image + named volumes
```

### `up`

1. `guard_env` — fails if the repo-local `.env` is missing or if a stale `~/.config/containers/systemd/imp.env` exists (no host-level env files anywhere).
2. `install_quadlet` — renders every file in `.quadlet/*.{pod,container,volume}` into `~/.config/containers/systemd/`, substituting `@REPO_DIR@` with the absolute path of the working copy. Then `systemctl --user daemon-reload`.
3. `build_image` — `podman build -f Containerfile.dev -t localhost/imp-dev:latest .`. The Containerfile does `microdnf install` of the small util set, installs Bun under `/usr/local/bun`, `COPY`s `src/`, `tests/`, `docs/`, `scripts/`, the configs, then `bun install`. The image runs as user `bun (uid=10001)` for defence-in-depth (the pod is already rootless).
4. `start_units` — starts in order: `imp-pod-pod`, `imp-mariadb`, `imp-stub-crm`, `imp-stub-billing`, `imp-dev`. Systemd handles `After=` / `Requires=` from the Quadlet units, but starting in order is more predictable when reading the journal.

After `up`, the pod publishes:

- `127.0.0.1:28601` — API + webhook receiver
- `127.0.0.1:28600` — Vite dev server (web UI)

Nothing else is reachable from the host.

### `down`

Stops the units. Containers, images, and named volumes are preserved — `./dev.sh up` brings everything back as-is.

### `restart`

Rebuilds the dev image and restarts `imp-dev` only. This is the **dev loop**: edit code, run `./dev.sh restart`, the new image's `COPY` of your source is now running.

`imp-mariadb`, the stubs, and the pod aren't touched, so the DB and stub in-memory state survive a restart.

### `logs [unit]`

`journalctl --user -u <unit>.service -f` — defaults to `imp-dev`. Useful options:

```sh
./dev.sh logs                       # tail imp-dev
./dev.sh logs imp-mariadb           # tail mariadb
./dev.sh logs imp-stub-crm          # tail the CRM stub
```

For a non-streaming look at recent history use `journalctl --user -u imp-dev.service -n 200` directly.

### `exec`

```sh
./dev.sh exec sh                                # interactive shell in imp-dev
./dev.sh exec bun run scripts/seed-acme.ts      # one-off command
./dev.sh exec bun run typecheck                 # tsc --noEmit
```

This is `podman exec -it imp-dev <cmd>`. The shell lands in `/workspace`.

### `migrate`

`bun run scripts/migrate.ts` inside `imp-dev`. The migrator (`scripts/migrate.ts`):

- Creates `schema_migrations(name, applied_at_UTC)` if missing.
- Lists `src/db/migrations/*.sql` in name order.
- Skips files whose name is already in `schema_migrations`.
- Splits each file on `;` (respecting comments and quoted strings) and applies statements one at a time.
- Inserts the file name into `schema_migrations` on success.

`./dev.sh up` runs migrations automatically as part of the dev container entrypoint; `./dev.sh migrate` is for the case where you've added a new migration file and don't want to restart everything.

### `seed`

`bun run scripts/seed-acme.ts` inside `imp-dev`. Logs in as the bootstrap admin and POSTs the ACME sample project through the public REST API. Idempotent-ish — it suffixes the project name with `Date.now()` so re-running creates a new project.

### `test`

`bun test` inside `imp-dev`. The suite resets the DB, bootstraps an admin user, and drives everything via REST. Coverage includes validation, referential integrity, idempotency, transforms, RACI, audit, and a "build a brand-new project end-to-end via REST and run it" genericness test.

### `purge`

Stops everything, removes the Quadlet unit files from `~/.config/containers/systemd/`, removes containers, removes the dev image, removes named volumes (both `imp-workspace`, `imp-mariadb-data`, and the `systemd-imp-*` variants), and `daemon-reload`s. **This drops the database.** Use it when you want a clean slate or when uninstalling.

[↑ Back to top](#table-of-contents)

## Quadlet unit layout

The unit files live in the repo at `.quadlet/`:

```
imp-pod.pod
imp-mariadb.container
imp-dev.container
imp-stub-crm.container
imp-stub-billing.container
imp-workspace.volume
imp-mariadb-data.volume
```

`install_quadlet` renders them into `~/.config/containers/systemd/`, substituting `@REPO_DIR@`. systemd then picks them up via `daemon-reload`.

Editing a unit means re-running `./dev.sh up` (which re-renders) or running `install_quadlet` manually and then `systemctl --user daemon-reload`.

Quadlet generator output (the actual systemd unit files) lives in `~/.config/systemd/user.control/` — you generally don't read them; `journalctl` and `systemctl --user status` are sufficient.

[↑ Back to top](#table-of-contents)

## Secrets

### The pattern

The DB stores **where** a secret lives, not the value:

- `credential_location.store_location` = `env:IMP_SYS_A_API_KEY`
- `credential_location.env_var_name` = `IMP_SYS_A_API_KEY`

At run time, the engine reads `process.env[envVarName]`. The value never round-trips through MariaDB; the API never returns it.

### Where the values live

The repo-local `.env` file in the working copy. This file is `.gitignore`d. The Quadlet `EnvironmentFile=@REPO_DIR@/.env` directive in `imp-dev.container`, `imp-mariadb.container`, `imp-stub-*.container` points every container at it.

`.env.example` is the committed template with placeholders:

```
IMP_DB_PASSWORD=change-me-imp-db-password
MARIADB_ROOT_PASSWORD=change-me-root-password
IMP_SESSION_SECRET=change-me-min-32-chars-of-randomness-here
IMP_BOOTSTRAP_ADMIN_PASSWORD=change-me-admin-password
IMP_SYS_A_API_KEY=acme-crm-secret-key-dev
IMP_SYS_B_API_KEY=acme-billing-secret-key-dev
IMP_SYS_C_API_KEY=acme-notifier-secret-key-dev
IMP_WEBHOOK_SHARED_SECRET=acme-webhook-shared-secret-dev
```

There is no `~/.config/...` env file anywhere. `./dev.sh up`'s `guard_env` actively rejects `~/.config/containers/systemd/imp.env` if it ever shows up (a previous project may have left one — remove it).

### Rotating a secret

1. Edit the value in `.env`.
2. `./dev.sh restart` — restarts `imp-dev`, which re-reads `.env`.

The CONFIG layer (the `credential_location` rows) is unchanged. To rotate the *name* of the env var (rare), edit the `credential_location` row in the UI or via REST and update `.env` to use the new variable name.

### Webhook shared secret

`IMP_WEBHOOK_SHARED_SECRET` is the shared secret for the `x-imp-webhook-secret` header on `POST /webhooks/...`. The webhook route refuses the request if it doesn't match. To rotate: update the value in `.env`, restart, and inform the upstream system that posts to your webhook.

### Production hardening

For a real deployment, swap to per-endpoint secrets stored as `credential_location` rows of type `shared_secret`. The webhook route then reads the matching credential via `resolveCredentialForConnection` rather than the global env var. The interface is already there — extend `src/api/routes/webhooks.ts` to look up the per-endpoint secret.

For application secrets (API keys, etc.) you can add a Vault sidecar in the same pod and extend `resolveCredentialForConnection` with a `vault:/...` reader. The DB and UI don't change.

[↑ Back to top](#table-of-contents)

## Bootstrap admin

On first start, `scripts/bootstrap-admin.ts` (run by `scripts/dev-entrypoint.sh` after migrations) creates one admin user from the env:

- `IMP_BOOTSTRAP_ADMIN_EMAIL` (default `admin@example.com` in `.env.example`)
- `IMP_BOOTSTRAP_ADMIN_PASSWORD` (must be changed before any real use)

Behaviour is **idempotent**:

- If `IMP_BOOTSTRAP_ADMIN_EMAIL` already exists as a user, the script logs "already exists" and **does not** change the password. To reset the password, archive/redact the existing user and bootstrap with a new email — or update the password via SQL inside `imp-mariadb`.
- If the email doesn't exist yet, it creates the row with `role='admin'`.

The seed script (`./dev.sh seed`) logs in as `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD`. Keep them aligned.

[↑ Back to top](#table-of-contents)

## Backups

The only volume that needs surviving restarts is `imp-mariadb-data`. Two ways to back it up:

### Logical backup (preferred)

Run `mysqldump` inside the MariaDB container:

```sh
podman exec imp-mariadb \
  sh -c 'mariadb-dump --single-transaction --routines --triggers --quick \
          --default-character-set=utf8mb4 \
          -uroot -p"${MARIADB_ROOT_PASSWORD}" "${IMP_DB_NAME}"' \
  > "imp-backup-$(date -u +%Y%m%dT%H%M%SZ).sql"
```

Restore: `cat imp-backup-...sql | podman exec -i imp-mariadb mariadb -uroot -p"${MARIADB_ROOT_PASSWORD}" "${IMP_DB_NAME}"`.

This is the right approach because it produces a portable SQL file you can restore into a different MariaDB version, and it's lossless under `--single-transaction` while writes are happening.

### Volume snapshot (fast, version-locked)

```sh
podman volume export imp-mariadb-data --output "imp-mariadb-data-$(date -u +%Y%m%dT%H%M%SZ).tar"
```

Restore by `podman volume create imp-mariadb-data` (after a `./dev.sh purge`) followed by `podman volume import imp-mariadb-data <tar>`. The tarball is tied to the MariaDB 11.4 on-disk format, so don't try to restore it into a different MariaDB major version.

### What you do NOT need to back up

- `imp-workspace` — only holds ephemeral state.
- The dev image — `./dev.sh up` rebuilds it from the working copy.
- `.env` — it's in your `.gitignore`; back up by copying it to your offline secret store. Do not put it under version control.

[↑ Back to top](#table-of-contents)

## PII redaction

To redact a user or person row in place:

```sql
UPDATE app_user SET
  email = CONCAT('redacted+', id, '@local.invalid'),
  display_name = CONCAT('Redacted #', id),
  password_hash = '',
  redacted_at_UTC = UTC_TIMESTAMP(6)
WHERE id = ?;
```

```sql
UPDATE person SET
  full_name = CONCAT('Redacted #', id),
  email = NULL, phone = NULL, channel = NULL, org = NULL, department = NULL,
  notes = NULL,
  redacted_at_UTC = UTC_TIMESTAMP(6)
WHERE id = ?;
```

The row stays, so any audit history and any RACI assignments / project_person rows that reference it remain consistent. This is what the audit log captures as `action='redact'`. A REST `POST /<entity>/:id/redact` endpoint is a future addition — for now redaction is a SQL operation.

[↑ Back to top](#table-of-contents)

## Watching the scheduler

The scheduler loop in `src/worker/index.ts` evaluates flows with `trigger_type IN ('schedule','poll')` and `trigger_cron IS NOT NULL` every minute. To verify a scheduled flow is firing:

```sh
./dev.sh logs imp-dev | grep -E 'scheduler enqueued|outbox'
```

You'll see lines like:

```
imp-worker scheduler enqueued {"flowId":4}
imp-worker outbox {"topic":"flow.finished","payload":{...}}
```

If the flow isn't firing:

- Check `trigger_cron` is one of `@minutely`, `@hourly`, `@daily`, or `*/N * * * *`.
- Check there's a DEV environment for the project (the scheduler enqueues to DEV).
- Check the readiness report — `assertFlowReady` will fail the run if the flow isn't ready.

[↑ Back to top](#table-of-contents)

## Watching the worker generally

Three loop tags to grep for:

- `job claimed` — the job loop took something off `job_queue`
- `scheduler enqueued` — the scheduler added a job
- `outbox` — the outbox loop published an event

Job failures land in `last_error` on `job_queue` and `error_summary` on `flow_run`, and as `flow.failed` outbox events.

[↑ Back to top](#table-of-contents)

## Production split

The dev container runs API + worker + Vite in one process tree. In production, split them into separate Quadlet units:

### `imp-api.container`

Copy `imp-dev.container` and change the entrypoint:

```ini
[Container]
Image=localhost/imp:latest
ContainerName=imp-api
Pod=imp-pod.pod
EnvironmentFile=@REPO_DIR@/.env
Exec=bun run src/api/server.ts
```

### `imp-worker.container`

```ini
[Container]
Image=localhost/imp:latest
ContainerName=imp-worker
Pod=imp-pod.pod
EnvironmentFile=@REPO_DIR@/.env
Exec=bun run src/worker/index.ts
```

### `imp-web.container`

Two options:

- **Bun + Vite preview**: `Exec=bun x vite preview --config src/web/vite.config.ts --host 0.0.0.0 --port 28600 --outDir dist`. Build the `dist/` directory at image build time with `RUN bun run build:web`.
- **nginx**: a separate image (`nginx:alpine` or similar) with the `dist/` tree COPY'd in at build time. Bind nothing; serve a static SPA.

### `imp-migrate.container` (one-shot)

A `Type=oneshot` service that runs `bun run scripts/migrate.ts` then exits. `imp-api.container` and `imp-worker.container` get `Requires=imp-migrate.service`, `After=imp-migrate.service`.

### Build the prod image

Replace `Containerfile.dev` with a `Containerfile` that:

- `RUN bun install --production` to skip dev dependencies.
- `RUN bun run build:web` to produce `dist/`.
- Sets `ENV IMP_NODE_ENV=production`.
- `USER bun` for non-root execution.

Tag as `localhost/imp:<git-sha>` and update the Quadlet `Image=` lines accordingly.

### Reverse proxy (optional)

The pod still publishes 28601 + 28600 on 127.0.0.1. To expose them externally, run an `imp-edge.container` (Caddy / nginx) in the same pod with a published port 443 and TLS termination. The pod is the unit of network namespace — `localhost:28601` works between containers regardless.

[↑ Back to top](#table-of-contents)

## Health checks

- API: `GET http://localhost:28601/health` → `{ ok: true }`. No auth required.
- DB: the Quadlet unit for MariaDB has `HealthCmd=mariadb-admin ping`, running every 10s.
- Stubs: `GET http://localhost:28602/health` and `:28603/health`. Pod-internal only.

In production, point your monitor at the API `/health` endpoint behind the reverse proxy.

[↑ Back to top](#table-of-contents)

## Common operational tasks

### Reset the database (drop + re-migrate)

```sh
./dev.sh down
podman volume rm imp-mariadb-data
./dev.sh up        # re-creates the volume; migrations run on entrypoint
```

(Use `./dev.sh purge` if you also want to drop the image and the workspace volume.)

### Apply a new migration without restarting everything

1. Add `src/db/migrations/0002_<name>.sql`.
2. `./dev.sh restart` to rebuild the image (it copies the new file in).
3. `./dev.sh migrate` to apply it.

(The dev entrypoint also runs `migrate.ts` on container start, so `./dev.sh restart` alone is enough — but running `migrate` explicitly gives you a clean log line.)

### Re-bootstrap the admin

The bootstrap script only creates a user if the email is missing. To reset:

```sh
podman exec imp-mariadb mariadb -uroot -p"${MARIADB_ROOT_PASSWORD}" imp \
  -e "UPDATE app_user SET archived_at_UTC=UTC_TIMESTAMP(6) WHERE email='admin@example.com'"
./dev.sh restart       # bootstrap runs again and creates a fresh admin
```

### Look at the audit log

The UI's Audit tab is the easiest interface. From SQL:

```sql
SELECT occurred_at_UTC, actor_label, action, entity_type, entity_id
  FROM audit_entry
 ORDER BY id DESC LIMIT 50;
```

### Drain the job queue manually

If a buggy flow is repeatedly failing, archive the flow (it stops the scheduler from re-enqueuing) and cancel pending jobs:

```sql
UPDATE job_queue SET status='cancelled' WHERE flow_id=? AND status='ready';
```

The worker will then ignore them.

[↑ Back to top](#table-of-contents)

## Local-only checklist

Before any action that could send data off the box, **stop and verify**:

- `./dev.sh logs` → only writes to `journalctl --user`. Fine.
- `./dev.sh seed` → POSTs to `http://localhost:28601`. Fine.
- `git push` → check the remote (`git remote -v`); ensure it's an `ssh://` or `git@host:` URL you intend to push to. The `git-ssh` skill in `~/.claude/CLAUDE.md` rewrites `https://github.com/...` to `git@github.com:...` automatically.
- `podman push` of the prod image → **don't**, unless the user explicitly asks. The image stays on the box.
- Tunnels (ngrok, Cloudflare Funnel, Tailscale Funnel) → **don't**. Use a real deployment instead.

The full policy is in the `local-only-no-publish` skill referenced from `~/.claude/CLAUDE.md`.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
