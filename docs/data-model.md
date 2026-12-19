# Data Model

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The schema is defined only by the SQL migrations in `src/db/migrations/`. This document walks through it: what each table is for, its key columns and constraints, and the patterns used everywhere (archive-only lifecycle, partial unique indexes, environment overlays, stable IDs). IMP is a design and documentation platform, so every table holds design data, access data or the audit log; there are no runtime tables. The one exception is the optional execution adapter's cache of runs observed in n8n ([`execution_observation`](#execution_observation)): IMP still runs nothing. The app talks to PostgreSQL 18 with plain SQL through Bun's built-in SQL client (`src/db/client.ts`); there is no ORM layer and no TypeScript copy of the schema.

## Table of Contents

- [Schema source and migrations](#schema-source-and-migrations)
- [Overview diagram](#overview-diagram)
- [Patterns used throughout](#patterns-used-throughout)
  - [Column types](#column-types)
  - [Archive-only lifecycle](#archive-only-lifecycle)
  - [Uniqueness among active rows (partial unique indexes)](#uniqueness-among-active-rows-partial-unique-indexes)
  - [Environment overlays](#environment-overlays)
  - [Stable IDs](#stable-ids)
  - [UTC time convention](#utc-time-convention)
- [Identity and access](#identity-and-access)
  - [`app_user`](#app_user)
  - [`user_channel`](#user_channel)
  - [`app_session`](#app_session)
  - [`login_attempt`](#login_attempt)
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
  - [`project_user_role`](#project_user_role)
  - [`project_role_option`](#project_role_option)
  - [`raci_assignment`](#raci_assignment)
- [Systems and endpoints](#systems-and-endpoints)
  - [`system`](#system)
  - [`system_user_link`](#system_user_link)
  - [`endpoint`](#endpoint)
  - [`endpoint_env_overlay`](#endpoint_env_overlay)
- [Network: connections, connectivity, path intermediaries](#network-connections-connectivity-path-intermediaries)
  - [`connection`](#connection)
  - [`connection_env_overlay`](#connection_env_overlay)
  - [`connection_user_link`](#connection_user_link)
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
- [Execution adapter (optional)](#execution-adapter-optional)
  - [`execution_target`](#execution_target)
  - [`flow_implementation`](#flow_implementation)
  - [`execution_observation`](#execution_observation)
- [Git target (optional)](#git-target-optional)
  - [`git_target`](#git_target)
  - [`design_release`](#design_release)
  - [`design_release_file`](#design_release_file)
- [Drift check (optional)](#drift-check-optional)
  - [`flow_drift`](#flow_drift)
  - [`api_token`](#api_token)
- [Generate and deploy (optional)](#generate-and-deploy-optional)
  - [`workflow_generation`](#workflow_generation)
  - [`workflow_deployment`](#workflow_deployment)
- [Audit](#audit)
  - [`audit_entry`](#audit_entry)
- [Quick-reference: which tables have what](#quick-reference-which-tables-have-what)
- [License](#license)

## Schema source and migrations

The schema starts from a **single baseline migration**, `0001_initial.sql`. It replaces the earlier MariaDB migration history (0001 to 0011) and holds the final design-data schema (47 tables) without any runtime tables. After `0006` there are 58 tables in all, plus `schema_migrations`, which the runner creates itself. It runs as one multi-statement query inside a transaction.

| File | Adds |
|---|---|
| `0001_initial.sql` | the baseline design, access and audit schema |
| `0002_execution_adapter.sql` | the optional execution adapter (Phase 1, link and observe): `platform_setting.execution_adapter_enabled` and the tables `execution_target`, `flow_implementation` and `execution_observation`. The core design tables do not change shape |
| `0003_git_target.sql` | the optional Git target (Phase 2, version and snapshot): `platform_setting.git_target_enabled` and the tables `git_target`, `design_release` and `design_release_file`. The core design tables do not change shape |
| `0004_drift_check.sql` | the optional drift check (Phase 3): the tables `flow_drift` and `api_token`. No new setting; the core design tables do not change shape |
| `0005_generate_deploy.sql` | the optional generate and deploy (Phase 4): the tables `workflow_generation` and `workflow_deployment`, the columns `git_target.api_base_url` and `execution_target.deploy_env_code`, the token scope `deploy:write` and the drift source `deploy`. No new setting; the core design tables do not change shape |
| `0006_login_attempts.sql` | the table `login_attempt`, which backs the login rate limit (see [`login_attempt`](#login_attempt)) |
| `0007_schema_fixes.sql` | no new tables. `uk_pim_target` becomes a partial unique index over active rows (it was a plain constraint, so an archived link blocked re-linking); the missing foreign key `flow.verified_working_by` → `app_user` (`fk_flow_verified_working_by`, added `NOT VALID` and then validated) with its index; the indexes `idx_user_channel_user` and `idx_app_session_revoked` |
| `0008_raci_type_spelling.sql` | no new tables. RACI rows stored under the alias `work_item_type = 'mapping'` are renamed to `data_mapping`, so the unique keys cover both spellings; an active alias row that would clash with an active canonical row is archived first |
| `0009_flow_implementation_origin.sql` | `flow_implementation.linked_via` (`manual` or `deploy`, default `manual`): a link made by a deploy counts as IMP's own, so a deploy that failed or stopped after linking can be run again |

`scripts/migrate.ts` creates `schema_migrations` itself if it is missing (there is no `CREATE TABLE schema_migrations` in `0001`), applies the files in name order, runs each file in a transaction and records it by name together with the file's SHA-256 (`schema_migrations.checksum`). More about the runner:

- **One runner at a time.** The whole run holds a PostgreSQL advisory lock (`pg_advisory_lock`) on one connection. A second runner started at the same time waits, then finds everything applied.
- **Applied files never change.** If an applied file's checksum no longer matches, the run stops with exit code 1 before it applies anything. Rows recorded before the `checksum` column existed are filled in from the current file on the next run.
- **Missing files** (a name in `schema_migrations` without a file) are reported as a warning and do not stop the run.

It runs inside the `imp-dev` container:

```bash
./scripts/migrate.sh
```

To look at the live schema (the database runs in the `imp-postgres` container, reachable only inside the pod):

```bash
podman exec imp-postgres psql -U imp -d imp -c '\dt'
podman exec imp-postgres psql -U imp -d imp -c 'SELECT * FROM schema_migrations'
```

A schema change is always a new numbered migration file; applied migrations are never edited.

[↑ Back to TOC](#table-of-contents)

## Overview diagram

The main design relationships (overlays, people, firewall and documentation tables left out):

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
  firewall_rule ||--o{ firewall_rule_connection : covers
  connection ||--o{ firewall_rule_connection : "covered by"
  project ||--o{ system_of_record : has
  system ||--o{ system_of_record : "is SoR"
```

[↑ Back to TOC](#table-of-contents)

## Patterns used throughout

Read these once; every table below assumes them.

[↑ Back to TOC](#table-of-contents)

### Column types

| Concept | PostgreSQL type |
|---|---|
| Primary key | `integer GENERATED BY DEFAULT AS IDENTITY` |
| Foreign key | `integer` (`REFERENCES` the parent) |
| Short text | `varchar(n)` |
| Long text | `text` |
| Enumerations and sets | `text` with a `CHECK (col IN (...))`, no ENUM types. `flow.operation_types` is a comma-separated `text` with a `CHECK` on `string_to_array(...) <@ ARRAY[...]` |
| Flags | `boolean` |
| JSON | `jsonb` |
| Date and time | `timestamptz`, column name ending in `_UTC` |

In the table reference below, "ENUM(...)" means a `text` column with that CHECK. Integer columns count as `integer` even where the tables say "FK".

[↑ Back to TOC](#table-of-contents)

### Archive-only lifecycle

Almost every design table has:

```sql
created_at_UTC  timestamptz NOT NULL DEFAULT now(),
updated_at_UTC  timestamptz NOT NULL DEFAULT now(),
archived_at_UTC timestamptz NULL
```

`archived_at_UTC IS NULL` means the row is **active**. Archiving is `UPDATE … SET archived_at_UTC = now()`; restoring sets it back to `NULL`. `updated_at_UTC` is set by the app on each update. The API has no hard-delete path for design rows.

[↑ Back to TOC](#table-of-contents)

### Uniqueness among active rows (partial unique indexes)

A unique key applies to active rows only, with a **partial unique index**. Example from `project`:

```sql
CREATE UNIQUE INDEX uk_project_stable_id_active ON project (stable_id)
  WHERE archived_at_UTC IS NULL;
```

Archived rows fall out of the index, so a key can be used again once its row is archived: archive the project named `Billing` and you can create a new project named `Billing`. Stable IDs are the exception in practice: `id_sequence` never hands out a number twice, so the new project gets `PROJ-02`, not `PROJ-01` again. Case-insensitive keys index `lower(col)`: project name, client code and name, `app_user` email, environment code, system-of-record entity, glossary term, project role option code and user group name. There are no generated `*_active` columns.

A violation raises SQLSTATE `23505`, which `src/repo/withAudit.ts` turns into a 409 `uniqueness_violation`.

[↑ Back to TOC](#table-of-contents)

### Environment overlays

Fields that differ between DEV, TEST, STG and PROD live in companion `*_env_overlay` tables. The parent row holds the default; the overlay holds the per-environment override. Overlays are documentation: they describe how each environment differs, and they feed the completeness check and the design export.

| Parent | Overlay | What varies |
|---|---|---|
| `endpoint` | `endpoint_env_overlay` | `base_url` |
| `connection` | `connection_env_overlay` | `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr`, `ports` |
| `credential_location` | `credential_location_env_overlay` | `store_location`, `env_var_name` |
| `firewall_rule` | `firewall_rule_env_overlay` | `status`, `change_ref`, `notes` |

Each overlay has a partial unique index on `(parent_id, environment_id)`, so a parent has at most one active overlay per environment.

[↑ Back to TOC](#table-of-contents)

### Stable IDs

Human-friendly identifiers are issued by `src/repo/ids.ts` from `id_sequence`, inside the caller's transaction (`INSERT … ON CONFLICT DO NOTHING`, then `SELECT … FOR UPDATE`):

- A global counter at `(project_id=0, entity_type='project')` gives `PROJ-01`, `PROJ-02`, …
- Per-project counters give `SYS-A` … `SYS-Z`, `SYS-AA`, … (bijective base 26), and `CONN-NN`, `MAP-NN`, `FLOW-NN`, `FW-NN`, `FR-NN`, `NFR-NN`, `BR-NN`.
- Endpoints use a per-system `local_seq` (1, 2, 3, …) and a **stored generated column** `stable_id_dotted = system_stable_id || '.E' || local_seq::text`, for example `SYS-A.E1`. The system's stable ID is copied onto the endpoint row because a generated column cannot read another table.

[↑ Back to TOC](#table-of-contents)

### UTC time convention

Every date/time column ends in `_UTC`, is a `timestamptz` and holds UTC. The server runs with `-c timezone=UTC -c log_timezone=UTC`, and code writes times with `now()`.

PostgreSQL folds unquoted identifiers to lower case, so `created_at_UTC` is physically `created_at_utc`. `src/db/client.ts` renames result keys ending in `_utc` back to `_UTC`, so API responses and audit JSON keep the documented names. Write SQL with either spelling. See [`concepts.md`](./concepts.md#utc-time-convention).

[↑ Back to TOC](#table-of-contents)

## Identity and access

[↑ Back to TOC](#table-of-contents)

### `app_user`

The one table of humans: users who sign in and people who are only named on a project. They differ only in access (`role`, `login_enabled` and the `role_assignment` grants).

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `email` | varchar(255) NOT NULL | mandatory, unique among active |
| `display_name` | varchar(255) NOT NULL | |
| `password_hash` | varchar(255) NOT NULL | argon2id via `Bun.password` (`src/auth/passwords.ts`). Always set: an entered password (12 to 256 characters) or a generated random 50-character one |
| `role` | ENUM('admin','editor','viewer','none') | application (global) role, default `none`. `none` is shown as "Project access only": no application access, only client and project grants in `role_assignment` |
| `login_enabled` | boolean NOT NULL | default `false`. With it off the user cannot sign in (generic 401); turning it off revokes the user's sessions |
| `phone`, `org`, `department` | varchar | contact details. `org` defaults to [`platform_setting`](#platform_setting)`.owner_company_name` for new users |
| `notes` | text | area of knowledge or ownership |
| `must_change_password` | boolean | set for a generated or reset password. While set, the API answers 403 `password_change_required` except for `/auth/me`, `/auth/password` and `/auth/logout` |
| `password_changed_at_UTC` | timestamptz | last self-service change |
| `last_login_at_UTC` | timestamptz | set on login |
| `redacted_at_UTC` | timestamptz | PII redaction marker |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `lower(email)` (`uk_app_user_email_active`).

[↑ Back to TOC](#table-of-contents)

### `user_channel`

Contact channels of a user, several per user. `channel_type` comes from a fixed list (`CHANNEL_TYPE` in `src/shared/enums.ts`): `slack`, `teams`, `google_chat`, `mattermost`, `discord`, `whatsapp`, `signal`, `telegram`, `sms`, `other`. The list is the hook for future channel integrations.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `user_id` | FK → app_user | |
| `channel_type` | ENUM (see above) | |
| `handle` | varchar(255) | the address in that channel |
| `is_primary` | boolean | at most one primary per user |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `(user_id, channel_type, lower(handle))` (`uk_user_channel_active`), and one primary per user (`uk_user_channel_primary`). Index `idx_user_channel_user` on `user_id` (from `0007`).

[↑ Back to TOC](#table-of-contents)

### `app_session`

Server-side sessions. The cookie carries a random token; the table stores only **its SHA-256 hash** as `id`.

| Column | Type | Notes |
|---|---|---|
| `id` | char(64) PK | sha256 hex of the session token |
| `user_id` | integer FK → app_user | |
| `created_at_UTC` | timestamptz | |
| `expires_at_UTC` | timestamptz NOT NULL | 12 hours after login |
| `revoked_at_UTC` | timestamptz | set on logout |

Indexes `idx_app_session_user`, `idx_app_session_expires` and, from `0007`, the partial index `idx_app_session_revoked` on `revoked_at_UTC` (only revoked rows). This is the one table whose old rows the app deletes (hourly, in `src/auth/sessions.ts`).

[↑ Back to TOC](#table-of-contents)

### `login_attempt`

Added by `0006_login_attempts.sql`. One row per login attempt; the login route counts recent failures per email and per client IP to slow down password guessing. Like `app_session` it is operational data, not design data: it has no `archived_at_UTC`.

| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `email_norm` | text | the email as typed, normalised (trimmed, lower case) |
| `ip` | text | client address as seen by the API |
| `attempted_at_UTC` | timestamptz | |
| `succeeded` | boolean | |

See `src/db/migrations/0006_login_attempts.sql` for its indexes.

[↑ Back to TOC](#table-of-contents)

### `project_member`

A project's **People list**: the users named on the project. Every per-project link (project role, RACI, system or connection people) needs an active membership. Access is separate (see [`role_assignment`](#role_assignment)): a member may have no grant at all, and adding a member grants nothing. Adding a person on a project by an existing email reuses that user; a new person becomes a role-`none`, login-off user. Appointing an integration manager also adds the user here.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `project_id` | FK → project | |
| `user_id` | FK → app_user | |
| `created/updated/archived_at_UTC` | | standard; archiving removes the user from the People list and keeps the links made earlier |

**Unique among active**: `(project_id, user_id)`. Index `idx_project_member_user (user_id, archived_at_UTC)`.

[↑ Back to TOC](#table-of-contents)

### `client`

Groups projects ("Client / System" in the UI). A project with `client_id` NULL is "Unassigned". A client can only be archived when it has no active projects.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `code` | varchar(32) | short code, e.g. `ACME` |
| `name` | varchar(255) | |
| `description` | text | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `lower(code)` and `lower(name)`.

[↑ Back to TOC](#table-of-contents)

### `user_group`

A named set of users; a role granted to a group applies to each active member while the group is active.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `name` | varchar(255) | |
| `description` | text | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `lower(name)`.

[↑ Back to TOC](#table-of-contents)

### `user_group_member`

Membership of a user in a group.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `group_id` | FK → user_group | |
| `user_id` | FK → app_user | |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `(group_id, user_id)`.

[↑ Back to TOC](#table-of-contents)

### `platform_setting`

Platform-wide settings, exactly one row (`id = 1`, enforced by the check `chk_platform_setting_single`; seeded by the migration and recreated by `PATCH /settings` if missing).

| Column | Type | Notes |
|---|---|---|
| `id` | smallint PK | always `1` |
| `owner_company_name` | varchar(255) NULL | the company that owns the platform; while set, it is the default `app_user.org` offered for new users |
| `owner_company_code` | varchar(32) NULL | optional short code (letters, digits, `-`, `_`) |
| `execution_adapter_enabled` | boolean NOT NULL, default `false` | switches the optional [execution adapter](#execution-adapter-optional) on for the whole installation |
| `git_target_enabled` | boolean NOT NULL, default `false` | switches the optional [Git target](#git-target-optional) (design releases) on for the whole installation |
| `updated_by` | FK → app_user NULL | last admin to change it |
| `created_at_UTC`, `updated_at_UTC` | timestamptz | UTC |

[↑ Back to TOC](#table-of-contents)

### `role_assignment`

A role granted to a user or a group, at client or project scope.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `principal_type` | ENUM('user','group') | |
| `user_id` / `group_id` | FK → app_user / user_group | exactly one, matching `principal_type` |
| `scope_type` | ENUM('client','project') | |
| `client_id` / `project_id` | FK → client / project | exactly one, matching `scope_type` |
| `role` | ENUM('client_admin','integration_manager','editor','viewer') | `client_admin` only at client scope; `integration_manager` only at project scope and only for a user |
| `granted_by_user_id` | FK → app_user | NULL for the system actor |
| `created/updated/archived_at_UTC` | | standard |

The rules in the table are CHECK constraints (`chk_role_assignment_principal`, `_scope`, `_client_admin`, `_im`). Two partial unique indexes back the uniqueness:

- `uk_role_assignment_active` on `(principal_type, COALESCE(user_id, group_id), scope_type, COALESCE(client_id, project_id))`: one active grant per principal and scope.
- `uk_role_assignment_im_active` on `(project_id) WHERE role = 'integration_manager'`: at most one integration manager per project.

```mermaid
erDiagram
  client ||--o{ project : groups
  app_user ||--o{ user_group_member : in
  user_group ||--o{ user_group_member : has
  app_user ||--o{ role_assignment : "granted (user)"
  user_group ||--o{ role_assignment : "granted (group)"
  client ||--o{ role_assignment : "scope client"
  project ||--o{ role_assignment : "scope project"
  client {
    integer id PK
    varchar code
    varchar name
  }
  user_group {
    integer id PK
    varchar name
  }
  user_group_member {
    integer id PK
    integer group_id FK
    integer user_id FK
  }
  role_assignment {
    integer id PK
    text principal_type
    integer user_id FK
    integer group_id FK
    text scope_type
    integer client_id FK
    integer project_id FK
    text role
  }
```

[↑ Back to TOC](#table-of-contents)

### Effective roles

`src/repo/rbac.ts` holds the single definition. A grant applies to a user when it is active and names the user, or names an active group the user is an active member of. Grants at the scope of an archived client are ignored.

- **Project role** = the highest applying grant at project scope or at the project's client scope, ranked viewer < editor < integration_manager (`client_admin` counts as integration_manager). Platform admins and the system actor count as integration_manager everywhere.
- **Client role** = the highest applying client-scope grant.
- A project with no applying grant is invisible (404). Editors may change design data; managing members and grants needs integration_manager; appointing the integration manager needs a platform admin or client_admin.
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
| `project_id` | integer | 0 for global |
| `entity_type` | varchar(64) | `project`, `system`, `connection`, `mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| `next_value` | integer | bumped under `FOR UPDATE` |
| `updated_at_UTC` | timestamptz | |

[↑ Back to TOC](#table-of-contents)

## Project and environments

[↑ Back to TOC](#table-of-contents)

### `project`

The top-level scope. Owns systems, endpoints, mappings, flows, RACI and the rest.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `stable_id` | varchar(32) | `PROJ-NN` |
| `client_id` | FK → client NULL | NULL = unassigned |
| `name` | varchar(255) | |
| `status` | ENUM('draft','in_review','approved') | an `approved` project must have an Accountable person, and is locked for design edits |
| `lock_level` | ENUM('integration_manager','admin') NULL | the manual lock, NULL = no manual lock |
| `locked_UTC` | timestamptz NULL | when the manual lock was set |
| `locked_by_user_id` | FK → app_user NULL | who set it (NULL for a system actor) |
| `lock_reason` | varchar(500) NULL | optional free text |
| `problem_statement`, `desired_outcome`, `scope`, `out_of_scope` | text | scoping fields |
| standard timestamps | | |

**Unique among active**: `lower(name)` and `stable_id`.

**Check `chk_project_lock`**: either all four lock columns are NULL, or `lock_level` and `locked_UTC` are both set (`locked_by_user_id` and `lock_reason` may stay NULL).

**Lock state.** The API adds two computed fields to every project row:

- `lock_state`: `lock_level` when set, otherwise `'approved'` when `status = 'approved'`, otherwise NULL. A manual lock wins over the approved status. The approved lock has no column; it follows `status`.
- `locked_by_name`: `app_user.display_name` of `locked_by_user_id`.

While `lock_state` is not NULL, `assertProjectWritable` (`src/repo/scope.ts`) rejects design edits in the project with `409`. Role grants and other callers that pass `allowLocked` go through. Unlocking clears all four columns.

[↑ Back to TOC](#table-of-contents)

### `environment`

DEV, TEST, STG and PROD per project, created together with the project.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `project_id` | FK → project | |
| `code` | varchar(16) | `DEV` / `TEST` / `STG` / `PROD` |
| `name` | varchar(64) | display name |
| `ordinal` | integer | 1 to 4 |
| `notes` | text | |

**Unique among active**: `(project_id, lower(code))`.

[↑ Back to TOC](#table-of-contents)

## People and RACI

There is one table of humans, [`app_user`](#app_user), with its contact [`user_channel`](#user_channel) rows. A project's **People list** is [`project_member`](#project_member). The tables below link users to the project, its systems and connections, and its work items. Every link has a `user_id` and keeps its own `project_id` (system and connection links through their parent): the API accepts a `userId` only for a user on the project's People list (else 422, also for a removed member). Removing a member leaves existing links in place as history, but no new link can point at a former member.

```mermaid
erDiagram
  app_user ||--o{ user_channel : "has channels"
  app_user ||--o{ project_member : "on People list"
  project ||--o{ project_member : "People list"
  app_user ||--o{ project_user_role : holds
  project ||--o{ project_user_role : has
  project_role_option }o..o{ project_user_role : "role code"
  app_user ||--o{ system_user_link : "responsible for"
  system ||--o{ system_user_link : has
  app_user ||--o{ connection_user_link : "responsible for"
  connection ||--o{ connection_user_link : has
  app_user ||--o{ raci_assignment : "R / A / C / I"
  app_user ||--o{ role_assignment : "access grant"
  client |o--o{ role_assignment : "client scope"
  project |o--o{ role_assignment : "project scope"
  app_user {
    integer id PK
    varchar email
    varchar display_name
    text role "admin, editor, viewer, none"
    boolean login_enabled
  }
  user_channel {
    integer id PK
    integer user_id FK
    text channel_type
    varchar handle
    boolean is_primary
  }
  project_member {
    integer id PK
    integer project_id FK
    integer user_id FK
  }
  project_user_role {
    integer id PK
    integer project_id FK
    integer user_id FK
    varchar role
  }
  project_role_option {
    integer id PK
    text scope_type
    varchar code
  }
  system_user_link {
    integer id PK
    integer system_id FK
    integer user_id FK
    varchar responsibility
  }
  connection_user_link {
    integer id PK
    integer connection_id FK
    integer user_id FK
    varchar responsibility
  }
  raci_assignment {
    integer id PK
    integer project_id FK
    integer user_id FK
    text role
  }
  role_assignment {
    integer id PK
    integer user_id FK
    text scope_type
    text role
  }
```

[↑ Back to TOC](#table-of-contents)

### `project_user_role`

A user's role on the project ("what does this person do on the project"; RACI is "who answers for this work item"). A user can hold several roles, one row each, with optional `notes`.

`role` is a code from the project's **People roles** list, checked by the API (not by a foreign key):

- the built-in defaults (`PROJECT_USER_ROLE` in `src/shared/enums.ts`), always present;
- the active `project_role_option` rows of the project's client;
- the active `project_role_option` rows of the project itself.

A `POST` or `PATCH` with a role that is not in the list returns 422 `unknown_project_role`. Rows whose role was later archived, or legacy free-text values from before the list existed, stay valid and still display.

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

**Unique among active**: `(project_id, user_id, role)`.

[↑ Back to TOC](#table-of-contents)

### `project_role_option`

Extra **People roles** that a client or a project adds on top of the built-ins. Options are add-only: a client or project can add and archive its own options, but cannot hide a built-in or an option it inherits. Archiving an option removes it from the picker; existing `project_user_role` rows that use it stay and still show.

```mermaid
erDiagram
  client ||--o{ project_role_option : "client options"
  project ||--o{ project_role_option : "project options"
  project ||--o{ project_user_role : has
  app_user ||--o{ project_user_role : holds
```

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `scope_type` | ENUM('client','project') | |
| `client_id` | FK → client NULL | set when `scope_type = 'client'` |
| `project_id` | FK → project NULL | set when `scope_type = 'project'` |
| `code` | varchar(64) | snake_case, `^[a-z][a-z0-9_]{0,63}$`; immutable once created |
| `label` | varchar(128) | shown in the UI |
| `sort_order` | integer | order in the picker |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | timestamptz | |

The check `chk_project_role_option_scope` requires exactly the id column that matches `scope_type` to be set. **Unique among active**: `(scope_type, COALESCE(client_id, project_id), lower(code))`, so a code appears once per client or project. The API also rejects a project option whose code is already inherited (a built-in or an active client option) with 422 `role_code_inherited`.

The effective list for a project (`GET /projects/:projectId/project-role-options/effective`) is built-ins first, then client options, then project options, each tagged with its `source`.

[↑ Back to TOC](#table-of-contents)

### `raci_assignment`

The RACI matrix. The database enforces **at most one Accountable per work item** with a partial unique index:

```sql
CREATE UNIQUE INDEX uk_raci_accountable_one
  ON raci_assignment (work_item_type, work_item_id)
  WHERE role = 'A' AND archived_at_UTC IS NULL;
```

A second active `A` row raises a unique violation, which `withAudit.ts` turns into a 409. A second partial unique index, `uk_raci_role_user_active` on `(work_item_type, work_item_id, role, user_id)`, allows each user each role only once per work item.

| Column | Type | Notes |
|---|---|---|
| `project_id` | FK → project | |
| `work_item_type` | varchar(64) | `project`, `system`, `connection`, `flow`, `mapping`, `open_question`, `assumption`, `risk`, … |
| `work_item_id` | integer | id in the matching table (not a foreign key) |
| `role` | ENUM('R','A','C','I') | |
| `user_id` | FK → app_user | a user on the project's People list |
| `notes` | text | |

Index `idx_raci_work_item (work_item_type, work_item_id)`.

[↑ Back to TOC](#table-of-contents)

## Systems and endpoints

[↑ Back to TOC](#table-of-contents)

### `system`

A participating application or service. The table is simply named `system`; `system` is not a reserved word that needs quoting in PostgreSQL, but tools that quote it as `"system"` work as well.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | varchar(32) | `SYS-A` … `SYS-Z`, `SYS-AA`, … |
| `name` | varchar(255) | |
| `role` | ENUM('source','target','both') | |
| `vendor`, `product`, `version` | varchar | |
| `hosting` | ENUM('saas','on_prem','private_cloud','hybrid') | |
| `auth_method` | ENUM('api_key','oauth2','basic','mtls','saml','token','none') | |
| `base_url`, `api_doc_url` | varchar(512) | `base_url` is the default for every environment |
| `hostname` | varchar(255) NULL | the system's RFC 1123 hostname, for example `crm.acme.internal` (no scheme, port or path). Documentation only |
| `ip_address` | varchar(45) NULL | IPv4 or IPv6 address. 45 characters fits the longest IPv6 text form |
| `rate_limit_notes` | text | |
| `sandbox_available` | boolean | |
| `sor_for` | text | legacy free-text list of entities |
| `notes` | text | |

**Unique among active**: `(project_id, stable_id)`.

[↑ Back to TOC](#table-of-contents)

### `system_user_link`

Per-system responsibilities of a user: `manager`, `sme` or `backup_sme` (`SYSTEM_USER_ROLE` in `src/shared/enums.ts`); a system can have any number of each.

**Unique among active**: `(system_id, user_id, responsibility)`.

[↑ Back to TOC](#table-of-contents)

### `endpoint`

One operation on one system.

| Column | Type | Notes |
|---|---|---|
| `system_id`, `project_id` | FK | |
| `local_seq` | integer | 1, 2, 3, … per system |
| `system_stable_id` | varchar(32) | copied from the system for the dotted ID |
| `stable_id_dotted` | varchar(48) GENERATED STORED | `system_stable_id \|\| '.E' \|\| local_seq::text` |
| `name` | varchar(255) | |
| `purpose` | text | |
| `mechanism` | ENUM | `rest`, `soap`, `graphql`, `webhook`, `file_sftp`, `message_queue`, `db` |
| `operation` | varchar(32) | `GET`/`POST`/`PUT`/`DELETE`/`SUBSCRIBE`/`PUBLISH`/`QUERY` |
| `path_or_resource` | varchar(512) | |
| `auth_method_override` | varchar(64) | replaces the system's `auth_method` when set |
| `pagination_model` | ENUM | `none`/`offset`/`cursor`/`token`/`link_header` |
| `delta_supported` | boolean | |
| `delta_field` | varchar(128) | for example `updated_at` |
| `idempotency_key_jsonpath` | varchar(512) | documentation, webhook endpoints: where the record id is in the payload, for example `$.id` |
| `version_jsonpath` | varchar(255) | documentation, webhook endpoints: where the record version is, for example `$.updatedAt` |
| `webhook_secret_env_var` | varchar(128) | documentation: the **name** of the env var holding the HMAC secret on the real receiver, never the secret. IMP does not read it |

**Unique among active**: `(system_id, local_seq)`. Indexes on `stable_id_dotted`, `system_id` and `project_id`.

[↑ Back to TOC](#table-of-contents)

### `endpoint_env_overlay`

Per-environment `base_url`. **Unique among active**: `(endpoint_id, environment_id)`.

[↑ Back to TOC](#table-of-contents)

## Network: connections, connectivity, path intermediaries

[↑ Back to TOC](#table-of-contents)

### `connection`

The network path between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | varchar(32) | `CONN-NN` |
| `name` | varchar(255) | |
| `source_endpoint_id`, `dest_endpoint_id` | FK → endpoint | |
| `source_host`, `dest_host` | varchar(255) NULL | RFC 1123 hostname, checked by the API |
| `source_ip`, `dest_ip` | varchar(45) NULL | IPv4 or IPv6, checked by the API. The UI prefills empty host and IP fields from the chosen endpoint's system (`system.hostname` / `ip_address`); the value is stored on the connection, with no fallback to the system at read time |
| `source_cidr`, `dest_cidr` | varchar(64) NULL | |
| `ports` | varchar(255) | comma-separated: `"443"` or `"443,8443"` |
| `protocol` | ENUM | `tcp`/`udp`/`http`/`https`/`grpc`/`amqp`/`sftp`/`custom` |
| `direction` | ENUM('outbound','inbound') | |
| `notes` | text | |

**Unique among active**: `(project_id, stable_id)`.

[↑ Back to TOC](#table-of-contents)

### `connection_env_overlay`

Per-environment `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr` and `ports`. An overlay value wins over the connection's own value for that environment. **Unique among active**: `(connection_id, environment_id)`.

[↑ Back to TOC](#table-of-contents)

### `connection_user_link`

Users responsible for the connection, with `responsibility` (source_sme, dest_sme, firewall_engineer, security_approver, cert_owner, proxy_owner, vpn_owner, dns_owner, oncall) and `side` (source, destination, network, both).

**Unique among active**: `(connection_id, user_id, responsibility, side)`.

[↑ Back to TOC](#table-of-contents)

### `connectivity`

Recorded network facts per endpoint and environment: FQDN, resolved IPs, ports, TLS details, egress source IP. Documentation only.

[↑ Back to TOC](#table-of-contents)

### `path_intermediary` and `path_intermediary_target`

Network components between source and destination. `path_intermediary` rows belong to a project (component, role, host); `component` is one of `egress_proxy`, `api_gateway`, `load_balancer`, `vpn`, `ingress`, `nat`, `bastion`, `mesh`.

`path_intermediary_target` links one to a `connection`, `endpoint` or `flow` (`target_type`, `target_id`). **Unique among active**: `(path_intermediary_id, target_type, target_id)` (`uk_pim_target`, a partial unique index since `0007`; before that it was a plain constraint that also counted archived links).

[↑ Back to TOC](#table-of-contents)

## Credentials

[↑ Back to TOC](#table-of-contents)

### `credential_location`

Where a secret lives, never its value. The row is documentation: IMP never reads the named variable.

| Column | Type | Notes |
|---|---|---|
| `project_id` | FK → project | |
| `connection_id` | FK → connection NULL | bind to a connection, … |
| `endpoint_id` | FK → endpoint NULL | … an endpoint, or both |
| `secret_type` | varchar(64) | `api_key`, `oauth2_client`, `basic`, `mtls_cert`, `mtls_key`, `shared_secret`, … |
| `store_location` | varchar(255) NOT NULL | for example `env:IMP_SYS_A_API_KEY` or `vault:/imp/sys-a/key` |
| `env_var_name` | varchar(255) | the env var name written down for the integration team; must match `^IMP_SYS_[A-Z0-9_]+$` (the API rejects other names with 422) |
| `rotation_cadence` | varchar(128) | for example "90 days" |
| `expires_at_UTC` | timestamptz | |

The completeness check picks the most specific row for an endpoint on a flow's connection: connection **and** endpoint, then endpoint only, then connection only (see [`concepts.md`](./concepts.md#flow-level-rules)).

[↑ Back to TOC](#table-of-contents)

### `credential_location_env_overlay`

Per-environment `store_location` and `env_var_name`, for example DEV documents `IMP_SYS_A_API_KEY_DEV` and PROD documents `IMP_SYS_A_API_KEY_PROD`. **Unique among active**: `(credential_location_id, environment_id)`.

[↑ Back to TOC](#table-of-contents)

## Mappings and field rules

[↑ Back to TOC](#table-of-contents)

### `data_mapping`

How one entity moves between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | varchar(32) | `MAP-NN` |
| `entity` | varchar(128) | `Customer`, `Order`, … |
| `source_endpoint_id`, `target_endpoint_id` | FK → endpoint | |
| `direction` | ENUM('one_way','two_way') | |
| `unique_key_strategy` | ENUM | `source_field`, `target_field`, `xref_table`, `composite` |
| `source_unique_field`, `target_unique_field` | varchar(255) | `source_field` strategy requires `source_unique_field` (completeness error) |
| `unmapped_field_policy` | ENUM('ignore','store','error') | |
| `enum_lookups_json` | jsonb | `{ "status": { "A": "active", "I": "inactive" } }` |
| `notes` | text | |

**Unique among active**: `(project_id, stable_id)`.

[↑ Back to TOC](#table-of-contents)

### `field_rule`

One transformation step. See [`concepts.md`](./concepts.md#the-transform-dsl) for the operators.

| Column | Type | Notes |
|---|---|---|
| `mapping_id` | FK | |
| `ordinal` | integer | order in which the rules run |
| `source_field`, `target_field` | varchar(255) | `*` as source means the whole record |
| `source_type`, `target_type` | varchar(64) | `target_type` is the default type for `coerce` |
| `transform` | varchar(64) | `copy`/`trim`/`upper`/`lower`/`constant`/`concat`/`coerce`/`enum_lookup`/`json_path` |
| `transform_args` | jsonb | shape depends on the operator |
| `required` | boolean | an empty result is an error |
| `default_if_empty` | text | used when the source value is null or empty |
| `notes` | text | |

[↑ Back to TOC](#table-of-contents)

## System of record

[↑ Back to TOC](#table-of-contents)

### `system_of_record`

The canonical system for an entity, one active row per `(project, entity)`. Every entity used by a mapping needs one (completeness error `sor.entity.required`).

| Column | Type | Notes |
|---|---|---|
| `project_id` | FK → project | |
| `entity` | varchar(128) | `Customer`, `Order`, … |
| `system_id` | FK → system | the system of record |
| `conflict_policy` | ENUM | `source_wins`/`target_wins`/`last_write_wins`/`field_merge`/`manual_queue` |
| `notes` | text | |

**Unique among active**: `(project_id, lower(entity))`.

[↑ Back to TOC](#table-of-contents)

## Flows and their links

[↑ Back to TOC](#table-of-contents)

### `flow`

One designed integration pipeline.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | varchar(32) | `FLOW-NN` |
| `name` | varchar(255) | |
| `endpoint_a_id` | FK → endpoint NULL | side A of `direction` (same project) |
| `endpoint_b_id` | FK → endpoint NULL | side B of `direction` (same project; ≠ `endpoint_a_id`) |
| `direction` | ENUM('a_to_b','b_to_a','bidirectional') | between endpoint A and endpoint B |
| `trigger_type` | ENUM('schedule','webhook','poll','on_demand') | documents how the real flow starts |
| `trigger_cron` | varchar(64) | documentation, for `schedule`/`poll`: `@minutely`, `@hourly`, `@daily` or `*/N * * * *` |
| `trigger_endpoint_id` | FK → endpoint NULL | required for `webhook` (completeness rule `flow.complete`) |
| `operation_types` | text, comma list | allowed values `create`, `read`, `update`, `delete`, `upsert`; default `'upsert'`; enforced by a CHECK on `string_to_array(...) <@ ARRAY[...]` |
| `delete_propagation` | ENUM('none','soft','hard') | |
| `expected_volume` | integer | |
| `ordering_notes` | text | |
| `end_to_end_path_json` | jsonb | stored ordered path |
| `verified_working_at_UTC`, `verified_working_by` | timestamptz / FK → app_user | manual sign-off. The foreign key (`fk_flow_verified_working_by`) and its index `idx_flow_verified_working_by` were added in `0007`. With the execution adapter on, a sync sets `verified_working_at_UTC` to the finish time of the newest successful observed run (only when newer) and clears `verified_working_by`; audited as an `update` of the flow |
| `notes` | text | |

**Unique among active**: `(project_id, stable_id)`.

[↑ Back to TOC](#table-of-contents)

### `flow_connection`

Links a flow to its connections, with `ordinal`. **Unique among active**: `(flow_id, connection_id)`.

[↑ Back to TOC](#table-of-contents)

### `flow_mapping`

Links a flow to its mappings, with `ordinal`. **Unique among active**: `(flow_id, mapping_id)`.

[↑ Back to TOC](#table-of-contents)

### `flow_dependency`

`flow_id` depends on `depends_on_flow_id`. Documentation only: nothing enforces the order. **Unique among active**: `(flow_id, depends_on_flow_id)`.

[↑ Back to TOC](#table-of-contents)

## Firewall rules

[↑ Back to TOC](#table-of-contents)

### `firewall_rule`

A tracked ACL entry. IMP does not change firewalls; it records request, approval and verification.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | varchar(32) | `FW-NN` |
| `source_host`, `source_cidr`, `dest_host`, `dest_cidr`, `ports` | various | |
| `protocol` | ENUM('tcp','udp','any') | |
| `device` | varchar(255) | which firewall |
| `change_ref` | varchar(255) | ticket reference |
| `status` | ENUM('requested','open','verified') | the completeness check warns when a flow's connection has no `verified` rule |
| `notes` | text | |

**Unique among active**: `(project_id, stable_id)`.

[↑ Back to TOC](#table-of-contents)

### `firewall_rule_connection`, `firewall_rule_flow`

Many-to-many link tables: a rule applies to connections and, optionally, directly to flows. **Unique among active**: `(firewall_rule_id, connection_id)` and `(firewall_rule_id, flow_id)`.

[↑ Back to TOC](#table-of-contents)

### `firewall_rule_env_overlay`

Per-environment `status`, `change_ref` and `notes`: a rule can be `requested` in DEV and `verified` in PROD. **Unique among active**: `(firewall_rule_id, environment_id)`.

[↑ Back to TOC](#table-of-contents)

## Requirements, rules, error policy

[↑ Back to TOC](#table-of-contents)

### `functional_req`, `non_functional_req`, `business_rule`

Scoping records, with stable IDs `FR-NN`, `NFR-NN` and `BR-NN`:

- `functional_req`: `statement`, `priority` (MoSCoW: `must`, `should`, `could`, `wont`), `acceptance`, `notes`.
- `non_functional_req`: `category`, `target` (free text such as "Latency < 5s"), `notes`.
- `business_rule`: `rule`, `applies_to` (entity name), `conflict_policy`, `notes`.

Each has a unique `(project_id, stable_id)` among active rows.

[↑ Back to TOC](#table-of-contents)

### `error_handling_policy`

One active row per project (partial unique index `uk_error_handling_policy_one_per_project` on `(project_id)`). It documents the intended retry and failure policy for the real integration; nothing in IMP acts on it, and `dead_letter_enabled` is a documentation flag.

| Column | Default | Notes |
|---|---|---|
| `retry_max` | 5 | |
| `retry_backoff` | `exponential` | also `fixed`, `linear` |
| `retry_base_ms` | 1000 | |
| `partial_failure` | `continue` | also `halt`, `rollback` |
| `dead_letter_enabled` | true | |
| `alert_threshold` | 1 | |
| `notification_target` | NULL | |
| `notes` | NULL | |

[↑ Back to TOC](#table-of-contents)

### `open_question`, `assumption`, `risk`, `glossary_term`

Documentation tables for scoping:

- `open_question`: `question`, `status` (`open`, `answered`, `closed`), `answer`.
- `assumption`: `statement`.
- `risk`: `description`, `likelihood` and `impact` (`low`, `medium`, `high`), `mitigation`.
- `glossary_term`: `term`, `definition`. **Unique among active**: `(project_id, lower(term))`.

Open questions, assumptions and risks each need an active Accountable in [`raci_assignment`](#raci_assignment) (completeness rules `raci.open_question.accountable.required`, `raci.assumption.accountable.required`, `raci.risk.accountable.required`).

[↑ Back to TOC](#table-of-contents)

## Execution adapter (optional)

Added by `0002_execution_adapter.sql` for Phase 1 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-1-link-and-observe). The tables stay empty and unused until a platform admin sets [`platform_setting`](#platform_setting)`.execution_adapter_enabled`. IMP never executes anything: these tables record which engine workflow implements a flow, per environment, and cache what the engine reports about its runs.

```mermaid
erDiagram
  client |o--o{ execution_target : "may restrict"
  execution_target ||--o{ flow_implementation : hosts
  flow ||--o{ flow_implementation : "implemented by"
  environment ||--o{ flow_implementation : "linked in"
  app_user |o--o{ flow_implementation : "linked by"
  flow_implementation ||--o{ execution_observation : observed

  execution_target {
    integer id PK
    text engine_kind "n8n"
    varchar base_url
    varchar api_key_secret_name "IMP_SECRET_..."
    integer client_id FK "NULL = every client"
    timestamptz archived_at_UTC
  }
  flow_implementation {
    integer id PK
    integer flow_id FK
    integer environment_id FK
    integer execution_target_id FK
    varchar external_workflow_id
    boolean workflow_active
    timestamptz last_sync_at_UTC
    timestamptz archived_at_UTC
  }
  execution_observation {
    integer id PK
    integer flow_implementation_id FK
    varchar external_execution_id
    varchar status
    timestamptz started_at_UTC
    timestamptz finished_at_UTC
  }
```

[↑ Back to TOC](#table-of-contents)

### `execution_target`

One engine instance, such as the DEV n8n. Managed by platform admins (Admin › Execution targets). The usual setup is one target per environment, but the table does not tie a target to an environment: the environment is chosen per link.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `name` | varchar(255) | e.g. `n8n DEV` |
| `engine_kind` | text, default `'n8n'` | CHECK: only `n8n` for now |
| `base_url` | varchar(500) | normalised: `http`/`https` only, no user name, password, query or fragment, no trailing `/` |
| `api_key_secret_name` | varchar(128) | the **name** of an environment variable in the app's `.env` that holds the API key; CHECK `^IMP_SECRET_[A-Z0-9_]{1,100}$`. The key itself is never stored |
| `client_id` | FK → client NULL | restricts the target to one client's projects; NULL = every client |
| `deploy_env_code` | varchar(16) NULL | the environment this target serves for the first deploy of a flow there (no link yet), `^[A-Z][A-Z0-9_]{0,15}$`; since Phase 4 |
| `notes` | text NULL | |
| `last_test_at_UTC`, `last_test_ok`, `last_test_message` | timestamptz / boolean / varchar(500), NULL | result of the last **Test connection** (a cache, not audited) |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | timestamptz | archive-only lifecycle |

**Unique among active**: `lower(name)` (`uk_execution_target_name_active`) and `(COALESCE(client_id, 0), deploy_env_code)` where `deploy_env_code` is set (`uk_execution_target_deploy_env`: one deploy target per client scope and environment). Create, update, archive and restore are audited with `project_id` NULL.

[↑ Back to TOC](#table-of-contents)

### `flow_implementation`

"Flow F in environment E is implemented by workflow W on target T." Linking and unlinking need the project's integration manager and are allowed on locked and approved projects, because a link is implementation metadata, not design.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `flow_id` | FK → flow | |
| `environment_id` | FK → environment | an environment of the same project |
| `execution_target_id` | FK → execution_target | an active target allowed for the project's client |
| `external_workflow_id` | varchar(128) | the workflow ID in the engine |
| `external_url` | varchar(1000) NULL | link to the workflow in the engine's UI |
| `workflow_name`, `workflow_active`, `workflow_updated_at_UTC` | varchar(255) / boolean / timestamptz, NULL | last values observed in the engine (a cache, refreshed by every sync) |
| `linked_UTC`, `linked_by` | timestamptz / FK → app_user NULL | when and by whom the link was made |
| `last_sync_at_UTC`, `last_sync_ok`, `last_sync_message` | timestamptz / boolean / varchar(500), NULL | result of the last sync |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | timestamptz | archiving a link is "Unlink" |

**Unique among active**: `(flow_id, environment_id)` (`uk_flow_implementation_env_active`): at most one linked workflow per flow and environment. Create and archive are audited on the flow's project; the cache columns are not.

[↑ Back to TOC](#table-of-contents)

### `execution_observation`

Runs observed in the engine, cached because engines prune their execution data. This is engine-owned data, not design data: it has no `archived_at_UTC` and is **not audited**.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `flow_implementation_id` | FK → flow_implementation | |
| `external_execution_id` | varchar(128) | the run ID in the engine |
| `status` | varchar(32) | normalised: `success`, `error`, `running`, `waiting`, `canceled`, `unknown` |
| `mode` | varchar(32) NULL | how the run started, as the engine reports it (e.g. `trigger`, `manual`) |
| `started_at_UTC`, `finished_at_UTC` | timestamptz NULL | |
| `error_summary` | varchar(1000) NULL | short error message of a failed run |
| `observed_at_UTC` | timestamptz | when IMP last read this run |

**Unique**: `(flow_implementation_id, external_execution_id)`; index on `(flow_implementation_id, started_at_UTC DESC)`.

Retention (`src/adapters/sync.ts`): each sync reads its new runs (100 per page, at most 5 pages, plus up to 10 cached runs still in progress), fetches the error message for up to 5 new failed runs, upserts them, and keeps only the newest 500 rows per link.

[↑ Back to TOC](#table-of-contents)

## Git target (optional)

Added by `0003_git_target.sql` for Phase 2 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-2-version-and-snapshot). The tables stay empty until a platform admin sets [`platform_setting`](#platform_setting)`.git_target_enabled`. A release is a numbered snapshot of a project's design, committed to the client's Git repository and tagged `<PROJECT>-v<version>`; see [`git`](./api-reference.md#git) in the API reference.

```mermaid
erDiagram
  client |o--o| git_target : "has (or default)"
  git_target ||--o{ design_release : receives
  project ||--o{ design_release : "released as"
  design_release ||--|{ design_release_file : contains
  app_user |o--o{ design_release : "released by"
  git_target {
    integer id PK
    varchar remote_url
    varchar branch
    varchar token_secret_name
    integer client_id FK
  }
  design_release {
    integer id PK
    integer project_id FK
    integer version
    text trigger
    varchar tag
    text push_status
    varchar commit_sha
  }
  design_release_file {
    integer id PK
    integer design_release_id FK
    varchar path
    text content
  }
```

### `git_target`

A repository that receives design releases. Managed by platform admins (`/admin/git-targets`).

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `name` | varchar(255) | |
| `host_kind` | text, default `forgejo` | `forgejo`, `github`, `gitlab` or `generic`; only used to build web links to commits and tags |
| `remote_url` | varchar(500) | HTTPS clone URL without credentials, query or fragment |
| `branch` | varchar(200), default `main` | releases are committed here; created by the first release if missing |
| `username` | varchar(128) NULL | HTTPS user for the token (default `oauth2`) |
| `token_secret_name` | varchar(128) NULL | name of the `.env` variable holding the access token (`IMP_SECRET_…`); the token itself is never stored. NULL = no token |
| `client_id` | FK → client NULL | the client whose projects use it; NULL = the default target for every other project |
| `api_base_url` | varchar(500) NULL | the host API used to open pull requests; NULL = derived from an https `remote_url` (Forgejo `/api/v1`, GitHub `api.github.com`, GitLab `/api/v4`); since Phase 4 |
| `author_name`, `author_email` | varchar(255) | commit and tag author (default `IMP <imp@localhost>`) |
| `release_on_approve`, `release_on_lock` | boolean, default `true` | automatic releases |
| `notes` | text NULL | |
| `last_test_at_UTC`, `last_test_ok`, `last_test_message` | NULL | last connection test (cache, not audited) |
| `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` | timestamptz | archive-only lifecycle |

**Unique among active**: `lower(name)` (`uk_git_target_name_active`) and `COALESCE(client_id, 0)` (`uk_git_target_client_active`: one target per client and one default). Create, update, archive and restore are audited with `project_id` NULL.

[↑ Back to TOC](#table-of-contents)

### `design_release`

One numbered release of a project. Created on approval, on lock or on request (audited as `create`); never updated by users and never archived.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `project_id` | FK → project | |
| `version` | integer ≥ 1 | 1, 2, 3, … per project, allocated under a lock on the project row |
| `trigger` | text | `approve`, `lock` or `manual` |
| `note` | varchar(500) NULL | the integration manager's note on a manual release |
| `git_target_id` | FK → git_target | the target chosen when the release was made |
| `tag` | varchar(255) | `<PROJECT>-v<version>`, e.g. `PROJ-01-v3` |
| `path_prefix` | varchar(255) | `projects/<PROJECT>` |
| `workflows_json` | jsonb | the linked workflows exported with it (flow, environment, workflow ID and version, file, `ok`, `error`) |
| `content_sha256` | char(64) | hash over the paths and hashes of all its files |
| `push_status` | text | `pending`, `pushed` or `failed` |
| `push_attempts`, `last_push_at_UTC`, `push_message` | | outcome of the last push (technical state, not audited) |
| `commit_sha`, `pushed_at_UTC` | NULL | the tagged commit once pushed |
| `released_UTC` | timestamptz | when it was made |
| `released_by` | FK → app_user NULL | who approved, locked or asked for it |
| `created_at_UTC`, `updated_at_UTC` | timestamptz | UTC |

**Unique**: `(project_id, version)` (`uk_design_release_version`); partial index on `push_status <> 'pushed'` for the background retry.

[↑ Back to TOC](#table-of-contents)

### `design_release_file`

The exact files of a release, built once when the release is created, so a retried push sends the same content.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `design_release_id` | FK → design_release | |
| `path` | varchar(500) | relative to the repository root, inside the release's `path_prefix` |
| `content` | text | |
| `sha256` | char(64) | of `content` |

**Unique**: `(design_release_id, path)`. Not audited separately: the release's audit entry covers it.

[↑ Back to TOC](#table-of-contents)

## Drift check (optional)

Added by `0004_drift_check.sql` for Phase 3 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-3-drift-check). `flow_drift` is only filled while both [`platform_setting`](#platform_setting)`.execution_adapter_enabled` and `.git_target_enabled` are on. See [`drift`](./api-reference.md#drift) and [`ci`](./api-reference.md#ci) in the API reference.

```mermaid
erDiagram
  flow_implementation ||--o| flow_drift : "last check"
  design_release |o--o{ flow_drift : "compared with"
  app_user |o--o{ flow_drift : "checked by"
  client |o--o{ api_token : "may restrict"
  app_user |o--o{ api_token : "created by"
  flow_drift {
    integer id PK
    integer flow_implementation_id FK
    integer design_release_id FK
    text status
    jsonb findings_json
    timestamptz checked_at_UTC
  }
  api_token {
    integer id PK
    varchar name
    char token_sha256
    text_array scopes
    integer client_id FK
    timestamptz revoked_at_UTC
  }
```

### `flow_drift`

The latest drift check of one flow implementation link: the linked workflow compared with the project's latest design release. A cache like `execution_observation`: replaced by every check, not audited.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `flow_implementation_id` | FK → flow_implementation | one row per link (`uk_flow_drift_impl`) |
| `design_release_id` | FK → design_release NULL | the release compared with; NULL when the project has no release |
| `release_version` | integer NULL | its version; older than the latest release = stale |
| `workflow_version_id` | varchar(128) NULL | the workflow's version ID when checked |
| `status` | text | `in_sync`, `drift`, `error` or `no_release` |
| `error_count`, `warning_count`, `info_count` | integer | findings per severity |
| `findings_json` | jsonb | `[{ severity, rule, message, entityRef, nodeName }]`, errors first; host and credential names only, never parameter values or secrets |
| `message` | varchar(500) NULL | why the check failed (`error`) or could not compare (`no_release`) |
| `checked_at_UTC` | timestamptz | |
| `checked_by` | FK → app_user NULL | the user who ran **Check now**; NULL for sync, release and CI |
| `checked_via` | text | `sync`, `manual`, `ci`, `release` or `deploy` |

[↑ Back to TOC](#table-of-contents)

### `api_token`

Bearer tokens for CI. Managed by platform admins (`/admin/api-tokens`); they work only on the `/api/v1/ci/...` routes.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `name` | varchar(255) | unique among active tokens, case-insensitive (`uk_api_token_name_active`) |
| `token_prefix` | varchar(16) | the first 12 characters, to tell tokens apart |
| `token_sha256` | char(64) | SHA-256 of the token (`uk_api_token_sha`); the token itself is never stored and is left out of audit snapshots |
| `scopes` | text[] | one or more of `drift:read`, `drift:check`, `deploy:write` |
| `client_id` | FK → client NULL | only that client's projects; NULL = every client |
| `notes` | text NULL | |
| `created_by` | FK → app_user NULL | |
| `created_at_UTC`, `updated_at_UTC` | timestamptz | |
| `expires_at_UTC` | timestamptz NULL | NULL = never expires |
| `last_used_at_UTC` | timestamptz NULL | updated at most once a minute (not audited) |
| `revoked_at_UTC` | timestamptz NULL | revoked tokens stop working at once and are never restored |

Create and revoke are audited (`create`, `archive`) with `project_id` NULL.

[↑ Back to TOC](#table-of-contents)

## Generate and deploy (optional)

Added by `0005_generate_deploy.sql` for Phase 4 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-4-generate-and-deploy). Both tables are only filled while both [`platform_setting`](#platform_setting)`.execution_adapter_enabled` and `.git_target_enabled` are on. See [`deploy`](./api-reference.md#deploy) and [`ci`](./api-reference.md#ci) in the API reference.

```mermaid
erDiagram
  flow ||--o{ workflow_generation : "generated as"
  design_release ||--o{ workflow_generation : "based on"
  git_target |o--o{ workflow_generation : "pushed to"
  app_user |o--o{ workflow_generation : "generated by"
  flow ||--o{ workflow_deployment : "deployed as"
  environment ||--o{ workflow_deployment : "deployed to"
  execution_target |o--o{ workflow_deployment : "deployed by"
  flow_implementation |o--o{ workflow_deployment : "linked as"
  app_user |o--o{ workflow_deployment : "deployed by"
  workflow_generation {
    integer id PK
    integer flow_id FK
    integer design_release_id FK
    varchar branch
    integer pr_number
    text status
    timestamptz generated_at_UTC
  }
  workflow_deployment {
    integer id PK
    integer flow_id FK
    integer environment_id FK
    integer execution_target_id FK
    varchar commit_sha
    varchar workflow_id
    text status
    text deployed_via
    timestamptz deployed_at_UTC
  }
```

[↑ Back to TOC](#table-of-contents)

### `workflow_generation`

One generated n8n workflow skeleton: built from a design release and pushed as a review branch, with a pull request, to the client's Git target. Rows are never archived. Creating one is audited (`create`); push and pull request state is technical state and is not.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `project_id` | FK → project | |
| `flow_id` | FK → flow | |
| `design_release_id` | FK → design_release | the release the skeleton was generated from |
| `git_target_id` | FK → git_target NULL | the target pushed to |
| `branch` | varchar(200) | `imp/<PROJECT>-<FLOW>-g<id>` |
| `base_branch` | varchar(200) | the target's branch the pull request goes to |
| `path` | varchar(500) | folder of the generated files, e.g. `projects/PROJ-01/src` |
| `commit_sha` | varchar(64) NULL | the pushed commit |
| `pr_number`, `pr_url` | integer / varchar(1000), NULL | the pull request; NULL on a `generic` host |
| `status` | text, default `pending` | `pending`, `pushed`, `pr_open` or `failed` |
| `warnings_json` | jsonb, default `[]` | `[{ code, message }]`, for example `generate.retry.capped` |
| `message` | varchar(500) NULL | why a push or pull request failed |
| `generated_at_UTC`, `updated_at_UTC` | timestamptz | |
| `generated_by` | FK → app_user NULL | |

Indexes: `idx_workflow_generation_flow (flow_id, id DESC)` and one per foreign key.

[↑ Back to TOC](#table-of-contents)

### `workflow_deployment`

One deploy attempt of a merged skeleton to the n8n target of an environment. Every attempt is a row, also a refused one. Rows are never archived; each one is audited (`create`).

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `project_id` | FK → project | |
| `flow_id` | FK → flow | |
| `environment_id` | FK → environment | |
| `execution_target_id` | FK → execution_target NULL | the n8n instance used |
| `flow_implementation_id` | FK → flow_implementation NULL | the link of the deployed workflow |
| `commit_sha` | varchar(64) NULL | the commit on the Git target's branch the files were read from |
| `source_path` | varchar(500) NULL | e.g. `projects/PROJ-01/src/FLOW-01.json` |
| `workflow_id`, `error_workflow_id` | varchar(128) NULL | the n8n workflow IDs |
| `activated` | boolean, default `false` | whether the workflow was activated |
| `status` | text | `ok`, `failed` or `refused` |
| `message` | varchar(500) NULL | the reason for `failed` or `refused` |
| `deployed_via` | text | `ui` or `ci` |
| `deployed_by` | FK → app_user NULL | NULL for CI |
| `deployed_by_label` | varchar(255) NULL | the CI token name for `deployed_via` `ci` (shown as `ci:<name>`) |
| `deployed_at_UTC` | timestamptz | |

Indexes: `idx_workflow_deployment_flow (flow_id, id DESC)`, `idx_workflow_deployment_project (project_id, id DESC)` and one per foreign key.

[↑ Back to TOC](#table-of-contents)

## Audit

[↑ Back to TOC](#table-of-contents)

### `audit_entry`

Every mutation writes one row in the same transaction as the change, via `src/repo/withAudit.ts`. The table has **no foreign keys**, so audit rows outlive the rows they describe.

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `actor_user_id` | integer NULL | NULL when the actor is a system label |
| `actor_label` | varchar(255) NOT NULL | the user's email or a `system:…` label |
| `project_id` | integer NULL | the project the change belongs to, used for the per-project audit view. NULL for platform-wide edits such as Admin › Users; adding and removing people on a project are audited on that project |
| `entity_type` | varchar(64) | what changed |
| `entity_id` | integer NULL | |
| `action` | ENUM | `create`, `update`, `archive`, `restore`, `redact`, `login`, `logout`, `password_reset` (snapshots of `app_user` never include `password_hash`), `lock`, `unlock` |
| `before_json`, `after_json` | jsonb | row state before and after |
| `request_id` | varchar(36) | UUID that ties the audit rows of one API request together |
| `occurred_at_UTC` | timestamptz | |

Indexes: `idx_audit_entity (entity_type, entity_id, occurred_at_UTC)`, `idx_audit_actor (actor_user_id, occurred_at_UTC)`, `idx_audit_project (project_id, occurred_at_UTC, id)`.

[↑ Back to TOC](#table-of-contents)

## Quick-reference: which tables have what

| Pattern | Tables |
|---|---|
| Archive-only (`archived_at_UTC`) | every table except `app_session`, `login_attempt`, `id_sequence`, `audit_entry`, `platform_setting`, `execution_observation`, `workflow_generation` and `workflow_deployment` |
| Stable ID (unique among active) | `project`, `system`, `connection`, `data_mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| Generated column | `endpoint.stable_id_dotted` |
| Env overlay | `endpoint_env_overlay`, `connection_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay` |
| PII redaction (`redacted_at_UTC`) | `app_user` |
| Case-insensitive unique (`lower(col)`) | `app_user` (email), `client` (code, name), `project` (name), `environment` (code), `system_of_record` (entity), `glossary_term` (term), `project_role_option` (code), `user_group` (name), `execution_target` (name), `git_target` (name), `api_token` (name, among active) |
| One per project | `error_handling_policy` |
| One active grant per principal and scope | `role_assignment` (`uk_role_assignment_active`) |
| One integration manager per project | `role_assignment` (`uk_role_assignment_im_active`) |
| One per (project, user) | `project_member` |
| One code per client or project | `project_role_option` |
| One primary channel per user | `user_channel` (`uk_user_channel_primary`) |
| One per (project, entity) | `system_of_record` |
| One Accountable per work item | `raci_assignment` (`uk_raci_accountable_one`) |
| One active link per (flow, environment) | `flow_implementation` (`uk_flow_implementation_env_active`) |
| One active Git target per client, one default | `git_target` (`uk_git_target_client_active`) |
| One release per (project, version) | `design_release` (`uk_design_release_version`) |
| One drift result per link | `flow_drift` (`uk_flow_drift_impl`) |
| One deploy target per client scope and environment | `execution_target` (`uk_execution_target_deploy_env`) |
| Cache, not audited | `execution_observation`; the `last_test_*`, `workflow_*` and `last_sync_*` columns of `execution_target`, `git_target` and `flow_implementation`; the `push_*`, `commit_sha` and `pushed_at_UTC` columns of `design_release`; `flow_drift`; `api_token.last_used_at_UTC`; the push and pull request state of `workflow_generation` |
| No foreign keys | `audit_entry` |

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
