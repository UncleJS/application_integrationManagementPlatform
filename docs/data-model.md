# Data Model

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The schema is defined only by the SQL migrations in `src/db/migrations/`. This document walks through it: what each table is for, its key columns and constraints, and the patterns used everywhere (archive-only lifecycle, generated `*_active` uniqueness, environment overlays, idempotency). The app talks to MariaDB with plain SQL through `mysql2` (`src/db/client.ts`); there is no ORM layer and no TypeScript copy of the schema.

## Table of Contents

- [Schema source and migrations](#schema-source-and-migrations)
- [Overview diagram](#overview-diagram)
- [Patterns used throughout](#patterns-used-throughout)
  - [Archive-only lifecycle](#archive-only-lifecycle)
  - [Uniqueness among active rows (generated `*_active` columns)](#uniqueness-among-active-rows-generated-_active-columns)
  - [Environment overlays](#environment-overlays)
  - [Stable IDs](#stable-ids)
  - [UTC time convention](#utc-time-convention)
- [Identity and access](#identity-and-access)
  - [`app_user`](#app_user)
  - [`app_session`](#app_session)
  - [`project_member`](#project_member)
  - [`client`](#client)
  - [`user_group`](#user_group)
  - [`user_group_member`](#user_group_member)
  - [`platform_setting`](#platform_setting)
  - [`role_assignment`](#role_assignment)
  - [Effective roles](#effective-roles)
- [ID sequencing](#id-sequencing)
  - [`id_sequence`](#id_sequence)
- [Project and environments](#project-and-environments)
  - [`project`](#project)
  - [`environment`](#environment)
- [People and RACI](#people-and-raci)
  - [`person`](#person)
  - [`project_person_member`](#project_person_member)
  - [`project_person`](#project_person)
  - [`person_role_option`](#person_role_option)
  - [`raci_assignment`](#raci_assignment)
- [Systems and endpoints](#systems-and-endpoints)
  - [`system`](#system)
  - [`system_person`](#system_person)
  - [`endpoint`](#endpoint)
  - [`endpoint_env_overlay`](#endpoint_env_overlay)
- [Network: connections, connectivity, path intermediaries](#network-connections-connectivity-path-intermediaries)
  - [`connection`](#connection)
  - [`connection_env_overlay`](#connection_env_overlay)
  - [`connection_person`](#connection_person)
  - [`connectivity`](#connectivity)
  - [`path_intermediary` and `path_intermediary_target`](#path_intermediary-and-path_intermediary_target)
- [Credentials](#credentials)
  - [`credential_location`](#credential_location)
  - [`credential_location_env_overlay`](#credential_location_env_overlay)
- [Mappings and field rules](#mappings-and-field-rules)
  - [`data_mapping`](#data_mapping)
  - [`field_rule`](#field_rule)
- [System of record](#system-of-record)
  - [`system_of_record`](#system_of_record)
- [Flows and their links](#flows-and-their-links)
  - [`flow`](#flow)
  - [`flow_connection`](#flow_connection)
  - [`flow_mapping`](#flow_mapping)
  - [`flow_dependency`](#flow_dependency)
- [Firewall rules](#firewall-rules)
  - [`firewall_rule`](#firewall_rule)
  - [`firewall_rule_connection`, `firewall_rule_flow`](#firewall_rule_connection-firewall_rule_flow)
  - [`firewall_rule_env_overlay`](#firewall_rule_env_overlay)
- [Requirements, rules, error policy](#requirements-rules-error-policy)
  - [`functional_req`, `non_functional_req`, `business_rule`](#functional_req-non_functional_req-business_rule)
  - [`error_handling_policy`](#error_handling_policy)
  - [`open_question`, `assumption`, `risk`, `glossary_term`](#open_question-assumption-risk-glossary_term)
- [Runtime tables (the engine's working set)](#runtime-tables-the-engines-working-set)
  - [`job_queue`](#job_queue)
  - [`flow_run`](#flow_run)
  - [`flow_run_step`](#flow_run_step)
  - [`record_sync_log`](#record_sync_log)
  - [`dead_letter`](#dead_letter)
  - [`reconciliation_report`](#reconciliation_report)
  - [`preflight_report`](#preflight_report)
- [Audit and outbox](#audit-and-outbox)
  - [`audit_entry`](#audit_entry)
  - [`outbox_event`](#outbox_event)
- [Quick-reference: which tables have what](#quick-reference-which-tables-have-what)
- [License](#license)

## Schema source and migrations

| Migration | What it adds |
|---|---|
| `0001_initial.sql` | the 48 base tables |
| `0002_security_api.sql` | `project_member`, `endpoint.webhook_secret_env_var`, `audit_entry.project_id`, extra indexes and foreign keys, hashed session ids |
| `0003_engine.sql` | job leases and schedule slots, versioned idempotency keys, dead-letter dedupe, outbox claims, one reconciliation report per run |
| `0004_endpoint_version_jsonpath.sql` | `endpoint.version_jsonpath` (webhook record version) |
| `0005_clients_rbac.sql` | `client`, `project.client_id`, `user_group`, `user_group_member`, `role_assignment` (backfilled from `project_member`), `app_user.must_change_password` / `password_changed_at_UTC`, `person.user_id`, audit action `password_reset` |
| `0006_project_lock.sql` | `project.lock_level` / `locked_UTC` / `locked_by_user_id` / `lock_reason` (manual project lock, with check constraint `chk_project_lock`), audit actions `lock` and `unlock` |
| `0007_network_addresses.sql` | `system.hostname` / `ip_address`, `connection.source_ip` / `dest_ip`, and the same `source_ip` / `dest_ip` on `connection_env_overlay` |
| `0008_person_role_options.sql` | `person_role_option` (client and project "People roles" options that extend the built-in `project_person.role` list) |
| `0009_central_people.sql` | central people: `person.scope_type` ('global', 'client', 'project') and `person.client_id`, `person.project_id` now NULL (check constraint `chk_person_scope`), one global person per user (`global_user_active`), and `project_person_member` (a central person added to a project) |

`scripts/migrate.ts` applies the files in name order and records each one in `schema_migrations` (`name`, `applied_at_UTC`). It runs inside the `imp-dev` container:

```bash
./scripts/migrate.sh
```

To look at the live schema:

```bash
podman exec imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" imp -e "SHOW TABLES"'
podman exec imp-mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" imp -e "SELECT * FROM schema_migrations"'
```

A schema change is always a new numbered migration file; applied migrations are never edited.

[↑ Back to TOC](#table-of-contents)

## Overview diagram

The main CONFIG and runtime relationships (overlays, people, firewall and documentation tables left out):

```mermaid
erDiagram
  project ||--o{ environment : has
  client ||--o{ project : groups
  project ||--o{ role_assignment : "scope project"
  client ||--o{ role_assignment : "scope client"
  app_user ||--o{ role_assignment : "granted (user)"
  user_group ||--o{ role_assignment : "granted (group)"
  project ||--o{ system : has
  system ||--o{ endpoint : exposes
  endpoint ||--o{ connection : "source or dest"
  endpoint ||--o{ data_mapping : "source or target"
  data_mapping ||--o{ field_rule : has
  connection ||--o{ credential_location : uses
  endpoint ||--o{ credential_location : uses
  project ||--o{ flow : has
  flow ||--o{ flow_mapping : links
  data_mapping ||--o{ flow_mapping : "linked by"
  flow ||--o{ flow_connection : links
  connection ||--o{ flow_connection : "linked by"
  flow ||--o{ job_queue : queues
  job_queue ||--o{ flow_run : runs
  flow_run ||--o{ flow_run_step : has
  flow_run ||--o{ record_sync_log : writes
  flow_run ||--o{ dead_letter : writes
  flow_run ||--o| reconciliation_report : has
  dead_letter ||--o{ job_queue : reprocessed_by
```

[↑ Back to TOC](#table-of-contents)

## Patterns used throughout

Read these once; every table below assumes them.

[↑ Back to TOC](#table-of-contents)

### Archive-only lifecycle

Almost every CONFIG table has:

```sql
created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
                ON UPDATE CURRENT_TIMESTAMP(6),
archived_at_UTC DATETIME(6) NULL
```

`archived_at_UTC IS NULL` means the row is **active**. Archiving is `UPDATE … SET archived_at_UTC = UTC_TIMESTAMP(6)`; restoring sets it back to `NULL`. The API has no hard-delete path for CONFIG rows.

[↑ Back to TOC](#table-of-contents)

### Uniqueness among active rows (generated `*_active` columns)

MariaDB has no partial unique indexes (no `WHERE archived_at_UTC IS NULL` on a UNIQUE), so the schema uses STORED generated columns that become `NULL` once the row is archived, and puts the UNIQUE on the generated column. Example from `project`:

```sql
stable_id_active VARCHAR(32) GENERATED ALWAYS AS
  (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
UNIQUE KEY uk_project_stable_id_active (stable_id_active)
```

Active rows hold the value; archived rows hold `NULL`. A UNIQUE index allows many `NULL`s and one copy of each non-`NULL` value, so you can archive `PROJ-01` and create a new `PROJ-01`.

The same names appear throughout: `email_active`, `name_active`, `stable_id_active`, `code_active`, `role_active`, `local_seq_active`, `env_active`, `connection_active`, `mapping_active`, `flow_active`, `conn_active`, `responsibility_active`, `entity_active`, `term_active`, `is_accountable_active`, `user_active` (`project_member`) and `key_active` (`dead_letter`).

The app never writes these columns; the database computes them. A duplicate-key error on one of them is turned into a 409 `uniqueness_violation` by `src/repo/withAudit.ts`.

[↑ Back to TOC](#table-of-contents)

### Environment overlays

Fields that differ between DEV, TEST, STG and PROD live in companion `*_env_overlay` tables. The parent row holds the default; the overlay holds the per-environment override. Endpoint and credential overlays are resolved in `src/engine/resolve.ts`; connection overlays in `src/engine/preflight.ts`.

| Parent | Overlay | What varies |
|---|---|---|
| `endpoint` | `endpoint_env_overlay` | `base_url` |
| `connection` | `connection_env_overlay` | `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr`, `ports` |
| `credential_location` | `credential_location_env_overlay` | `store_location`, `env_var_name` |
| `firewall_rule` | `firewall_rule_env_overlay` | `status`, `change_ref`, `notes` |

Each overlay has a `UNIQUE KEY uk_*_env (parent_id, env_active)`, so a parent has at most one active overlay per environment.

[↑ Back to TOC](#table-of-contents)

### Stable IDs

Human-friendly identifiers are issued by `src/repo/ids.ts` from `id_sequence`, inside the caller's transaction (`SELECT … FOR UPDATE`):

- A global counter at `(project_id=0, entity_type='project')` gives `PROJ-01`, `PROJ-02`, …
- Per-project counters give `SYS-A` … `SYS-Z`, `SYS-AA`, … (bijective base 26), and `CONN-NN`, `MAP-NN`, `FLOW-NN`, `FW-NN`, `FR-NN`, `NFR-NN`, `BR-NN`.
- Endpoints use a per-system `local_seq` (1, 2, 3, …) and a generated dotted ID `CONCAT(system_stable_id, '.E', local_seq)`, for example `SYS-A.E1`. The system's stable ID is copied onto the endpoint row because a generated column cannot read another table.

[↑ Back to TOC](#table-of-contents)

### UTC time convention

Every date/time column ends in `_UTC` and holds UTC. The server runs with `--default-time-zone=+00:00`, and `src/db/client.ts` also sets `time_zone = '+00:00'` and a strict `sql_mode` on every pooled connection. Code writes times with `UTC_TIMESTAMP(6)`, never `NOW()`. See [`concepts.md`](./concepts.md#utc-time-convention).

[↑ Back to TOC](#table-of-contents)

## Identity and access

[↑ Back to TOC](#table-of-contents)

### `app_user`

Application users (people who sign in).

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `email` | VARCHAR(255) NOT NULL | |
| `display_name` | VARCHAR(255) NOT NULL | |
| `password_hash` | VARCHAR(255) NOT NULL | argon2id via `Bun.password` (`src/auth/passwords.ts`) |
| `role` | ENUM('admin','editor','viewer') | global role, default `viewer` |
| `last_login_at_UTC` | DATETIME(6) | set on login |
| `must_change_password` | TINYINT(1) | since `0005`; set for new users and after an admin reset. While set, the API answers 403 `password_change_required` except for `/auth/me`, `/auth/password` and `/auth/logout` |
| `password_changed_at_UTC` | DATETIME(6) | since `0005`; last self-service change |
| `redacted_at_UTC` | DATETIME(6) | PII redaction marker |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `email_active`.

[↑ Back to TOC](#table-of-contents)

### `app_session`

Server-side sessions. The cookie carries a random token; the table stores only **its SHA-256 hash** as `id` (since `0002`, which also revoked every older session).

| Column | Type | Notes |
|---|---|---|
| `id` | CHAR(64) PK | sha256 hex of the session token |
| `user_id` | BIGINT UNSIGNED FK → app_user | |
| `created_at_UTC` | DATETIME(6) | |
| `expires_at_UTC` | DATETIME(6) NOT NULL | 12 hours after login |
| `revoked_at_UTC` | DATETIME(6) | set on logout |

Indexes `idx_app_session_user` and `idx_app_session_expires`.

[↑ Back to TOC](#table-of-contents)

### `project_member`

Added in `0002`. Grants a user access to one project. Admins see every project without a membership row; any other user sees only projects they are a member of (a non-member gets 404).

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `project_id` | FK → project | |
| `user_id` | FK → app_user | |
| `role` | ENUM('editor','viewer') | default `viewer`; editors may change the project's CONFIG |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `(project_id, user_active)`. Index `idx_project_member_user (user_id, archived_at_UTC)`. The migration made every existing project's creator (from the audit log) an editor.

Since `0005` this table is no longer read: its active rows were copied into `role_assignment` and the API under `/projects/:id/members` now works on direct user grants at project scope. It will be dropped in a later migration.

[↑ Back to TOC](#table-of-contents)

### `client`

Added in `0005`. Groups projects ("Client / System" in the UI). A project with `client_id` NULL is "Unassigned". A client can only be archived when it has no active projects.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `code` | VARCHAR(32) | short code, e.g. `ACME` |
| `name` | VARCHAR(255) | |
| `description` | TEXT | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `code_active`, `name_active`.

[↑ Back to TOC](#table-of-contents)

### `user_group`

Added in `0005`. A named set of users; a role granted to a group applies to each active member while the group is active.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `name` | VARCHAR(255) | |
| `description` | TEXT | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `name_active`.

[↑ Back to TOC](#table-of-contents)

### `user_group_member`

Added in `0005`. Membership of a user in a group.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `group_id` | FK → user_group | |
| `user_id` | FK → app_user | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `(group_id, user_active)`.

[↑ Back to TOC](#table-of-contents)

### `platform_setting`

Added in `0011`. Platform-wide settings, exactly one row (`id = 1`, enforced by the check `chk_platform_setting_single`; seeded by the migration and recreated by `PATCH /settings` if missing).

| Column | Type | Notes |
|---|---|---|
| `id` | TINYINT UNSIGNED PK | always `1` |
| `owner_company_name` | VARCHAR(255) NULL | the company that owns the platform; while set, it is `person.org` of every global person |
| `owner_company_code` | VARCHAR(32) NULL | optional short code (letters, digits, `-`, `_`) |
| `updated_by` | FK → app_user NULL | last admin to change it |
| `created_at_UTC`, `updated_at_UTC` | DATETIME(6) | UTC |

[↑ Back to TOC](#table-of-contents)

### `role_assignment`

Added in `0005`. A role granted to a user or a group, at client or project scope.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `principal_type` | ENUM('user','group') | |
| `user_id` / `group_id` | FK → app_user / user_group | exactly one, matching `principal_type` |
| `scope_type` | ENUM('client','project') | |
| `client_id` / `project_id` | FK → client / project | exactly one, matching `scope_type` |
| `role` | ENUM('client_admin','integration_manager','editor','viewer') | `client_admin` only at client scope; `integration_manager` only at project scope and only for a user |
| `granted_by_user_id` | FK → app_user | NULL for the backfill and the system actor |
| `created/updated/archived_at_UTC` | | standard |

The rules in the role column are CHECK constraints. Generated columns back two unique keys:

- `principal_active` + `scope_ref`: one active grant per principal and scope, `(principal_type, principal_active, scope_type, scope_ref)`.
- `im_project_active` (the project id of an active `integration_manager` row): at most one integration manager per project.

```mermaid
erDiagram
  client ||--o{ project : groups
  app_user ||--o{ user_group_member : in
  user_group ||--o{ user_group_member : has
  app_user ||--o{ role_assignment : "granted (user)"
  user_group ||--o{ role_assignment : "granted (group)"
  client ||--o{ role_assignment : "scope client"
  project ||--o{ role_assignment : "scope project"
  app_user |o--o{ person : "linked contact"
  project |o--o{ person : "own (project scope)"
  client |o--o{ person : "client scope"
  project ||--o{ project_person_member : "adds central"
  person ||--o{ project_person_member : "member of"
  client {
    bigint id PK
    varchar code
    varchar name
  }
  user_group {
    bigint id PK
    varchar name
  }
  user_group_member {
    bigint id PK
    bigint group_id FK
    bigint user_id FK
  }
  role_assignment {
    bigint id PK
    enum principal_type
    bigint user_id FK
    bigint group_id FK
    enum scope_type
    bigint client_id FK
    bigint project_id FK
    enum role
  }
  person {
    bigint id PK
    enum scope_type
    bigint client_id FK
    bigint project_id FK
    bigint user_id FK
  }
  project_person_member {
    bigint id PK
    bigint project_id FK
    bigint person_id FK
  }
```

[↑ Back to TOC](#table-of-contents)

### Effective roles

`src/repo/rbac.ts` holds the single definition. A grant applies to a user when it is active and names the user, or names an active group the user is an active member of. Grants at the scope of an archived client are ignored.

- **Project role** = the highest applying grant at project scope or at the project's client scope, ranked viewer < editor < integration_manager (`client_admin` counts as integration_manager). Platform admins and the system actor count as integration_manager everywhere.
- **Client role** = the highest applying client-scope grant.
- A project with no applying grant is invisible (404). Editors may change CONFIG; managing members and grants needs integration_manager; appointing the integration manager needs a platform admin or client_admin.
- Whoever creates a project becomes its integration manager.

```mermaid
flowchart LR
  U[app_user] -->|direct| RA[role_assignment]
  U -->|member of| G[user_group] -->|group grant| RA
  RA -->|project scope| P[project role]
  RA -->|client scope| C[client role]
  C -->|inherited by the client's projects| P
  P --> E[effective = highest rank]
```

[↑ Back to TOC](#table-of-contents)

## ID sequencing

[↑ Back to TOC](#table-of-contents)

### `id_sequence`

Counter rows used by `src/repo/ids.ts`. The PK is `(project_id, entity_type)`. `project_id=0` holds global counters (today only the project counter). Seeded with `(0, 'project', 1)`.

| Column | Type | Notes |
|---|---|---|
| `project_id` | BIGINT UNSIGNED | 0 for global |
| `entity_type` | VARCHAR(64) | `project`, `system`, `connection`, `mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| `next_value` | INT UNSIGNED | bumped under `FOR UPDATE` |
| `updated_at_UTC` | DATETIME(6) | |

[↑ Back to TOC](#table-of-contents)

## Project and environments

[↑ Back to TOC](#table-of-contents)

### `project`

The top-level scope. Owns systems, endpoints, mappings, flows, RACI and the rest.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `stable_id` | VARCHAR(32) | `PROJ-NN` |
| `client_id` | FK → client NULL | since `0005`; NULL = unassigned |
| `name` | VARCHAR(255) | |
| `status` | ENUM('draft','in_review','approved') | an `approved` project must have an Accountable person, and is locked for design edits |
| `lock_level` | ENUM('integration_manager','admin') NULL | since `0006`; the manual lock, NULL = no manual lock |
| `locked_UTC` | DATETIME(6) NULL | since `0006`; when the manual lock was set |
| `locked_by_user_id` | FK → app_user NULL | since `0006`; who set it (NULL for a system actor) |
| `lock_reason` | VARCHAR(500) NULL | since `0006`; optional free text |
| `problem_statement`, `desired_outcome`, `scope`, `out_of_scope` | TEXT | scoping fields |
| standard timestamps | | |

**Unique among active**: `name_active`, `stable_id_active`.

**Check `chk_project_lock`**: either all four lock columns are NULL, or `lock_level` and `locked_UTC` are both set (`locked_by_user_id` and `lock_reason` may stay NULL).

**Lock state.** The API adds two computed fields to every project row:

- `lock_state`: `lock_level` when set, otherwise `'approved'` when `status = 'approved'`, otherwise NULL. A manual lock wins over the approved status. The approved lock has no column; it follows `status`.
- `locked_by_name`: `app_user.display_name` of `locked_by_user_id`.

While `lock_state` is not NULL, `assertProjectWritable` (`src/repo/scope.ts`) rejects design edits in the project with `409`. Runs, dead-letter reprocessing and role grants pass `allowLocked` and go through. Unlocking clears all four columns.

[↑ Back to TOC](#table-of-contents)

### `environment`

DEV, TEST, STG and PROD per project, created together with the project.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `project_id` | FK → project | |
| `code` | VARCHAR(16) | `DEV` / `TEST` / `STG` / `PROD` |
| `name` | VARCHAR(64) | display name |
| `ordinal` | SMALLINT UNSIGNED | 1 to 4 |
| `notes` | TEXT | |

**Unique among active**: `(project_id, code_active)`.

[↑ Back to TOC](#table-of-contents)

## People and RACI

[↑ Back to TOC](#table-of-contents)

### `person`

People (contacts). Since `0009` a person has a scope:

- **project** (the default, and every row from before `0009`): belongs to one project, `project_id` set.
- **client**: in the client's directory, `client_id` set. It can be added to any project of that client.
- **global**: in the platform-wide directory, neither id set. It can be added to any project.

Client and global people are *central*: they are kept once and added to projects through [`project_person_member`](#project_person_member), so the same human is not re-created on each project. PII is redacted in place via `redacted_at_UTC`; the row stays so RACI assignments and audit history keep working. Redacting a central person affects every project it is on.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `scope_type` | ENUM('global','client','project') | since `0009`; default `project` |
| `client_id` | FK → client NULL | since `0009`; set only when `scope_type = 'client'` |
| `project_id` | FK → project NULL | set only when `scope_type = 'project'` (NOT NULL before `0009`) |
| `user_id` | FK → app_user NULL | since `0005`; links the contact to a platform user (set when the user is appointed integration manager). **Unique among active**: `(project_id, user_id_active)` for project people; one active global person per user (generated `global_user_active`, unique) |
| `full_name` | VARCHAR(255) | |
| `email`, `phone`, `channel`, `org`, `department` | various | optional. For a global person, `org` is the owning company while [`platform_setting`](#platform_setting)`.owner_company_name` is set |
| `notes` | TEXT | area of knowledge or ownership |
| `redacted_at_UTC` | DATETIME(6) | PII marker |

The check constraint ties the ids to the scope: `project` needs `project_id` only, `client` needs `client_id` only, `global` needs neither.

[↑ Back to TOC](#table-of-contents)

### `project_person_member`

Since `0009`. A central (client or global) person added to a project. Only a global person, or a client person of the project's own client, can be added. This is separate from [`project_member`](#project_member), which is about user access, not contacts.

```mermaid
erDiagram
  client |o--o{ person : "client scope"
  project |o--o{ person : "own (project scope)"
  project ||--o{ project_person_member : "adds central"
  person ||--o{ project_person_member : "member of"
```

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | the `membershipId` in the API |
| `project_id` | FK → project | |
| `person_id` | FK → person | a `client` or `global` person |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | DATETIME(6) | archiving removes the person from the project |
| `person_active` | generated | `person_id` while active, NULL once archived |

**Unique among active**: `(project_id, person_active)`, so a person is on a project once.

The people of a project are its own project people plus the central people with an active membership. The link tables (`project_person`, `raci_assignment`, `system_person`, `connection_person`) are unchanged and keep their own `project_id`: the API accepts a `person_id` there only when it is one of the project's people (else 422, also for an archived person or membership). Archiving a membership leaves existing links in place as history.

[↑ Back to TOC](#table-of-contents)

### `project_person`

A person's role on the project ("what does this person do on the project"; RACI is "who answers for this work item"). A person can hold several roles, one row each, with optional `notes`.

`role` is a code from the project's **People roles** list, checked by the API (not by a foreign key):

- the built-in defaults (`PROJECT_PERSON_ROLE` in `src/shared/enums.ts`), always present;
- the active `person_role_option` rows of the project's client;
- the active `person_role_option` rows of the project itself.

A `POST` or `PATCH` with a role that is not in the list returns 422 `unknown_person_role`. Rows whose role was later archived, or legacy free-text values from before `0008`, stay valid and still display.

| Built-in code | Label |
|---|---|
| `sponsor` | Sponsor |
| `delivery_manager` | Delivery manager |
| `project_manager` | Project manager |
| `business_analyst` | Business analyst |
| `solution_architect` | Solution architect |
| `lead_engineer` | Lead engineer |
| `integration_developer` | Integration developer |
| `system_sme` | System SME |
| `firewall_engineer` | Firewall engineer |
| `security_approver` | Security approver |
| `tester` | Tester |
| `product_owner` | Product owner |

**Unique among active**: `(project_id, person_id, role_active)`.

[↑ Back to TOC](#table-of-contents)

### `person_role_option`

Since `0008`. Extra **People roles** that a client or a project adds on top of the built-ins. Options are add-only: a client or project can add and archive its own options, but cannot hide a built-in or an option it inherits. Archiving an option removes it from the picker; existing `project_person` rows that use it stay and still show.

```mermaid
erDiagram
  client ||--o{ person_role_option : "client options"
  project ||--o{ person_role_option : "project options"
  project ||--o{ project_person : has
  person ||--o{ project_person : holds
```

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `scope_type` | ENUM('client','project') | |
| `client_id` | FK → client NULL | set when `scope_type = 'client'` |
| `project_id` | FK → project NULL | set when `scope_type = 'project'` |
| `code` | VARCHAR(64) | snake_case, `^[a-z][a-z0-9_]{0,63}$`; immutable once created |
| `label` | VARCHAR(128) | shown in the UI |
| `sort_order` | INT | order in the picker |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | DATETIME(6) | |
| `scope_ref` | generated | the `client_id` or `project_id` that matches `scope_type` |
| `code_active` | generated | `code` while active, NULL once archived |

A check constraint requires exactly the id column that matches `scope_type` to be set. **Unique among active**: `(scope_type, scope_ref, code_active)`, so a code appears once per client or project. The API also rejects a project option whose code is already inherited (a built-in or an active client option) with 422 `role_code_inherited`.

The effective list for a project (`GET /projects/:projectId/person-role-options/effective`) is built-ins first, then client options, then project options, each tagged with its `source`.

[↑ Back to TOC](#table-of-contents)

### `raci_assignment`

The RACI matrix. The database enforces **at most one Accountable per work item**:

```sql
is_accountable_active TINYINT GENERATED ALWAYS AS
  (CASE WHEN role='A' AND archived_at_UTC IS NULL THEN 1 ELSE NULL END) STORED,
UNIQUE KEY uk_raci_accountable_one (work_item_type, work_item_id, is_accountable_active)
```

A second active `A` row raises a duplicate-key error, which `withAudit.ts` turns into a 409. A second generated column, `role_person_active = CONCAT(role,'|',person_id)`, allows each person each role only once per work item.

| Column | Type | Notes |
|---|---|---|
| `work_item_type` | VARCHAR(64) | `project`, `system`, `connection`, `flow`, `mapping`, `requirement`, … |
| `work_item_id` | BIGINT UNSIGNED | id in the matching table (not a foreign key) |
| `role` | ENUM('R','A','C','I') | |
| `person_id` | FK → person | an own project person or a central person with an active membership on the project |
| `notes` | TEXT | |

Index `idx_raci_work_item (work_item_type, work_item_id)`.

[↑ Back to TOC](#table-of-contents)

## Systems and endpoints

[↑ Back to TOC](#table-of-contents)

### `system`

A participating application or service. The DDL quotes the name (`` `system` ``) because `SYSTEM` is a reserved word in MariaDB.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `SYS-A` … `SYS-Z`, `SYS-AA`, … |
| `name` | VARCHAR(255) | |
| `role` | ENUM('source','target','both') | |
| `vendor`, `product`, `version` | VARCHAR | |
| `hosting` | ENUM('saas','on_prem','private_cloud','hybrid') | |
| `auth_method` | ENUM('api_key','oauth2','basic','mtls','saml','token','none') | |
| `base_url`, `api_doc_url` | VARCHAR(512) | `base_url` is the default for every environment |
| `hostname` | VARCHAR(255) NULL | added in `0007`; the system's RFC 1123 hostname, for example `crm.acme.internal` (no scheme, port or path). Documentation only: the engine calls `base_url` |
| `ip_address` | VARCHAR(45) NULL | added in `0007`; IPv4 or IPv6 address. 45 characters fits the longest IPv6 text form |
| `rate_limit_notes` | TEXT | |
| `sandbox_available` | BOOLEAN | |
| `sor_for` | TEXT | free-text list of entities |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

[↑ Back to TOC](#table-of-contents)

### `system_person`

Per-system responsibilities: business owner, technical SME, API contact, vendor support, security contact, data steward.

**Unique among active**: `(system_id, person_id, responsibility_active)`.

[↑ Back to TOC](#table-of-contents)

### `endpoint`

One operation on one system.

| Column | Type | Notes |
|---|---|---|
| `system_id`, `project_id` | FK | |
| `local_seq` | INT UNSIGNED | 1, 2, 3, … per system |
| `system_stable_id` | VARCHAR(32) | copied from the system for the dotted ID |
| `stable_id_dotted` | VARCHAR(48) GENERATED | `CONCAT(system_stable_id, '.E', local_seq)` |
| `name` | VARCHAR(255) | |
| `purpose` | TEXT | |
| `mechanism` | ENUM | `rest`, `soap`, `graphql`, `webhook`, `file_sftp`, `message_queue`, `db` |
| `operation` | VARCHAR(32) | `GET`/`POST`/`PUT`/`DELETE`/`SUBSCRIBE`/`PUBLISH`/`QUERY` |
| `path_or_resource` | VARCHAR(512) | |
| `auth_method_override` | VARCHAR(64) | replaces the system's `auth_method` when set |
| `pagination_model` | ENUM | `none`/`offset`/`cursor`/`token`/`link_header` |
| `delta_supported` | BOOLEAN | |
| `delta_field` | VARCHAR(128) | for example `updated_at` |
| `idempotency_key_jsonpath` | VARCHAR(512) | webhook endpoints: where the record id is, for example `$.id` |
| `version_jsonpath` | VARCHAR(255) | added in `0004`; webhook endpoints: where the record version is, for example `$.updatedAt`. A changed version is loaded again |
| `webhook_secret_env_var` | VARCHAR(128) | added in `0002`; the **name** of the env var (`IMP_SYS_*` or `IMP_WEBHOOK_*`) holding the HMAC secret, never the secret |

**Unique among active**: `(system_id, local_seq_active)`. Index on `stable_id_dotted`.

[↑ Back to TOC](#table-of-contents)

### `endpoint_env_overlay`

Per-environment `base_url`. **Unique among active**: `(endpoint_id, env_active)`.

[↑ Back to TOC](#table-of-contents)

## Network: connections, connectivity, path intermediaries

[↑ Back to TOC](#table-of-contents)

### `connection`

The network path between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `CONN-NN` |
| `name` | VARCHAR(255) | |
| `source_endpoint_id`, `dest_endpoint_id` | FK → endpoint | |
| `source_host`, `dest_host` | VARCHAR(255) NULL | RFC 1123 hostname, checked by the API |
| `source_ip`, `dest_ip` | VARCHAR(45) NULL | added in `0007`; IPv4 or IPv6, checked by the API. The UI prefills empty host and IP fields from the chosen endpoint's system (`system.hostname` / `ip_address`); the value is stored on the connection, with no fallback to the system at read time |
| `source_cidr`, `dest_cidr` | VARCHAR(64) NULL | |
| `ports` | VARCHAR(255) | comma-separated: `"443"` or `"443,8443"` |
| `protocol` | ENUM | `tcp`/`udp`/`http`/`https`/`grpc`/`amqp`/`sftp`/`custom` |
| `direction` | ENUM('outbound','inbound') | |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

[↑ Back to TOC](#table-of-contents)

### `connection_env_overlay`

Per-environment `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr` and `ports` (`source_ip` / `dest_ip` added in `0007`). Preflight applies it before listing the connection: an overlay value wins over the connection's own value. **Unique among active**: `(connection_id, env_active)`.

[↑ Back to TOC](#table-of-contents)

### `connection_person`

People responsible for the connection, with `responsibility` (source_sme, dest_sme, firewall_engineer, security_approver, cert_owner, proxy_owner, vpn_owner, dns_owner, oncall) and `side` (source, destination, network, both).

**Unique among active**: `(connection_id, person_id, responsibility_active, side)`.

[↑ Back to TOC](#table-of-contents)

### `connectivity`

Recorded network facts per endpoint and environment: FQDN, resolved IPs, ports, TLS details, egress source IP. Documentation only; the engine does not read it.

[↑ Back to TOC](#table-of-contents)

### `path_intermediary` and `path_intermediary_target`

Network components between source and destination. `path_intermediary` rows belong to a project (component, role, host); `component` is one of `egress_proxy`, `api_gateway`, `load_balancer`, `vpn`, `ingress`, `nat`, `bastion`, `mesh`.

`path_intermediary_target` links one to a `connection`, `endpoint` or `flow` (`target_type`, `target_id`). **Unique**: `(path_intermediary_id, target_type, target_id)`. Preflight lists the intermediaries linked to each connection.

[↑ Back to TOC](#table-of-contents)

## Credentials

[↑ Back to TOC](#table-of-contents)

### `credential_location`

Where a secret lives, never its value.

| Column | Type | Notes |
|---|---|---|
| `connection_id` | FK → connection NULL | bind to a connection, … |
| `endpoint_id` | FK → endpoint NULL | … an endpoint, or both |
| `secret_type` | VARCHAR(64) | `api_key`, `oauth2_client`, `basic`, `mtls_cert`, `mtls_key`, `shared_secret`, … |
| `store_location` | VARCHAR(255) NOT NULL | for example `env:IMP_SYS_A_API_KEY` or `vault:/imp/sys-a/key` |
| `env_var_name` | VARCHAR(255) | the env var the engine reads; must match `^IMP_SYS_[A-Z0-9_]+$` (the API rejects other names with 422) |
| `rotation_cadence` | VARCHAR(128) | for example "90 days" |
| `expires_at_UTC` | DATETIME(6) | |

When a run needs a credential, the most specific row wins: connection **and** endpoint, then endpoint only, then connection only (see [`engine.md`](./engine.md#credential-resolution)).

[↑ Back to TOC](#table-of-contents)

### `credential_location_env_overlay`

Per-environment `store_location` and `env_var_name`, for example DEV reads `IMP_SYS_A_API_KEY_DEV` and PROD reads `IMP_SYS_A_API_KEY_PROD`.

[↑ Back to TOC](#table-of-contents)

## Mappings and field rules

[↑ Back to TOC](#table-of-contents)

### `data_mapping`

How one entity moves between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `MAP-NN` |
| `entity` | VARCHAR(128) | `Customer`, `Order`, … |
| `source_endpoint_id`, `target_endpoint_id` | FK → endpoint | |
| `direction` | ENUM('one_way','two_way') | |
| `unique_key_strategy` | ENUM | `source_field`, `target_field`, `xref_table`, `composite` |
| `source_unique_field`, `target_unique_field` | VARCHAR(255) | `source_field` strategy requires `source_unique_field` (readiness error) |
| `unmapped_field_policy` | ENUM('ignore','store','error') | |
| `enum_lookups_json` | JSON | `{ "status": { "A": "active", "I": "inactive" } }` |

**Unique among active**: `(project_id, stable_id_active)`.

[↑ Back to TOC](#table-of-contents)

### `field_rule`

One transformation step. See [`engine.md`](./engine.md#the-transform-dsl) for the operators.

| Column | Type | Notes |
|---|---|---|
| `mapping_id` | FK | |
| `ordinal` | INT UNSIGNED | execution order |
| `source_field`, `target_field` | VARCHAR(255) | `*` as source means the whole record |
| `source_type`, `target_type` | VARCHAR(64) | `target_type` is the default type for `coerce` |
| `transform` | VARCHAR(64) | `copy`/`trim`/`upper`/`lower`/`constant`/`concat`/`coerce`/`enum_lookup`/`json_path` |
| `transform_args` | JSON | shape depends on the operator |
| `required` | BOOLEAN | an empty result is an error |
| `default_if_empty` | TEXT | used when the source value is null or empty |

[↑ Back to TOC](#table-of-contents)

## System of record

[↑ Back to TOC](#table-of-contents)

### `system_of_record`

The canonical system for an entity, one active row per `(project, entity)`. Every entity used by a mapping needs one (readiness error).

| Column | Type | Notes |
|---|---|---|
| `entity` | VARCHAR(128) | `Customer`, `Order`, … |
| `system_id` | FK → system | the system of record |
| `conflict_policy` | ENUM | `source_wins`/`target_wins`/`last_write_wins`/`field_merge`/`manual_queue` |

**Unique among active**: `(project_id, entity_active)`.

[↑ Back to TOC](#table-of-contents)

## Flows and their links

[↑ Back to TOC](#table-of-contents)

### `flow`

One integration pipeline.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `FLOW-NN` |
| `name` | VARCHAR(255) | |
| `endpoint_a_id` | FK → endpoint NULL | side A of `direction` (same project) |
| `endpoint_b_id` | FK → endpoint NULL | side B of `direction` (same project; ≠ `endpoint_a_id`) |
| `direction` | ENUM('a_to_b','b_to_a','bidirectional') | between endpoint A and endpoint B |
| `trigger_type` | ENUM('schedule','webhook','poll','on_demand') | |
| `trigger_cron` | VARCHAR(64) | for `schedule`/`poll`: `@minutely`, `@hourly`, `@daily` or `*/N * * * *` (other expressions never fire) |
| `trigger_endpoint_id` | FK → endpoint NULL | required for `webhook` |
| `operation_types` | SET('create','read','update','delete','upsert') | default `'upsert'` |
| `delete_propagation` | ENUM('none','soft','hard') | |
| `expected_volume` | INT | |
| `ordering_notes` | TEXT | |
| `end_to_end_path_json` | JSON | stored ordered path |
| `verified_working_at_UTC`, `verified_working_by` | DATETIME / FK | manual sign-off |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

[↑ Back to TOC](#table-of-contents)

### `flow_connection`

Links a flow to its connections, with `ordinal`. **Unique among active**: `(flow_id, connection_active)`.

[↑ Back to TOC](#table-of-contents)

### `flow_mapping`

Links a flow to its mappings, with `ordinal`. The engine runs mappings in `ordinal` order. **Unique among active**: `(flow_id, mapping_active)`.

[↑ Back to TOC](#table-of-contents)

### `flow_dependency`

`flow_id` depends on `depends_on_flow_id`. Documentation only: the engine does not wait for dependencies, and the `dependency` trigger source is unused. **Unique among active**: `(flow_id, depends_on_active)`.

[↑ Back to TOC](#table-of-contents)

## Firewall rules

[↑ Back to TOC](#table-of-contents)

### `firewall_rule`

A tracked ACL entry. IMP does not change firewalls; it records request, approval and verification.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `FW-NN` |
| `source_host`, `source_cidr`, `dest_host`, `dest_cidr`, `ports` | various | |
| `protocol` | ENUM('tcp','udp','any') | |
| `device` | VARCHAR(255) | which firewall |
| `change_ref` | VARCHAR(255) | ticket reference |
| `status` | ENUM('requested','open','verified') | preflight warns on anything but `verified` |

**Unique among active**: `(project_id, stable_id_active)`.

[↑ Back to TOC](#table-of-contents)

### `firewall_rule_connection`, `firewall_rule_flow`

Many-to-many link tables: a rule applies to connections and, optionally, directly to flows. **Unique among active**: `(firewall_rule_id, conn_active)` and `(firewall_rule_id, flow_active)`.

[↑ Back to TOC](#table-of-contents)

### `firewall_rule_env_overlay`

Per-environment `status`, `change_ref` and `notes`: a rule can be `requested` in DEV and `verified` in PROD.

[↑ Back to TOC](#table-of-contents)

## Requirements, rules, error policy

[↑ Back to TOC](#table-of-contents)

### `functional_req`, `non_functional_req`, `business_rule`

Scoping records, with stable IDs `FR-NN`, `NFR-NN` and `BR-NN`:

- `functional_req`: `statement`, `priority` (MoSCoW), `acceptance`, `notes`.
- `non_functional_req`: `category`, `target` (free text such as "Latency < 5s"), `notes`.
- `business_rule`: `rule`, `applies_to` (entity name), `conflict_policy`, `notes`.

[↑ Back to TOC](#table-of-contents)

### `error_handling_policy`

One active row per project (`active_flag` generated column plus UNIQUE). It documents the intended policy; the engine does not read it (its retry settings come from `IMP_WORKER_*` variables, see [`engine.md`](./engine.md#retries-and-backoff)).

| Column | Default | Notes |
|---|---|---|
| `retry_max` | 5 | |
| `retry_backoff` | `exponential` | also `fixed`, `linear` |
| `retry_base_ms` | 1000 | |
| `partial_failure` | `continue` | also `halt`, `rollback` |
| `dead_letter_enabled` | TRUE | |
| `alert_threshold` | 1 | |
| `notification_target` | NULL | |

[↑ Back to TOC](#table-of-contents)

### `open_question`, `assumption`, `risk`, `glossary_term`

Documentation tables for scoping. `glossary_term` is unique among active rows on `term_active`.

[↑ Back to TOC](#table-of-contents)

## Runtime tables (the engine's working set)

These tables are written by the engine, not edited through CONFIG screens. See [`engine.md`](./engine.md) for how they are used.

[↑ Back to TOC](#table-of-contents)

### `job_queue`

The work queue. See [`engine.md`](./engine.md#the-job-queue).

| Column | Type | Notes |
|---|---|---|
| `project_id`, `flow_id`, `environment_id` | FK | |
| `status` | ENUM('ready','running','done','failed','cancelled') | `cancelled` is never set today |
| `trigger_source` | ENUM('schedule','webhook','manual','reprocess','dependency') | `dependency` is unused |
| `payload_json` | JSON | webhook body, or the stored record for a reprocess |
| `not_before_UTC` | DATETIME(6) | earliest claim time; retry backoff moves it forward |
| `picked_up_at_UTC`, `finished_at_UTC` | DATETIME(6) | |
| `heartbeat_at_UTC` | DATETIME(6) | `0003`; lease heartbeat while running |
| `worker_id` | VARCHAR(64) | owner: `<hostname>#<pid>`, or `inline…` for inline runs |
| `attempt` | INT UNSIGNED | default 0, +1 on every worker claim |
| `schedule_slot` | VARCHAR(64) | `0003`; `<flowId>:<envId>:<yyyyMMddHHmm>` for scheduler jobs, UNIQUE |
| `dead_letter_id` | FK → dead_letter NULL | `0003`; set on reprocess jobs |
| `last_error` | TEXT | latest failure summary |

Indexes: `idx_job_queue_ready (status, not_before_UTC)` for claims, `idx_job_queue_flow (flow_id, created_at_UTC)`, `idx_job_queue_lease_e3 (status, picked_up_at_UTC)` for the reaper, `idx_job_queue_flow_status_e3 (flow_id, environment_id, status)` for scheduler dedupe, `idx_job_queue_dead_letter_e3`, and UNIQUE `uk_job_queue_schedule_slot`.

[↑ Back to TOC](#table-of-contents)

### `flow_run`

One row per execution of a job.

| Column | Type | Notes |
|---|---|---|
| `job_id` | FK → job_queue | a retried job has several runs |
| `status` | ENUM('running','succeeded','partial','failed','cancelled') | `cancelled` is never set today |
| `records_total`, `records_succeeded`, `records_failed`, `records_skipped` | INT UNSIGNED | |
| `started_at_UTC`, `finished_at_UTC` | DATETIME(6) | |
| `error_summary` | TEXT | |

Index `idx_flow_run_flow (flow_id, started_at_UTC)`.

[↑ Back to TOC](#table-of-contents)

### `flow_run_step`

One row per step of a run: 1 `preflight`, 2 `validate-config`, then one `extract-transform-load:<mapping stable_id>` per mapping, and last `reconcile` (see [`engine.md`](./engine.md#run-steps)). `step_name` is free text, so new steps need no schema change. Index `idx_flow_run_step_run (flow_run_id, ordinal)`.

[↑ Back to TOC](#table-of-contents)

### `record_sync_log`

One row per record a run handled. UNIQUE on `idempotency_key` across the whole table.

| Column | Type | Notes |
|---|---|---|
| `idempotency_key` | VARCHAR(80) | `v2:` + sha256 hex (67 characters); see [`engine.md`](./engine.md#idempotency). Was CHAR(64) before `0003` |
| `status` | ENUM('succeeded','failed','skipped','pending') | `pending` (added in `0003`) while a run holds the claim |
| `flow_run_id`, `flow_id`, `project_id` | FK | |
| `source_system_id`, `target_system_id` | FK → system | foreign keys since `0002` |
| `source_pk` | VARCHAR(255) | source primary key |
| `remote_id` | VARCHAR(255) | returned by the target's `load` |
| `remote_version` | VARCHAR(128) | |
| `payload_json` | JSON | transformed payload, on success |
| `error` | TEXT | on failure |
| `recorded_at_UTC` | DATETIME(6) | |

Indexes: UNIQUE `uk_record_sync_log_idempotency`, `idx_record_sync_log_flow (flow_id, recorded_at_UTC)`, `idx_record_sync_log_run (flow_run_id, recorded_at_UTC, id)` and `idx_record_sync_log_run_e3`.

The UNIQUE key is what makes re-runs safe: the engine first inserts a `pending` row, and a duplicate-key error means the record was already loaded or is in flight (see [Record claim](./engine.md#record-claim)).

[↑ Back to TOC](#table-of-contents)

### `dead_letter`

Records that failed. A failed record has one active dead letter per flow; a repeat failure updates it.

| Column | Type | Notes |
|---|---|---|
| `idempotency_key` | VARCHAR(80) | same key as `record_sync_log` (CHAR(64) before `0003`) |
| `flow_run_id`, `flow_id`, `project_id` | FK | `flow_run_id` is the run that first failed |
| `environment_id`, `mapping_id` | FK NULL | `0003`; the reprocess runs only this mapping in this environment |
| `source_pk` | VARCHAR(255) | |
| `source_version` | VARCHAR(128) | `0003` |
| `payload_json` | JSON NOT NULL | the source record as extracted |
| `error` | TEXT NOT NULL | latest error |
| `retryable` | BOOLEAN | `true` for load failures; `false` for bad source items and transform errors |
| `attempt_count` | INT UNSIGNED | `0003`, default 1; +1 on each repeat failure |
| `last_flow_run_id` | FK → flow_run NULL | `0003`; latest run that failed this record |
| `reprocessed_run_id` | BIGINT UNSIGNED NULL | latest reprocess run |
| `updated_at_UTC` | DATETIME(6) NULL | `0003` |
| `archived_at_UTC` | DATETIME(6) | set when a reprocess succeeds |
| `key_active` | VARCHAR(80) GENERATED | `idempotency_key` while unarchived |

Indexes: UNIQUE `uk_dead_letter_active_e3 (flow_id, key_active)` for dedupe, `idx_dead_letter_flow (flow_id, created_at_UTC)`, `idx_dead_letter_idempotency`, `idx_dead_letter_project`, `idx_dead_letter_last_run_e3`. Migration `0003` archived older duplicates before adding the UNIQUE.

[↑ Back to TOC](#table-of-contents)

### `reconciliation_report`

The post-run consistency check, one row per run (UNIQUE `uk_reconciliation_run_e3 (flow_run_id)`, added in `0003` after deleting older duplicates).

| Column | Notes |
|---|---|
| `flow_run_id`, `flow_id`, `project_id` | FK |
| `source_count`, `target_count`, `drift_count` | INT |
| `source_checksum` | CHAR(64), sha256 over this run's sorted source PKs |
| `target_checksum` | CHAR(64), always `NULL` today (the target is not re-read) |
| `detail_json` | JSON with counts and dead-letter totals; free-form for richer reconcilers |

Indexes `idx_reconciliation_flow (flow_id, created_at_UTC)` and `idx_reconciliation_project`.

[↑ Back to TOC](#table-of-contents)

### `preflight_report`

A stored preflight result, written only by `POST /flows/:id/preflight` (runs do not store one). `status` is `ok`, `warning` or `failed`; `detail_json` (NOT NULL) holds the per-mapping endpoint checks, hosts, ports, firewall rules, path intermediaries, credential presence and RACI. Index `idx_preflight_flow (flow_id, created_at_UTC)`.

[↑ Back to TOC](#table-of-contents)

## Audit and outbox

[↑ Back to TOC](#table-of-contents)

### `audit_entry`

Every mutation writes one row in the same transaction as the change, via `src/repo/withAudit.ts`.

| Column | Notes |
|---|---|
| `actor_user_id` | NULL when the actor is a system label |
| `actor_label` | VARCHAR(255) NOT NULL (VARCHAR(128) before `0002`): the user's email, `system:worker`, `system:webhook`, … |
| `project_id` | `0002`; the project the change belongs to (backfilled), used for the per-project audit view. NULL for edits in the client and global people directories; adding, removing and promoting people on a project are audited on that project |
| `entity_type`, `entity_id` | what changed |
| `action` | `create`/`update`/`archive`/`restore`/`redact`/`run`/`reprocess`/`login`/`logout`/`password_reset` (since `0005`; snapshots of `app_user` never include `password_hash`)/`lock`/`unlock` (since `0006`; project lock and unlock) |
| `before_json`, `after_json` | row state before and after |
| `request_id` | UUID that ties the audit rows of one API request together |
| `occurred_at_UTC` | DATETIME(6) |

Indexes: `idx_audit_entity (entity_type, entity_id, occurred_at_UTC)`, `idx_audit_actor (actor_user_id, occurred_at_UTC)`, `idx_audit_project (project_id, occurred_at_UTC, id)`.

[↑ Back to TOC](#table-of-contents)

### `outbox_event`

Events written in the same transaction as the change and published later by the worker's [outbox loop](./engine.md#outbox-loop).

| Column | Notes |
|---|---|
| `topic` | `flow.finished`, `flow.failed`, `job.reaped` |
| `payload_json` | JSON NOT NULL |
| `claim_token`, `claimed_at_UTC` | `0003`; set by the worker that claims the row (a claim expires after 60 s) |
| `published_at_UTC` | NULL until published |

Indexes `idx_outbox_pending (published_at_UTC, created_at_UTC)` and `idx_outbox_claim_e3`.

[↑ Back to TOC](#table-of-contents)

## Quick-reference: which tables have what

| Pattern | Tables |
|---|---|
| Archive-only (`archived_at_UTC`) | every table except `app_session`, `id_sequence`, `job_queue`, `flow_run`, `flow_run_step`, `record_sync_log`, `reconciliation_report`, `preflight_report`, `audit_entry`, `outbox_event` (`dead_letter` has it; archiving marks it handled) |
| Stable ID (`stable_id_active`) | `project`, `system`, `connection`, `data_mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| Env overlay | `endpoint_env_overlay`, `connection_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay` |
| PII redaction (`redacted_at_UTC`) | `app_user`, `person` |
| Generated `*_active` for uniqueness | every table that needs uniqueness among active rows |
| One per project | `error_handling_policy` (`active_flag`) |
| One per (project, user) | `project_member` (`user_active`) |
| One code per client or project | `person_role_option` (`scope_type`, `scope_ref`, `code_active`) |
| One global person per user | `person` (`global_user_active`) |
| One membership per (project, person) | `project_person_member` (`person_active`) |
| One per (project, entity) | `system_of_record` (`entity_active`) |
| One Accountable per work item | `raci_assignment` (`is_accountable_active`) |
| Idempotency | `record_sync_log.idempotency_key` (globally unique); `dead_letter (flow_id, key_active)` |
| One per run | `reconciliation_report.flow_run_id` |
| Scheduler dedupe | `job_queue.schedule_slot` |

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)**, Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International. Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
