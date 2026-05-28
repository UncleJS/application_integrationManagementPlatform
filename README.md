# Integration Management Platform (IMP)

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

A meta-tool that lets a team **define, store, validate, run, and monitor many integration projects**. Each project is captured as data; the same data is the runtime configuration of a generic engine. Adding a new system / endpoint / mapping / flow happens through the UI/API — never through code. The same engine runs ANY project defined through the app, with no per-project changes.

## Table of Contents

- [Architecture in one paragraph](#architecture-in-one-paragraph)
- [Container topology (rootless Podman + Quadlet)](#container-topology-rootless-podman--quadlet)
- [Tech stack](#tech-stack)
- [First-time setup](#first-time-setup)
- [How to drive it](#how-to-drive-it)
- [How a flow runs](#how-a-flow-runs)
- [How preflight works](#how-preflight-works)
- [How automated tests work](#how-automated-tests-work)
- [How secrets work](#how-secrets-work)
- [Multi-environment](#multi-environment)
- [Where things live](#where-things-live)
- [Common operations](#common-operations)
- [Open assumptions resolved during the build](#open-assumptions-resolved-during-the-build)
- [Notes](#notes)
- [License](#license)

## Architecture in one paragraph

Two layers, kept clean: **CONFIG** (every entity in the data model lives in MariaDB — project, person, system, endpoint, connection, mapping, flow, firewall, credential location, RACI, requirements, …) and **ENGINE** (one generic pipeline: dequeue → preflight → extract → transform → match → load → reconcile → outbox, with pluggable connectors). A separate worker container runs the scheduler + flow runner. Secrets are read by *env-var name* (the DB only stores the name, not the value). Archive-only data lifecycle (`archived_at_UTC IS NULL` = active; never `DELETE`). Every UTC datetime column ends in `_UTC`. RACI Accountable is enforced "exactly one" by a stored generated column + unique index.

[↑ Back to top](#table-of-contents)

## Container topology (rootless Podman + Quadlet)

| Container | Image | Ports | Notes |
|---|---|---|---|
| `imp-pod` (pod) | — | publishes `127.0.0.1:28601` (API) and `127.0.0.1:28600` (web) | one pod, no host network |
| `imp-mariadb` | `docker.io/library/mariadb:11.4` | pod-internal only | named volume `imp-mariadb-data` |
| `imp-dev` | `localhost/imp-dev:latest` | — | dev container: runs API + worker + Vite + migrations + bootstrap admin |
| `imp-stub-crm` | `localhost/imp-dev:latest` (different `Exec=`) | pod-internal :28602 | in-memory CRM REST stub |
| `imp-stub-billing` | `localhost/imp-dev:latest` (different `Exec=`) | pod-internal :28603 | in-memory Billing REST stub |

No bind mounts. Source is `COPY`d into the image at build time and pushed via the rebuild-and-restart loop (`./dev.sh restart`).

[↑ Back to top](#table-of-contents)

## Tech stack

- **Runtime:** Bun
- **API:** Elysia + OpenAPI (spec at `/openapi.json`, Swagger UI at `/docs`, auth-protected in prod)
- **DB:** MariaDB 11.x + Drizzle ORM + hand-written SQL migration
- **Worker:** Bun, single process, MariaDB-backed queue using `SELECT ... FOR UPDATE SKIP LOCKED`
- **Frontend:** React 18 + Vite + TypeScript + Tailwind (high-contrast dark theme — `text-foreground` only, never muted/zinc/gray/slate)
- **Auth:** local email+password (argon2id via Bun.password), HttpOnly session cookie, roles `admin | editor | viewer`
- **Containers:** rootless Podman + systemd user services via Quadlet

Choices were locked in per the global standards in `~/.claude/CLAUDE.md`. v1 connectors are **REST** and inbound **Webhook**; SOAP / GraphQL / SFTP / MQ / DB ship as `NotImplemented` impls of the same `Connector` interface so the platform stays generic.

[↑ Back to top](#table-of-contents)

## First-time setup

```sh
git clone <your-fork>
cd application_integrationManagementPlatform
cp .env.example .env
./dev.sh up        # builds image, installs Quadlet, starts pod
./dev.sh logs      # tail dev container
```

What `./dev.sh up` does:

1. Verifies repo-local `.env` is present (the only env file IMP ever reads)
2. Renders Quadlet units into `~/.config/containers/systemd/` with `@REPO_DIR@` replaced
3. Runs `podman build` for the dev image
4. Starts `imp-pod.pod`, `imp-mariadb`, the stubs, then `imp-dev` (which waits for the DB, runs migrations, bootstraps the admin user, and launches API + worker + Vite)

Once it's up:

- Web UI: <http://localhost:28600>
- API: <http://localhost:28601>
- API docs (Swagger UI): <http://localhost:28601/docs>
- Login: `admin@example.com` / `admin` (or whatever you set in `.env`)

[↑ Back to top](#table-of-contents)

## How to drive it

### From the UI

1. Sign in.
2. **New project** → enter a name. Four environments (DEV/TEST/STG/PROD) and a default error-handling policy are created for you, plus a stable ID `PROJ-NN`.
3. Per project tabs:
   - **People / Systems / Endpoints / Connections / Mappings / Firewall / Credentials / SoR / Path / Requirements** — the data model. Forms enforce required fields; CRUD is generic.
   - **Validate** — readiness check across every required field and reference.
   - **Flows** — list, create. Open a flow to **Preflight (DEV)** or **Run now (DEV)**. Preflight returns hosts, ports, FW rules, path intermediaries, and the responsible people.
   - **Dead-letter** — failed records, with one-click reprocess (idempotency-key short-circuits successful sinks).
   - **Audit** — every write logged atomically with the mutation.

### From the API

OpenAPI spec at `/openapi.json`. Tags: `auth`, `projects`, `people`, `raci`, `systems`, `endpoints`, `connections`, `mappings`, `field-rules`, `flows`, `firewall`, `sor`, `credentials`, `path`, `requirements`, `environments`, `validate`, `preflight`, `run`, `dead-letter`, `reconcile`, `audit`, `webhooks`. Login via `POST /api/v1/auth/login` (sets `imp_session` cookie); all other endpoints expect the cookie.

### Seed the ACME sample project

```sh
./dev.sh seed
```

This logs in as the bootstrap admin and POSTs everything (3 systems, 4+ endpoints, 3 connections, 1 firewall rule, ~6 people with RACI, credential locations, 1 SoR entry, 3 mappings, and 3 flows — including a deliberately failing flow so the dead-letter UI is populated) through the **public REST API only** — no SQL fixtures.

[↑ Back to top](#table-of-contents)

## How a flow runs

1. `POST /api/v1/flows/:id/run?env=DEV[&inline=true]` enqueues a job (`job_queue`). With `inline=true` the request runs the job synchronously (used by tests and the "Run now" UI).
2. Worker picks the job up with `SELECT … FOR UPDATE SKIP LOCKED LIMIT 1` and marks it `running`.
3. Engine asserts readiness → runs preflight → for each mapping, calls the source connector's `extract()`, applies the transform, computes `idempotency_key = sha256(flow_id|source_system|source_pk|source_version)`, looks up `record_sync_log` (skips if already succeeded), calls the target connector's `load()`, writes `record_sync_log` (UNIQUE on `idempotency_key`) or `dead_letter`.
4. Reconciliation report written. Outbox event emitted (`flow.finished`).

Re-running a flow is safe because the `record_sync_log.idempotency_key` UNIQUE constraint makes the second run a no-op on successful records. Reprocessing a `dead_letter` row reuses the same key, so partial-success records short-circuit.

[↑ Back to top](#table-of-contents)

## How preflight works

`POST /api/v1/flows/:id/preflight?env=DEV` performs a read-only walk:

- Flow → `flow_mapping` → mapping → source/target endpoint (resolved per env via the overlay table) → connector preflight (e.g. HTTP GET `/health` for REST)
- Flow → `flow_connection` → connection (resolved per env) → joined firewall rules (both `firewall_rule_connection` and `firewall_rule_flow`) → path intermediaries → credential location (asserts env-var NAMES exist in `process.env`; **never reads the value**) → RACI for flow + each connection + each system

The returned report enumerates hosts, ports, firewall rule IDs, path intermediaries, credential presence, and the people responsible for each hop.

[↑ Back to top](#table-of-contents)

## How automated tests work

```sh
./dev.sh test    # runs `bun test` inside imp-dev
```

The suite resets the DB, bootstraps an admin user, then drives everything via the public REST API. It covers:

- **validation:** "<2 systems" blocks the project; missing `idempotency_key_jsonpath` blocks a webhook flow
- **referential integrity:** archived endpoints flagged on connections
- **idempotency:** flow re-run does not create duplicate `record_sync_log` rows; stub Billing customer count stays at 3
- **transforms:** enum lookup (`A` → `active`), trim, copy, coerce
- **RACI:** second Accountable on the same work item is rejected (DB ER_DUP_ENTRY → 409)
- **audit:** every mutation has a paired `audit_entry` row
- **genericness:** builds a brand-new project end-to-end through REST (3 systems, 1 mapping, 1 flow) and runs it — **with zero project-specific code**. If this test passes, the platform is generic.

[↑ Back to top](#table-of-contents)

## How secrets work

The DB stores only **where** a secret lives, not the value. For each connection / endpoint, `credential_location.store_location` is something like `env:IMP_SYS_A_API_KEY` and `env_var_name = IMP_SYS_A_API_KEY`. At run time the engine reads `process.env[envVarName]`. The actual values live in the repo-local `.env` (gitignored). The engine never persists the value back; the value is never returned by any API response.

To rotate: change the value in `.env`, restart the dev container (`./dev.sh restart`).

[↑ Back to top](#table-of-contents)

## Multi-environment

Each project has DEV / TEST / STG / PROD environments created at project-creation time. Env-varying fields live in overlay tables (`connection_env_overlay`, `endpoint_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay`). Env-invariant fields (mapping rules, RACI, business rules) stay on the parent. All resolution flows through `src/engine/resolve.ts` — there is no scattered overlay lookup logic, by design.

[↑ Back to top](#table-of-contents)

## Where things live

- `Containerfile.dev`, `dev.sh`, `.containerignore`, `.env`, `.env.example`
- `.quadlet/imp-pod.pod`, `imp-mariadb.container`, `imp-dev.container`, `imp-stub-{crm,billing}.container`, `imp-{workspace,mariadb-data}.volume`
- `src/db/migrations/0001_initial.sql` — the schema, with generated columns for active-uniqueness and the RACI Accountable single-row index
- `src/db/schema/index.ts` — Drizzle table types
- `src/repo/withAudit.ts` — the single mutation chokepoint (audit + outbox + uniqueness errors in one txn)
- `src/repo/ids.ts` — stable ID issuer (PROJ-NN, SYS-A/B/…, MAP-NN, FLOW-NN, FW-NN, etc.)
- `src/api/server.ts` + `src/api/routes/*.ts` — Elysia routes, OpenAPI spec
- `src/validate/readiness.ts` — readiness check
- `src/engine/lifecycle.ts` — dequeue → preflight → extract → transform → match → load → reconcile → outbox
- `src/engine/connectors/` — `Connector` interface + REST + Webhook impls + NotImplemented stubs
- `src/engine/preflight.ts`, `src/engine/resolve.ts`, `src/engine/transform.ts`, `src/engine/idempotency.ts`, `src/engine/reconcile.ts`
- `src/worker/index.ts` — job loop + scheduler + outbox publisher
- `src/web/` — React app (Vite + Tailwind, dark theme tokens, `EntityTable` + `EntityForm` + `DateTimeInput`)
- `src/stubs/{crm,billing}/index.ts` — in-memory REST stubs
- `scripts/migrate.ts`, `scripts/bootstrap-admin.ts`, `scripts/seed-acme.ts`, `scripts/dev-entrypoint.sh`
- `tests/` — bun:test suite

[↑ Back to top](#table-of-contents)

## Common operations

```sh
./dev.sh up           # build image + install quadlet + start pod
./dev.sh restart      # rebuild dev image + restart imp-dev (source is COPY'd at build)
./dev.sh logs [unit]  # tail journalctl for a unit (default: imp-dev)
./dev.sh exec sh      # shell into imp-dev
./dev.sh migrate      # apply DB migrations
./dev.sh seed         # POST the ACME sample project via REST
./dev.sh test         # bun test
./dev.sh down         # stop services
./dev.sh purge        # stop + remove containers + image + volumes (named only)
```

[↑ Back to top](#table-of-contents)

## Open assumptions resolved during the build

- The web Vite dev server, the worker, and the API all run in the single `imp-dev` container during development (one fewer hop for iteration). Production split (separate `imp-api` / `imp-worker` / `imp-web` containers) is straightforward — duplicate the dev Quadlet unit with the relevant `Exec=`.
- v1 secret store is the repo-local `.env` + env-var indirection. Migrating to Vault (sidecar in the same pod) is a drop-in: add a `vault:` store_location and extend `resolveCredentialForConnection` with a Vault read path.
- `flow.operation_types` is stored as a comma-separated text (`'upsert'`, `'create,update'`) rather than a SQL `SET`, because MariaDB's `SET` semantics are awkward to map through Drizzle types.
- Scheduling cron is minimal (`@minutely`, `@hourly`, `@daily`, `*/N * * * *`). Anything richer would mean adding a real cron parser.
- The reconciliation step is intra-pipeline (counts/checksums over `record_sync_log`) rather than a fresh re-pull of source + target. A real production reconciler would re-extract from the source and the target and diff — that's a clean extension.

[↑ Back to top](#table-of-contents)

## Notes

This is a single, runnable build of the platform — not a sample integration. Adding a real integration to a real organisation is a config-only exercise: create a project, add the relevant systems and endpoints, link them with connections and mappings, attach the responsible people, validate, and run.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](./LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](./LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
