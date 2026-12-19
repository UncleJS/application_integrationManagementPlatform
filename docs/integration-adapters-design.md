# IMP as a Standalone Design Platform, with Optional n8n and Git Adapters

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Status](https://img.shields.io/badge/status-phase_4_done-green.svg)](#summary)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![n8n](https://img.shields.io/badge/n8n-optional-EA4B71?logo=n8n&logoColor=white)](https://n8n.io)
[![Forgejo](https://img.shields.io/badge/Forgejo-optional-FB923C?logo=forgejo&logoColor=white)](https://forgejo.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

| | |
|---|---|
| **Status** | Phases 0 to 4 done (Phase 4 on 2026-11-23) |
| **Date** | 2026-11-23 |
| **Scope** | Product direction, architecture, database, adapters, phasing. Phases 0 to 4 (standalone IMP, link and observe, version and snapshot, drift check, generate and deploy) are implemented. |

## Table of Contents

- [Summary](#summary)
- [Principles](#principles)
  - [What IMP delivers on its own](#what-imp-delivers-on-its-own)
- [Current state](#current-state)
  - [The built-in engine](#the-built-in-engine)
  - [Why it is not expanded](#why-it-is-not-expanded)
- [Target architecture](#target-architecture)
- [Source of truth](#source-of-truth)
- [Execution adapter](#execution-adapter)
  - [Concept mapping to n8n](#concept-mapping-to-n8n)
  - [What IMP reads back](#what-imp-reads-back)
- [Git target](#git-target)
  - [What is stored](#what-is-stored)
  - [Repository layout](#repository-layout)
  - [Review and deploy flow](#review-and-deploy-flow)
- [Proposed adapter data model](#proposed-adapter-data-model)
- [Database](#database)
  - [One PostgreSQL server](#one-postgresql-server)
  - [Migrating IMP from MariaDB](#migrating-imp-from-mariadb)
- [Phases](#phases)
  - [Phase 0: Standalone IMP](#phase-0-standalone-imp)
  - [Phase 1: Link and observe](#phase-1-link-and-observe)
  - [Phase 2: Version and snapshot](#phase-2-version-and-snapshot)
  - [Phase 3: Drift check](#phase-3-drift-check)
  - [Phase 4: Generate and deploy](#phase-4-generate-and-deploy)
- [What happens to the built-in engine](#what-happens-to-the-built-in-engine)
- [Security](#security)
- [Licensing](#licensing)
- [Operations](#operations)
- [Open questions](#open-questions)
- [License](#license)

## Summary

IMP is a **design and documentation platform for integrations**. It is complete in its own right: an integration can be fully described, reviewed, approved, versioned in the database, audited and published as documentation in IMP alone.

IMP does **not** execute integrations. Execution belongs to integration engines that already do this well. This document proposes:

1. **Remove the built-in proof-of-concept engine** and the two mock systems (`imp-stub-crm`, `imp-stub-billing`) that exist only to feed it.
2. **Move IMP to PostgreSQL**, so one database server can also serve the optional n8n and Forgejo services.
3. Add two **optional adapters**, both off by default:
   - an **execution adapter**, with **n8n** as the first engine: link documented flows to the workflows that implement them, and show their observed run status;
   - a **Git target**, with **Forgejo** as the self-hosted reference (GitHub and GitLab also work): keep released design versions and exported workflows in Git, with review before deployment.

All phases (0 to 4) are done. The decision asked of readers was to agree on the principles, then decide which optional phases to fund and in what order.

[↑ Back to TOC](#table-of-contents)

## Principles

1. **Standalone first.** No IMP feature requires n8n or Git. Every screen, report and API works with neither configured.
2. **Adapters are optional and off by default.** They are switched on per installation and configured per client and environment.
3. **Engine-neutral model.** IMP's core data (systems, endpoints, mappings, flows…) does not change shape for n8n. Engine-specific data lives only in adapter tables and settings.
4. **Adapters never block design work.** If n8n or Git is down, misconfigured or removed, designers keep working; adapter features show "unavailable".
5. **IMP never stores secrets.** It stores names and references. Secret values live in the engine (n8n credentials) or, for IMP's own services, in the `.env` file (kept out of git).
6. **Observed, not executed.** Any run status IMP shows comes from the engine and is labelled as observed.

[↑ Back to TOC](#table-of-contents)

### What IMP delivers on its own

With no adapter enabled, IMP provides:

- Clients, projects, environments, users (people) and RACI.
- Systems, endpoints (with hostnames and IPs), connections, firewall rules and path intermediaries.
- Data mappings, field rules, enum lookups, business rules, error-handling policies, NFRs.
- Flows: trigger, schedule, mappings, error handling, as documentation.
- Review and sign-off: project status, locking, approval.
- Audit log with diffs, relationship map, linked records.
- Completeness checks (today's readiness checks, reworded as "is this fully documented?").
- **Mapping preview**: paste a sample source record and see what the documented field rules produce. Pure, no network, no database writes.
- Rendered documentation and a **design export** (YAML/JSON file download) that needs no Git.
  A printable **PDF export** of the full design already exists (`GET /projects/:projectId/export.pdf`, the **PDF** export button in the project bar, since 2026-11-22). It is for people to read and sign off. The machine-readable JSON and YAML exports (`export.json`, `export.yaml`) shipped with Phase 0.

[↑ Back to TOC](#table-of-contents)

## Current state

[↑ Back to TOC](#table-of-contents)

### The built-in engine

Before Phase 0, IMP contained a small working engine (about 3,500 lines; this section describes it as it was, and the engine has since been removed). The transform DSL it used is documented in [`concepts.md`](./concepts.md#the-transform-dsl):

- `src/engine/`: run lifecycle, connectors (REST, webhook; SOAP/GraphQL/SFTP/MQ/DB are "not implemented"), transform DSL, idempotency, credential resolution, outbound HTTP safety, preflight, reconciliation.
- `src/worker/index.ts`: job, reaper, scheduler and outbox loops, started inside `imp-dev`.
- API routes `run`, `preflight`, `webhooks`, `dead-letter`, `reconcile`; UI "Run now", "Preflight" and the Dead-letter tab.
- Eight runtime tables: `job_queue`, `flow_run`, `flow_run_step`, `record_sync_log`, `dead_letter`, `reconciliation_report`, `preflight_report`, `outbox_event`.
- Two mock systems, `imp-stub-crm` and `imp-stub-billing`, which every DB-backed test resets.

No documentation feature imports engine code. Only the engine reads the documentation.

[↑ Back to TOC](#table-of-contents)

### Why it is not expanded

| Area | Today | Production engine needs |
|---|---|---|
| Connectors | REST shaped like the mocks (`GET {items}`, `POST /upsert`) | Per-API request/response mapping, SOAP, files, queues, databases, CDC |
| Auth | `x-api-key` from an env var | OAuth2, basic, mTLS, signed requests |
| Secrets | Container env vars | Secret store with rotation |
| Transforms | 8 operators on a flat record | Arrays, nesting, lookups, scripting, split and aggregate |
| Scheduling | 4 cron forms, DEV only | Full cron with time zones, all environments, dependencies |
| Reconciliation | Counts from the run itself | Real source/target diff |
| Notifications | Outbox written to the log | Alerting, metrics, tracing |
| Operations | One worker in the dev container | Scalable workers, throttling, cancel/pause, quotas |

Closing these gaps means building a second product that competes with mature engines, holding live credentials and making production calls from a documentation tool. That contradicts the product's purpose.

[↑ Back to TOC](#table-of-contents)

## Target architecture

```mermaid
flowchart LR
  subgraph imp["IMP (standalone, always present)"]
    ui["Web UI"]
    api["IMP API"]
    core["Design model<br/>systems · mappings · flows · RACI · approvals · audit"]
    ad1["Execution adapter<br/>(optional)"]
    ad2["Git target<br/>(optional)"]
    ui --> api --> core
    core --> ad1
    core --> ad2
  end

  pg[("PostgreSQL<br/>db: imp")]
  api --> pg

  subgraph opt["Optional services"]
    n8n["n8n instance(s)<br/>one per environment"]
    git["Git host<br/>Forgejo / GitHub / GitLab"]
  end

  ad1 -- "link workflows,<br/>read executions,<br/>deploy workflows (Phase 4)" --> n8n
  ad2 -- "commit design releases,<br/>open pull requests (Phase 4)" --> git
  git -- "CI calls the IMP deploy route (Phase 4)" --> api
```

IMP talks to n8n and the Git host only through their public APIs. Neither service is needed for IMP to start or work.

[↑ Back to TOC](#table-of-contents)

## Source of truth

| What | Owner | Notes |
|---|---|---|
| Integration design (what, why, who, which systems, which fields) | **IMP database** | Edited by people; the working copy |
| Implementation (nodes, code, retries, runtime config) | **n8n** | Edited by developers |
| Secrets | **n8n credentials** / the `.env` file | IMP holds references only |
| Released versions and history | **Git** (optional) | Snapshots at milestones: approval, lock, release. Not every edit. |
| Run results | **n8n** | IMP keeps a read-only observed summary |

There is **no two-way sync**. n8n workflow JSON is much richer than IMP's model, so a round trip would lose detail or overwrite developer work. Differences are detected and shown (Phase 3), not merged.

[↑ Back to TOC](#table-of-contents)

## Execution adapter

An engine-neutral interface. n8n is the first implementation; others (Azure Logic Apps, MuleSoft, Airflow…) can follow without changing IMP's core model.

| Capability | Phase | Description |
|---|---|---|
| `testConnection()` | 1 | Check URL and API key of an engine instance |
| `listWorkflows()` | 1 | Pick the workflow that implements a flow |
| `getWorkflow(id)` | 1 | Name, active state, URL, last updated |
| `listExecutions(id, since)` | 1 | Observed runs: status, start/end, error summary (shipped as `listExecutions(id, { limit })` plus `executionError(executionId)` for the error message of one failed run) |
| `exportWorkflow(id)` | 2 | Workflow definition without secrets, for Git |
| `describeForDrift(id)` | 3 | Normalised facts: triggers, hosts called, credentials referenced, field names (shipped; no parameter values, code or secrets are kept) |
| `createWorkflow(def)`, `updateWorkflow(id, def)`, `setWorkflowActive(id, on)` | 4 | Create or update a workflow from a reviewed definition, and activate or deactivate it (shipped instead of `createDraft`; the skeleton itself is generated by IMP and delivered through Git) |

The n8n implementation uses n8n's public REST API (`/api/v1/workflows`, `/api/v1/executions`, `/api/v1/credentials`) with an API key per instance. Since Phase 1 the interface lives in `src/adapters/types.ts` and `src/adapters/execution.ts`, the n8n implementation in `src/adapters/n8n.ts`. Every call has a timeout (`IMP_ADAPTER_TIMEOUT_MS`, default 10000), a 5 MB response cap and follows no redirects.

[↑ Back to TOC](#table-of-contents)

### Concept mapping to n8n

| IMP | n8n | Fit |
|---|---|---|
| Flow | Workflow | Good |
| Trigger: schedule / webhook / manual | Schedule Trigger / Webhook / Manual Trigger node | Good |
| System + REST endpoint | HTTP Request node | Good |
| System + DB / SFTP / MQ / SOAP endpoint | Postgres/MySQL, FTP/SFTP, RabbitMQ/Kafka nodes; SOAP via HTTP | Partial, per system |
| Data mapping + field rules | Edit Fields (Set) node, or a Code node generated from the rules | Partial: simple rules map, complex rules become JavaScript |
| Enum lookups | Code or Switch node | OK |
| Error-handling policy | Node retry settings + an Error Trigger workflow | Partial: n8n has no built-in dead-letter queue |
| Credential location | n8n credential, referenced by name or ID | Good |
| Environment | One n8n instance per environment (built-in environments are an Enterprise feature) | Decided in Phase 1: one instance (execution target) per environment |
| RACI, firewall rules, people, approvals, audit | None | IMP-only. This is IMP's value. |

[↑ Back to TOC](#table-of-contents)

### What IMP reads back

- Per linked flow and environment: workflow active or not, last execution, status, error count over a period, link to the execution in n8n.
- A successful observed execution fills `flow.verified_working_at_UTC` (since Phase 1: the finish time of the newest successful observed run across the flow's active links, audited as a flow update with `verified_working_by` NULL).
- Observations are cached in IMP, because n8n prunes execution data. The UI labels them "observed in n8n".

[↑ Back to TOC](#table-of-contents)

## Git target

Optional and host-neutral: plain Git over HTTPS or SSH, plus the host's API only for pull requests. Forgejo is the reference for self-hosted installations; GitHub and GitLab work the same way. This is for **customers' integration artifacts**, not for IMP's own source code.

[↑ Back to TOC](#table-of-contents)

### What is stored

- **Design releases**: on approval, lock or an explicit "release", IMP writes the project's design as YAML/JSON and commits it with a version tag.
- **Workflow exports** (with the execution adapter): n8n workflow JSON, with credential references only, never secret values.
- **Rendered docs**: the same documentation IMP renders, as Markdown, next to the design.
- **Pinning**: each release records "design version N is implemented by workflow commit X", so the link between design and implementation is checkable.

[↑ Back to TOC](#table-of-contents)

### Repository layout

One repository per client (proposal):

- `<client>-integrations/`
  - `projects/`
    - `PROJ-01/`
      - `design/`: IMP design release (YAML/JSON), tagged `PROJ-01-vN`
      - `docs/`: rendered Markdown
      - `workflows/`: exported n8n workflows (`FLOW-01.DEV.json`, …)
      - `release.json`: manifest of the release
  - `.forgejo/workflows/`: optional CI: drift check, deploy (Phase 4)

[↑ Back to TOC](#table-of-contents)

### Review and deploy flow

Applies from Phase 4 (built). Before that, Git only receives releases and exports. Deploys go through IMP, so the n8n API keys stay in IMP and never reach the Git host or its runner.

```mermaid
sequenceDiagram
  autonumber
  participant D as Designer (IMP)
  participant I as IMP
  participant G as Git host (Forgejo)
  participant R as Reviewer
  participant N as n8n (per env)

  D->>I: Approve flow design, Generate
  I->>G: Commit design release, push branch imp/PROJ-FLOW-gN, open PR with the skeleton
  R->>G: Review and finish implementation
  G->>I: CI: drift check through the IMP API
  R->>G: Merge
  G->>I: CI: deploy to DEV (API token, deploy:write)
  I->>N: Create or update the workflow, activate if asked
  I-->>G: Deployed, drift checked
  R->>I: Deploy to TEST/STG/PROD on promotion (UI or CI)
  N-->>I: Executions observed via execution adapter
```

[↑ Back to TOC](#table-of-contents)

## Proposed adapter data model

New tables only; the core design tables do not change. The execution tables below are as built in Phase 1 (`src/db/migrations/0002_execution_adapter.sql`; full columns in [`data-model.md`](./data-model.md)). The Git tables are as built in Phase 2 (`0003_git_target.sql`), the drift tables in Phase 3 (`0004_drift_check.sql`), the generate and deploy tables in Phase 4 (`0005_generate_deploy.sql`).

As built, an execution target is not tied to an environment: the environment is chosen per link (`flow_implementation.environment_id`), so one target per environment is a convention, not a constraint. A target may be restricted to one client.

```mermaid
erDiagram
  client |o--o{ execution_target : "may restrict"
  execution_target ||--o{ flow_implementation : hosts
  environment ||--o{ flow_implementation : "linked in"
  flow ||--o{ flow_implementation : "implemented by"
  flow_implementation ||--o{ execution_observation : observed
  client ||--o{ git_target : "versioned in"
  project ||--o{ design_release : releases
  git_target ||--o{ design_release : stores
  flow_implementation ||--o| flow_drift : "checked in"
  design_release |o--o{ flow_drift : "baseline of"
  client |o--o{ api_token : "may restrict"
  flow ||--o{ workflow_generation : "generated as"
  design_release ||--o{ workflow_generation : "based on"
  git_target |o--o{ workflow_generation : "pushed to"
  flow ||--o{ workflow_deployment : "deployed as"
  environment ||--o{ workflow_deployment : "deployed to"
  execution_target |o--o{ workflow_deployment : "deployed by"

  execution_target {
    integer id
    text engine_kind "n8n"
    varchar base_url
    varchar api_key_secret_name "IMP_SECRET_..., never the value"
    integer client_id "NULL = every client"
    varchar deploy_env_code "target of the first deploy to an environment"
  }
  flow_implementation {
    integer flow_id
    integer environment_id
    integer execution_target_id
    varchar external_workflow_id
    varchar external_url
    timestamptz linked_UTC
  }
  execution_observation {
    varchar external_execution_id
    varchar status
    timestamptz started_at_UTC
    timestamptz finished_at_UTC
    varchar error_summary
  }
  git_target {
    text remote_url
    text branch
    text token_secret_name
    varchar api_base_url "optional PR API override"
  }
  design_release {
    bigint project_id
    int version
    text commit_sha
    timestamp released_UTC
  }
  flow_drift {
    integer flow_implementation_id
    integer release_version
    varchar status "in_sync, drift, error, no_release"
    jsonb findings_json
    timestamptz checked_at_UTC
  }
  api_token {
    varchar name
    char token_sha256 "hash only, never the token"
    text scopes "drift:read, drift:check, deploy:write"
    integer client_id "NULL = every client"
  }
  workflow_generation {
    integer flow_id
    integer design_release_id
    varchar branch "imp/PROJ-FLOW-gN"
    integer pr_number
    text status "pending, pushed, pr_open, failed"
    jsonb warnings_json
    timestamptz generated_at_UTC
  }
  workflow_deployment {
    integer flow_id
    integer environment_id
    integer execution_target_id
    varchar commit_sha
    varchar workflow_id
    text status "ok, failed, refused"
    text deployed_via "ui, ci"
    timestamptz deployed_at_UTC
  }
```

[↑ Back to TOC](#table-of-contents)

## Database

This replaces the MariaDB default for this repository. Decision: **PostgreSQL for everything**.

[↑ Back to TOC](#table-of-contents)

### One PostgreSQL server

- One PostgreSQL container in the pod, official image pinned to a major version (e.g. `docker.io/library/postgres:18`), data in a named volume (`imp-postgres-data.volume`).
- Port 5432 is **never published**. Containers in the pod connect over `127.0.0.1:5432`.
- One database and one role per consumer:

  | Database | Role | Created when |
  |---|---|---|
  | `imp` | `imp` | Always |
  | `n8n` | `n8n` | n8n is enabled |
  | `forgejo` | `forgejo` | Forgejo is enabled |

- Roles cannot read each other's databases. Passwords come from the `.env` file, which is kept out of git.
- Server time zone and every session run in UTC. The `_UTC` column naming stays.
- n8n and Forgejo both support PostgreSQL natively (`DB_TYPE=postgresdb` for n8n, `[database] DB_TYPE = postgres` for Forgejo). n8n no longer supports MariaDB or MySQL, which is one reason for the switch.

```mermaid
flowchart TB
  subgraph pod["imp-pod (rootless Podman, Quadlet)"]
    app["imp-app<br/>API + web<br/>0.0.0.0:28600 / 127.0.0.1:28601"]
    pg[("imp-postgres<br/>:5432 pod-internal only<br/>db: imp · n8n · forgejo")]
    n8n["imp-n8n (optional)<br/>127.0.0.1:28604"]
    fj["imp-forgejo (optional)<br/>127.0.0.1:28605"]
    app --> pg
    n8n --> pg
    fj --> pg
  end
  vol[("imp-postgres-data.volume")]
  pg --- vol
```

[↑ Back to TOC](#table-of-contents)

### Migrating IMP from MariaDB

Done in Phase 0 (2026-11-22), **after** the engine was removed, so the eight runtime tables were not ported. The table below describes the change as planned.

| Area | Change |
|---|---|
| Driver | `mysql2` → Bun's built-in SQL client (`Bun.sql`) or `postgres` |
| Migrations | IMP is pre-1.0: the MariaDB migrations `0001`–`0011` were re-baselined as a fresh PostgreSQL `0001_initial.sql`. There is no data copy from existing installs: they start fresh (see [Open questions](#open-questions)). |
| Time | `UTC_TIMESTAMP()` → `now()`; columns as `timestamptz` (or UTC `timestamp`), names keep `_UTC` |
| Keys | `AUTO_INCREMENT` → identity columns |
| Upserts | `ON DUPLICATE KEY UPDATE` → `ON CONFLICT … DO UPDATE` |
| Active-uniqueness | Generated "active key" columns → partial unique indexes (`WHERE archived_at_UTC IS NULL`) |
| Enums and JSON | `ENUM` → check constraints or PG enums; `JSON` → `jsonb` |
| Queries | `?` placeholders → `$n` or tagged templates; `affectedRows` → row count |
| Containers | `imp-mariadb.container` + `imp-mariadb-data.volume` → `imp-postgres.container` + `imp-postgres-data.volume` |
| Scripts and docs | `scripts/common.sh`, install/uninstall leftover checks, `.env.example`, test `resetDb`, `data-model.md`, `operations.md`, `architecture.md`, README |

Around 30 source and SQL files contained MariaDB-specific SQL. Effort: large.

[↑ Back to TOC](#table-of-contents)

## Phases

Phase 0 is required. Everything after it is optional. Git phases do not need n8n, and Phase 1 does not need Git. Phases 0 to 4 are done.

```mermaid
flowchart LR
  p0["Phase 0<br/>Standalone IMP<br/>(required)"]
  p1["Phase 1<br/>Link and observe<br/>(n8n)"]
  p2["Phase 2<br/>Version and snapshot<br/>(Git)"]
  p3["Phase 3<br/>Drift check<br/>(n8n + Git)"]
  p4["Phase 4<br/>Generate and deploy<br/>(n8n + Git)"]
  p0 --> p1
  p0 --> p2
  p1 --> p3
  p2 --> p3
  p3 --> p4
```

| Phase | Needs | Value | Effort |
|---|---|---|---|
| 0 Standalone IMP | — | Clear product, smaller attack surface, PostgreSQL base | L |
| 1 Link and observe (done) | n8n | Design linked to implementation, real run evidence | S–M |
| 2 Version and snapshot (done) | Git | Released, reviewable design history | M |
| 3 Drift check (done) | n8n + Git | Docs and implementation stay honest | M |
| 4 Generate and deploy (done) | n8n + Git | Faster delivery with review gates | L |

[↑ Back to TOC](#table-of-contents)

### Phase 0: Standalone IMP

**Status: done, 2026-11-22.**

- Remove the engine, worker, execution routes and UI, mock systems and their containers; drop the runtime tables (see [What happens to the built-in engine](#what-happens-to-the-built-in-engine)).
- Migrate IMP to PostgreSQL.
- Add mapping preview and reword readiness checks as completeness checks.
- Add design export (YAML/JSON download), no Git required. The printable PDF export is already done and is not a substitute for it.
- Rewrite docs and UI wording from "run and monitor" to "design and document".

**What shipped:**

- **Engine removed.** The worker, job queue, connectors, run, preflight, dead-letter, reconcile and webhook-receiver routes, the "Run now", "Preflight" and Dead-letter UI, the runtime tables and the `imp-stub-crm` and `imp-stub-billing` containers are gone.
- **PostgreSQL 18.** IMP runs on one `imp-postgres` container in the pod (no published port, data in a named volume), with a fresh `0001_initial.sql` migration. Booleans are real `true`/`false` in the API, and the session time zone is UTC.
- **Completeness check.** `POST /api/v1/projects/:projectId/completeness` and the **Completeness** tab replace Validate and readiness. It also carries the useful non-network preflight checks as `flow.firewall.verified`, `flow.raci.accountable`, `flow.credentials.documented` and `flow.mapping.target.webhook`.
- **Mapping preview.** `POST /api/v1/mappings/:id/preview` and a **Preview** button in the Field rules window run a sample record through the active rules and write nothing.
- **Design export.** `export.pdf`, `export.json` and `export.yaml` under `/api/v1/projects/:projectId/`, with **PDF**, **JSON** and **YAML** buttons in the project bar. The JSON and YAML use stable IDs only and a `formatVersion` field.
- **Docs and UI wording** now say "design and document".

**Exit criteria (met):** IMP installs, runs and passes its tests with only `imp-app` and `imp-postgres`; no engine code or mock containers remain; `uninstall.sh --purge --remove-quadlets` leaves nothing behind.

[↑ Back to TOC](#table-of-contents)

### Phase 1: Link and observe

- Execution targets per environment (engine kind, URL, API key secret name), with "test connection".
- Link a flow to a workflow per environment; show workflow state and observed executions.
- Fill `verified_working_at_UTC` from a successful observed execution.
- Optional bundled `imp-n8n` container on the shared PostgreSQL for dev and self-hosting.

**Status: done, 2026-11-22.**

**What shipped:**

- **Switch.** Platform setting `executionAdapterEnabled` (Admin › Settings, `PATCH /api/v1/settings`), off by default. While off nothing visible changes: the project and flow adapter routes answer `409 execution_adapter_disabled` and `GET /flows/:id/implementations` returns `{ "enabled": false, "items": [] }`. Platform admins may prepare execution targets while it is off.
- **Execution targets** (Admin › **Execution targets**, platform admin): name, engine `n8n`, base URL (https, or http only when the host is loopback or a private IP literal; no credentials, query or fragment), the *name* of the API key secret (`IMP_SECRET_[A-Z0-9_]+`), an optional client restriction, notes, and **Test connection**. Archive and restore; create, update, archive and restore are audited. With `IMP_OUTBOUND_BLOCK_PRIVATE=1` outbound calls to n8n and Git targets also refuse loopback, RFC 1918 and IPv6 ULA addresses (link-local and cloud metadata addresses are always blocked); leave it unset when using the bundled loopback n8n/Forgejo. A generated workflow in n8n is overwritten only if IMP created it. Manual Refresh calls to n8n are throttled (`IMP_MANUAL_REFRESH_THROTTLE_MS`, default 30000).
- **Flow implementation links.** At most one active link per flow and environment. Linking and unlinking need the integration manager role and are allowed on locked and approved projects (not on archived ones), because a link is implementation metadata, not design. Refresh needs editor or higher; reading needs viewer. Link and unlink are audited.
- **Observed runs.** Each sync reads the workflow state and its new runs (100 per page, at most 5 pages, plus up to 10 cached runs still in progress), fetches the error message for up to 5 new failed runs, and keeps the newest 500 runs per link in `execution_observation` (a cache, not audited). A successful run sets `flow.verified_working_at_UTC`.
- **Background sync** every `IMP_EXECUTION_SYNC_MINUTES` (default 15, `0` = off), skipped while the adapter is off.
- **UI.** Flow › **Implementation** tab (only when the adapter is on): per environment the workflow, its active state, the last observed run (local time `yyyy-MM-dd HH:mm:ss`), 7-day success and failure counts, **Open in n8n**, **Show runs**, **Refresh**, **Unlink**, and a **Link a workflow** form with workflow search. Runs are labelled "observed in n8n".
- **Bundled n8n.** Optional `imp-n8n` container (`docker.io/n8nio/n8n:2.46.5`) in `imp-pod`, installed with `./scripts/install.sh --with-n8n`, removed with `--without-n8n`; own `n8n` database and role on `imp-postgres`; UI and API on `127.0.0.1:28604` only. See [`operations.md`](./operations.md).

**Decisions taken:**

- **One n8n instance per environment** is the assumed setup (answers open question 1). n8n's built-in environments are an Enterprise feature and are not used.
- **Community edition** is the baseline (answers open question 6): Phase 1 only uses the public REST API with an API key.
- **Secrets by environment variable name.** IMP stores only the name of an `IMP_SECRET_…` variable in the app's `.env`; the API key value never reaches the database, the API or the UI.
- **Targets are not bound to an environment** in the schema; the environment is chosen per link.

**Exit criteria (met):** with the adapter off, nothing changes for users; with it on, a linked flow shows its last observed run.

[↑ Back to TOC](#table-of-contents)

### Phase 2: Version and snapshot

- Git target per client (remote, branch, token secret name).
- Commit a design release on approval, lock or explicit release; tag it.
- With the execution adapter: export linked workflows to the same repository.
- Optional bundled `imp-forgejo` container on the shared PostgreSQL.

**Status: done, 2026-11-22.**

**What shipped:**

- **Switch.** Platform setting `gitTargetEnabled` (Admin › Settings, `PATCH /api/v1/settings`), off by default. While off, `GET /projects/:id/releases` returns `enabled: false`, creating or retrying a release answers `409 git_target_disabled`, and design export stays a file download.
- **Git targets** (Admin › **Git targets**, platform admin): host kind (`forgejo`, `github`, `gitlab`, `generic`), HTTPS remote URL (no credentials; plain http only for loopback, e.g. the bundled Forgejo), branch, user name, the *name* of the token secret (`IMP_SECRET_…`), client (or the default target), commit author, and whether approval and lock release automatically. One active target per client plus one default. **Test connection** runs `git ls-remote`. Create, update, archive and restore are audited.
- **Releases** (`design_release`, `design_release_file`): version N+1 per project, tag `<PROJECT>-vN`, made on approval, on lock (both in the background, as the user who approved or locked) or by the integration manager with an optional note. The files are built once and stored, so a failed push is retried with the same content (by the integration manager, and in the background every `IMP_GIT_RETRY_MINUTES`). Creating a release is audited; the push outcome is technical state.
- **Content** under `projects/<PROJECT>/`: `design/design.yaml` and `design/design.json` (the export model, `formatVersion` 1), `docs/design.md` (the PDF's document model as Markdown), `release.json`, and with the execution adapter on `workflows/<FLOW>.<ENV>.json` with the workflow's version ID pinned in `release.json`. Workflows keep only their definition; sensitive-looking parameter values and URL query parameters, webhook IDs and webhook paths are redacted, keys are sorted.
- **Git mechanics.** The git CLI in the app image commits and pushes over HTTPS; the token is passed via `GIT_ASKPASS`, never in a URL, file or log. The commit is built in git's index only (no checkout), so nothing from the remote is written to or followed on disk. The project's directory is replaced as a whole; tags are annotated and never moved, and a retry recognises its own tag by an `IMP-Release:` marker. An older release pushed after a newer one (a retried failure) is tagged on a side commit and does not move the branch, which always shows the newest design. Releases of one project are numbered in the order they are built.
- **UI.** Project › **Releases** tab (status, trigger, local time, commit and tag links, **Release now**, **Retry push**); Admin › **Git targets**; the switch on Admin › **Settings**.
- **Bundled Forgejo.** Optional `imp-forgejo` container (`codeberg.org/forgejo/forgejo:15.0.12-rootless`, Forgejo 15 LTS) in `imp-pod`, installed with `./scripts/install.sh --with-forgejo`, removed with `--without-forgejo`; own `forgejo` database and role on `imp-postgres`; web and Git on `127.0.0.1:28605` only. See [`operations.md`](./operations.md#git-host-forgejo-optional).

**Decisions taken:**

- **Format: YAML and JSON, plus Markdown docs** (answers open question 2). Both carry the stable-ID export model with `formatVersion`; keys and lists are in a fixed order so diffs between releases stay small.
- **Integration manager releases** (answers open question 3). Automatic releases run as whoever approves or locks; Git targets are platform-admin only. Deployments are Phase 4.
- **One repository per client** (answers open question 4), with a default target for clients without one.

**Exit criteria (met):** each approved project has a tagged release in Git; with Git disabled, design export still works as a file download.

[↑ Back to TOC](#table-of-contents)

### Phase 3: Drift check

- Compare the design release with the workflow: trigger type and schedule, systems and hosts called, credentials referenced, mappings covered.
- Show differences on the flow and in a project report; optionally run the check in CI.

**Status: done, 2026-11-23.**

**What shipped:**

- **Switch.** No new setting: the drift check is on when both `executionAdapterEnabled` and `gitTargetEnabled` are on. Otherwise `GET /flows/:id/drift` and `GET /projects/:projectId/drift` return `{ "enabled": false, … }` and the check routes answer `409 drift_check_disabled`.
- **Baseline.** The project's **latest design release**: its stored `design/design.json` and `release.json` (from `design_release_file`, so no Git round trip). The live design is not compared; release the design again after changing it.
- **Facts.** `describeForDrift(id)` reads the raw n8n workflow and keeps only normalised facts (`src/adapters/driftFacts.ts`): triggers (schedule with cron or interval, legacy cron, webhook and form, manual, sub-workflow, polling), host names from `url`, `baseUrl`, `host` and `hostname` parameters (URLs built from expressions are reported as unresolved), credential references (type, ID, name), field names from Set and Rename Keys nodes, and identifier tokens from string parameters. Disabled nodes and sticky notes are ignored.
- **Rules** (`src/drift/compare.ts`, pure):

  | Rule | Severity | Meaning |
  |---|---|---|
  | `drift.host.undocumented` | error | The workflow calls a host the design does not document for this flow and environment (system base URL or endpoint override, hostname, IP, connectivity FQDN, connection hosts, proxies and gateways) |
  | `drift.trigger.type` | error | No trigger node, or none that matches the design's trigger type; extra triggers are notes |
  | `drift.trigger.schedule` | warning | The cron differs (a leading seconds field of `0` is ignored); an interval rule is a note |
  | `drift.credential.undocumented` | warning | A credential that no credential location of the flow documents as `n8n:<name or ID>` |
  | `drift.mapping.field` | warning | A mapping target field (or its last path segment) does not appear in the workflow |
  | `drift.flow.not_in_release` | warning | The flow is linked but not in the latest release |
  | `drift.host.unused`, `drift.host.unresolved`, `drift.credential.unused`, `drift.workflow.changed`, `drift.workflow.inactive` | info | Notes only; they never make a link drift |

  Status per link: `in_sync` (no error or warning), `drift`, `error` (the workflow or the release could not be read) or `no_release`.
- **Storage.** One row per link in `flow_drift` (a cache, not audited), refreshed after every successful sync (background or Refresh), in the background after every release, by **Check now**, and by CI. A result made against an older release is shown as stale.
- **UI.** Flow › **Drift** tab and Project › **Drift** tab: status, release used, counts, findings, the time and source of the check (local time), and **Check now** for editors.
- **CI.** Platform admins create **API tokens** (Admin › API tokens): `imp_` plus 32 random bytes, shown once, stored as SHA-256 only, scopes `drift:read` and `drift:check`, optionally restricted to one client, with an optional expiry; create and revoke are audited. Tokens work only on `GET /api/v1/ci/projects/:stableId/drift` and `POST …/drift/check` (at most one fresh check per project every 30 seconds), which are separate from the cookie routes. The answer has `ok`, false on any drift (or with `?failOn=error` only on errors). A Forgejo Actions example is in [`operations.md`](./operations.md#drift-check-in-ci).

**Decisions taken:**

- **Latest design release** is the baseline, not the live design, so the check compares against something reviewed and versioned.
- **Credentials by naming convention.** The core model has no n8n credential column; a credential location with store location `n8n:<credential name>` (or `n8n:<ID>`) documents one.
- **Store and refresh** results instead of checking on every page view, so the UI never waits on n8n.
- **Isolated token routes.** API tokens never act as a user and cannot reach the cookie routes.

**Exit criteria (met):** a workflow node calling an undocumented host is flagged as `drift.host.undocumented` (error) on the flow, in the project report and in the CI answer (`tests/drift-check.test.ts`).

[↑ Back to TOC](#table-of-contents)

### Phase 4: Generate and deploy

- Generate an inactive n8n workflow skeleton from an approved flow: triggers, HTTP nodes per endpoint, a Code node built from the field rules, an Error Trigger workflow.
- Deliver it as a pull request; developers finish it; CI validates and deploys per environment.
- Deployment beyond DEV only for approved or locked projects.

**Status: done, 2026-11-23.**

**What shipped:**

- **Switch.** No new setting: generate and deploy are on when both `executionAdapterEnabled` and `gitTargetEnabled` are on (the same condition as the drift check). Otherwise the `GET` routes return `{ "enabled": false, "items": [] }` and the `POST` routes answer `409 deploy_disabled`.
- **Generate** (`src/generate/`): `POST /flows/:id/generate` (integration manager), `GET /flows/:id/generations`, `POST /workflow-generations/:id/retry`. Gates: the project is approved or locked, the flow is complete (`409 flow_incomplete`) and a Git target exists. IMP uses the latest design release (and creates one when there is none, or when the design changed since), so a skeleton always traces back to a released baseline. It writes `projects/<PROJECT>/src/<FLOW>.json` (the inactive workflow), `<FLOW>.error.json` (its Error Trigger workflow) and `<FLOW>.md` (notes on what to finish) to the branch `imp/<PROJECT>-<FLOW>-g<id>`, and opens a pull request on Forgejo, GitHub or GitLab; a `generic` host gets the branch only. Node IDs are stable and keys are sorted, so a regenerated skeleton produces a small diff.
- **Skeleton content.** A trigger from the flow (schedule, webhook or manual), an HTTP Request node per endpoint with the n8n retry settings from the error-handling policy, and a Code node that inlines the transform DSL runtime, so the workflow needs nothing from IMP at run time. `partial_failure` `continue` drops failed records, `halt` throws. n8n caps node retries at 5 tries and 5000 ms; a policy beyond that adds a warning (`generate.retry.capped`, `generate.retry.wait`, `generate.retry.backoff`) shown on the generation and in the notes file. Endpoint base URLs are placeholders, `__IMP_BASE_URL__[<endpoint>]__`, that IMP resolves per environment at deploy time.
- **Deploy** (`src/deploy/`): `POST /flows/:id/deploy` with `{ environment, commitSha?, activate }` (integration manager), `GET /flows/:id/deployments` and `GET /projects/:projectId/deployments`. IMP reads the workflow files from the Git target's branch at a commit that is on that branch (the head by default), so only merged, reviewed files deploy and callers never send workflow JSON. Refusals: `422 source_unavailable` (commit not on the branch or files missing), `422 source_rejected` (a secret-looking value), `409 deploy_requires_approval` (any environment but DEV needs an approved or locked project), `409 no_deploy_target`, `409 linked_workflow_not_deployed` (the link was made by hand and no earlier successful IMP deployment of this flow recorded that workflow for this environment and target, so it is never overwritten), `409 deploy_in_progress` / `409 generate_in_progress` (a database advisory lock per flow or project serializes runs, also across app instances; the second caller is refused, not queued), `502` when n8n is down. The error workflow is deployed first and set as the main workflow's error workflow; the main workflow is updated (`PUT`) when the flow is linked in that environment, otherwise created (`POST`) and linked. A sync and a drift check (`checked_via` `deploy`) follow. Every attempt, also a refused one, is a `workflow_deployment` row and is audited.
- **First deploy target.** `execution_target.deploy_env_code` names the environment a target serves for the first deploy, when no link exists yet. At most one active target per client scope and environment.
- **CI.** `POST /api/v1/ci/projects/:stableId/flows/:flowStableId/deploy` with a Bearer token of scope `deploy:write`. A client-restricted token sees only its client's projects (`404` otherwise), and a flow and environment deploy at most once every 30 seconds (`429`). The deploy is recorded as `deployed_via` `ci`, `deployed_by` `ci:<token name>`. A Forgejo Actions example is in [`operations.md`](./operations.md#deploy-from-ci).
- **n8n key.** The key also needs the scopes `workflow:create`, `workflow:update`, `workflow:activate` and `workflow:deactivate`. Existing installs rotate it with `./scripts/n8n-admin.sh --rotate-key`.
- **UI.** Flow › **Deploy** tab (generate, deploy, history), Project › **Deployments** tab, and the new admin fields: Git target **API base URL**, execution target **Deploy environment** and the token scope `deploy:write`.

**Decisions taken:**

- **Deploys go through IMP**, not straight from the Git host to n8n, so the n8n API keys stay in IMP and neither the Git host nor its runner holds them. CI is a caller of the IMP API, not a deployer.
- **Inline DSL runtime.** The Code node carries the transform runtime, so a deployed workflow is self-contained and does not call IMP.
- **Pull requests on Forgejo, GitHub and GitLab.** The API is derived from the HTTPS remote URL (`api_base_url` overrides it); other hosts get the branch only.
- **Integration manager role, CI as a system actor** (answers open question 3). A CI deploy acts as `ci:<token name>`, not as a user.
- **Merged files only.** The workflow that is deployed is the one in Git at a commit on the target branch, never one sent in the request.

**Exit criteria (met):** an approved sample flow reaches DEV n8n through a reviewed pull request and is observed running (`tests/generate-deploy.test.ts`, `tests/n8n-skeleton.test.ts`).

[↑ Back to TOC](#table-of-contents)

## What happens to the built-in engine

All of this was done in Phase 0 (2026-11-22).

| Part | Fate |
|---|---|
| Job queue, worker, scheduler, outbox | Removed |
| REST/webhook connectors, `safeFetch`, outbound allow-list | Removed |
| Inbound webhook receiver, dead letters, reprocess, reconciliation | Removed |
| "Run now", "Preflight" button, Dead-letter tab | Removed |
| Runtime tables (8) | Not ported to PostgreSQL |
| `imp-stub-crm`, `imp-stub-billing`, `src/stubs/` | Removed; tests stop resetting them |
| Transform DSL (`src/engine/transform.ts`) | **Kept**, moved out of `engine/`: powers mapping preview and Phase 4 Code-node generation (see [`concepts.md`](./concepts.md#the-transform-dsl)) |
| Readiness checks (`src/validate/readiness.ts`) | **Kept**, reworded as completeness checks (`src/validate/completeness.ts`) |
| Preflight's non-network checks (firewall verified, credentials documented, Accountable set) | **Kept** as part of completeness checks |
| Engine-flavoured fields (`trigger_cron`, `idempotency_key_jsonpath`, `version_jsonpath`, `webhook_secret_env_var`) | Kept as documentation fields |
| `IMP_SYS_*` env-var credential values | No longer read; credential locations stay as documented references |

[↑ Back to TOC](#table-of-contents)

## Security

- IMP stores no integration secrets. n8n and Git tokens live in the `.env` file, referenced by name.
- An n8n API key can create workflows that run code: restrict who may configure execution targets (platform admin) and who may link or deploy (integration manager), and audit every adapter action. Phase 1 does this: targets are platform-admin only, links need the integration manager role, and target and link changes are audited (cached observations are not). Phase 4 adds deploys, which need the integration manager role or a CI token with `deploy:write`, are audited, and refuse secret-looking values in the workflow.
- Deployment beyond DEV requires an approved or locked project. Deploys read only merged files from Git; the n8n API keys never leave IMP.
- Removing the engine removes IMP's outbound calls to customer systems, the inbound webhook endpoint and the SSRF surface around `safeFetch`.
- Adapter calls go only to configured n8n and Git URLs, and every call passes the outbound checks in `src/shared/net.ts` (used by `n8n.ts`, `gitHost.ts` and `git.ts`):
  - Transport, checked when a target is saved: `https`; plain `http` only to a loopback host. An n8n target may also use `http` to a private IP literal (RFC 1918, CGNAT, IPv6 ULA); Git targets may not.
  - Address, checked before each request against every address the host resolves to: link-local (cloud metadata), unspecified, multicast and reserved addresses are always refused, also in IPv4-mapped, NAT64 and 6to4 form.
  - `IMP_OUTBOUND_BLOCK_PRIVATE=1` also refuses loopback and private ranges (leave unset with the bundled loopback n8n/Forgejo).
  - The name is resolved again by the HTTP client, so DNS rebinding between check and request is not covered.
- API tokens for CI (Phases 3 and 4) are stored as SHA-256 only, are shown once, carry narrow scopes, may be restricted to one client and expire or are revoked; they only reach the `/api/v1/ci/...` routes. Drift findings keep host names and credential names, never parameter values or secrets.
- PostgreSQL: per-service roles, no published port, no superuser for applications.

[↑ Back to TOC](#table-of-contents)

## Licensing

| Component | License | Implication |
|---|---|---|
| IMP | AGPL-3.0-or-later | Network use counts as distribution: users of a modified IMP served over a network must be offered its source |
| n8n | Sustainable Use License (fair-code, not OSI open source) | Internal business use is allowed. Hosting n8n as a service for others or embedding it in a sold product is restricted. Source-control environments, external secrets, SSO and log streaming are Enterprise features. |
| Forgejo | GPL-3.0-or-later | Fine as a separate service talked to over its API |
| PostgreSQL | PostgreSQL License (permissive) | No constraints |

IMP talking to a customer's own n8n over its API carries little risk. **Shipping n8n inside IMP's pod for others needs a legal check first.** License terms above are as understood at the time of writing; confirm before release.

[↑ Back to TOC](#table-of-contents)

## Operations

- **Production:** IMP connects to customer-owned n8n and Git hosts. The bundled containers are a convenience, not a requirement.
- **Dev and self-hosted:** optional `imp-n8n` and `imp-forgejo` Quadlet units in `imp-pod`, enabled with flags on `scripts/install.sh` (e.g. `--with-n8n`, `--with-forgejo`). `uninstall.sh` removes them and their databases' data only with `--purge`. `imp-n8n` and `--with-n8n` / `--without-n8n` exist since Phase 1, `imp-forgejo` and `--with-forgejo` / `--without-forgejo` since Phase 2 (see [`operations.md`](./operations.md)).
- **Pinning:** pin the PostgreSQL major, an n8n version and a Forgejo LTS release. n8n node `typeVersion`s change between releases, which affects drift checks and generated workflows.
- **n8n encryption key:** `N8N_ENCRYPTION_KEY` must be a stable value in the n8n env file (`.env.n8n`, separate from the app's `.env`); losing it makes stored n8n credentials unreadable.
- **Forgejo Actions** needs a separate runner (`forgejo-runner`) able to run jobs in containers; it is only needed for the Phase 3 and Phase 4 CI workflows, which call IMP and need no n8n key.
- **Backup:** one `pg_dump` per database; Forgejo repositories also live in its data volume.

[↑ Back to TOC](#table-of-contents)

## Open questions

1. ~~Environments in n8n: one instance per environment, or one instance with Enterprise environments?~~ **Answered in Phase 1: one instance per environment.**
2. ~~Design release format: YAML or JSON, and how stable must it be for diffs?~~ **Answered in Phase 2: both, plus Markdown docs; stable key order and `formatVersion`.**
3. ~~Who may create releases and trigger deployments: integration manager only, or also designers?~~ **Answered in Phases 2 and 4: the integration manager creates releases (automatic releases run as whoever approves or locks) and may deploy, as may a CI token with scope `deploy:write` (acting as a system actor).**
4. ~~Git repository granularity: one per client (proposed) or one per project?~~ **Answered in Phase 2: one per client.**
5. ~~Data migration: is an export/import from existing MariaDB installs needed, or can installs start fresh?~~ **Answered: start fresh.** There is no MariaDB to PostgreSQL data copy. Existing installs run `uninstall.sh --purge` and re-seed.
6. ~~Which n8n edition is the baseline: Community or Enterprise?~~ **Answered in Phase 1: Community.**

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
