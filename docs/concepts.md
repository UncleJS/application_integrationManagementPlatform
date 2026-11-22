# Concepts

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document describes the **mental model** of IMP: the entities, how they relate, and the cross-cutting rules that govern all of them. Read it once and the rest of the docs (the [user guide](./user-guide.md), the [data model reference](./data-model.md), the [engine guide](./engine.md)) should make sense without re-deriving the model each time.

## Table of Contents

- [The two layers](#the-two-layers)
- [Entity overview](#entity-overview)
- [Project](#project)
- [Users, roles and project membership](#users-roles-and-project-membership)
- [Environment](#environment)
- [Person and RACI](#person-and-raci)
- [System](#system)
- [Endpoint](#endpoint)
- [Connection](#connection)
- [Path intermediary](#path-intermediary)
- [Firewall rule](#firewall-rule)
- [Credential location](#credential-location)
- [Data mapping and field rule](#data-mapping-and-field-rule)
- [System of record (SoR)](#system-of-record-sor)
- [Flow](#flow)
- [Job, flow run, record sync log, dead letter](#job-flow-run-record-sync-log-dead-letter)
- [Cross-cutting rules](#cross-cutting-rules)
  - [Archive-only lifecycle](#archive-only-lifecycle)
  - [Exactly-one-Accountable](#exactly-one-accountable)
  - [Stable IDs](#stable-ids)
  - [UTC time convention](#utc-time-convention)
  - [Secrets-by-name](#secrets-by-name)
  - [Idempotency key](#idempotency-key)
  - [Audit and outbox](#audit-and-outbox)
- [Glossary](#glossary)
- [License](#license)

## The two layers

IMP keeps a clean split between two layers, and you can read every other doc through this lens:

- **CONFIG**: every entity in the data model. Project, environment, person, system, endpoint, connection, mapping, field rule, flow, firewall rule, credential location, RACI assignment, requirements, business rules. All of it lives in MariaDB. The REST API is the surface over this layer, and the web UI is a CRUD client of the API (it covers most, but not all, of the API; see the [user guide](./user-guide.md#whats-not-in-this-guide)).
- **ENGINE**: one generic pipeline. The worker dequeues a job, runs preflight, re-checks flow readiness, then for each mapping in the flow does extract, transform and load, and finishes with reconcile and an outbox event. The engine reads CONFIG to know *what* to do. There is no per-project code path.

The contract between the two layers: if a flow passes the readiness check, the ENGINE can run it without project-specific code changes.

[↑ Back to TOC](#table-of-contents)

## Entity overview

```mermaid
graph TD
  PROJECT["Project (PROJ-NN)"]
  ENV["Environment<br/>DEV / TEST / STG / PROD"]
  PERSON["Person"]
  RACI["RACI assignment<br/>R / A / C / I"]
  SYSTEM["System (SYS-A, SYS-B, ...)"]
  ENDPOINT["Endpoint (SYS-A.E1, ...)"]
  CONN["Connection (CONN-NN)"]
  PATH["Path intermediary<br/>egress proxy, gateway, ..."]
  FW["Firewall rule (FW-NN)"]
  CRED["Credential location<br/>env var name"]
  MAP["Data mapping (MAP-NN)"]
  FIELDRULE["Field rule<br/>copy / trim / enum_lookup / ..."]
  SOR["System of record entry"]
  FLOW["Flow (FLOW-NN)"]
  JOB["Job queue"]
  RUN["Flow run + steps"]
  RECLOG["Record sync log<br/>UNIQUE idempotency_key"]
  DLQ["Dead letter"]

  PROJECT --> ENV
  PROJECT --> PERSON
  PROJECT --> SYSTEM
  PROJECT --> CONN
  PROJECT --> PATH
  PROJECT --> FW
  PROJECT --> MAP
  PROJECT --> SOR
  PROJECT --> FLOW
  PERSON --> RACI
  SYSTEM --> ENDPOINT
  ENDPOINT --> CONN
  CONN --> FW
  CONN --> CRED
  CONN --> PATH
  ENDPOINT --> MAP
  MAP --> FIELDRULE
  MAP --> SOR
  FLOW --> MAP
  FLOW --> CONN
  FLOW --> JOB
  JOB --> RUN
  RUN --> RECLOG
  RUN --> DLQ
```

The rest of this document walks through each box.

[↑ Back to TOC](#table-of-contents)

## Project

A **project** is the unit of scope. One integration program is one project. It owns its systems, endpoints, mappings, flows, people, requirements, RACI, firewall rules, credential locations, and audit log. Projects are independent of each other: archiving one does not affect another.

Every project gets a stable, human-friendly ID at creation time: `PROJ-01`, `PROJ-02`, … from one global counter. Issuance is centralised in `src/repo/ids.ts`, so the same scheme is used everywhere (UI, API, audit, seed data).

When a project is created (`POST /api/v1/projects`, global role admin or editor), IMP also creates, in the same transaction:

- four **environments** (DEV, TEST, STG, PROD), in that order;
- one **error-handling policy** row with defaults `retry_max=5`, `retry_backoff=exponential`, `retry_base_ms=1000`, `partial_failure=continue`, `dead_letter_enabled=TRUE`, `alert_threshold=1`;
- a **project membership** for the creator with the project role `editor`.

The error-handling policy is descriptive today: it can be read and edited through `/api/v1/projects/:projectId/error-handling`, but the engine does not read it. Job retries are governed by the `IMP_WORKER_MAX_ATTEMPTS` setting (see [engine.md](./engine.md#retries-and-backoff)).

A project carries free-text scoping fields (`problem_statement`, `desired_outcome`, `scope`, `out_of_scope`) and a `status` (`draft` / `in_review` / `approved`). These are descriptive, with two rules around `approved`:

- A project cannot be *created* as `approved`; the API returns 422.
- Changing a project to `approved` requires an active Accountable on the project itself (a `raci_assignment` with `role='A'` and `work_item_type='project'`). Without one, the update is refused. The readiness check also reports `raci.project.accountable.required` for an approved project that lost its Accountable.

A project can be **locked** against design edits. An approved project is always locked; to change it, the integration manager or a platform admin moves its status back to `draft` or `in_review` (a status-only update; nothing else can change while it is approved). On top of that, the integration manager (or a client admin, who inherits the role) can set an `integration_manager` lock, and a platform admin can set an `admin` lock, which only an admin can remove. While locked, every create, update, link, unlink, archive or restore of the project's design data answers `409`. Runs, preflight, dead-letter reprocessing, webhooks, reconciliation and access management keep working, and an admin can still archive or restore the project. The lock is stored in `project.lock_level` / `locked_UTC` / `locked_by_user_id` / `lock_reason`, and the API reports the effective state as `lock_state` (`admin`, `integration_manager`, `approved` or `null`). See [Project locks](./api-reference.md#project-locks) in the API reference.

[↑ Back to TOC](#table-of-contents)

## Users, roles and project membership

**Users** (`app_user`) are the people who sign in to IMP. They are separate from [persons](#person-and-raci), which are contact data. A user has one **global role**:

| Global role | What it allows |
|---|---|
| `admin` | Everything, in every project. Archives and restores projects. |
| `editor` | Create projects. Run, preflight and reprocess in PROD. Inside a project, still needs a membership. |
| `viewer` | Read-only, inside projects they are a member of. |

Inside a project, access comes from a **project membership** (`project_member`) with a **project role** of `editor` or `viewer`. Admins (and the internal system actor) count as project editors everywhere. Everyone else needs an active membership row:

- **Not a member**: the project and all its rows answer `404`, as if they did not exist. Project lists show only projects you are a member of.
- **Viewer**: can read everything in the project; any write answers `403`.
- **Editor**: can change project data, run flows, preflight, and reprocess dead letters, and can manage memberships.

Runs, preflights and dead-letter reprocessing **in PROD** additionally need the global role `admin` or `editor`. A project editor whose global role is `viewer` can work in DEV, TEST and STG, but not in PROD.

The creator of a project becomes its first editor. The first admin user is created at startup from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` (see [operations.md](./operations.md#bootstrap-admin)).

[↑ Back to TOC](#table-of-contents)

## Environment

Each project has **DEV, TEST, STG, PROD** environments from creation. Many physical details of an integration vary between environments: a base URL points at a sandbox in DEV and a real host in PROD, a credential is read from a different env var, a firewall rule may be `requested` in DEV but `verified` in PROD.

To keep CONFIG clean, env-varying fields live in dedicated **overlay tables** rather than being duplicated four times:

| Overlay table | Overrides | API | Used by the engine |
|---|---|---|---|
| `endpoint_env_overlay` | `base_url` | `/api/v1/endpoints/:id/overlays` | yes: base URL resolution |
| `connection_env_overlay` | `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr`, `ports` | `/api/v1/connections/:id/overlays` | yes: the preflight report shows the env's hosts and ports |
| `credential_location_env_overlay` | `store_location`, `env_var_name` | none yet | yes: only `env_var_name` |
| `firewall_rule_env_overlay` | `status`, `change_ref` | none yet | no |

Base URL and credential resolution go through `src/engine/resolve.ts`, so there is no scattered "if env, look up overlay" code in the engine. When no overlay row exists, the base row's value is used. The web UI has no overlay screens; overlays are set through the API.

Env-invariant fields (mapping rules, RACI, business rules, and so on) stay on the parent table. Mapping logic that is the same in DEV and PROD is not duplicated.

[↑ Back to TOC](#table-of-contents)

## Person and RACI

A **person** is somebody involved with the project: a sponsor, a system SME, a firewall engineer, a security approver, a vendor support contact. They carry `full_name`, `email`, `phone`, `channel` (Slack/Teams/…), `org`, `department`, and `notes`. People are contacts, not IMP users; they do not sign in (a person can be linked to a user, for example the integration manager).

Every person has a **scope**:

- **Project person**: belongs to one project only. This is what you get when you add somebody on a project's People tab, and every person created before central people existed.
- **Client person**: kept once in the client's **People** directory. It can be added to any project of that client.
- **Global person**: kept once in the platform-wide **People** directory (Admin). It can be added to any project. The platform's own users are global people. While the platform's **owning company** is set (Admin > Settings, [`platform_setting`](./data-model.md#platform_setting)), it is the `org` of every global person and can't be changed per person.

Client and global people are *central*. A central person is put on a project by a **membership** (`project_person_member`), so the same human is not re-created on every project. A project's people are its own project people plus its central members; only those can be used in the project's roles, RACI, system and connection links. Removing a member from a project ends the membership, but the RACI, system, connection and role rows already made stay as history.

```mermaid
flowchart LR
  G["Global directory<br/>(global people)"] -->|membership| P["Project people"]
  C["Client directory<br/>(client people)"] -->|"membership<br/>(projects of that client)"| P
  O["Own project people"] --> P
  P --> L["project_person, RACI,<br/>system_person, connection_person"]
```

A central person is edited in its directory, not on the project, and a change (or a redaction) shows on every project it is on. An own project person can be **made central** (promoted to the client or global directory) once it turns out to be needed elsewhere. Who can edit: anyone signed in can read the global directory, platform admins edit it; client directory access follows the client role (client admins and platform admins edit). Adding and removing members needs project write access. See [`person`](./data-model.md#person) and [`project_person_member`](./data-model.md#project_person_member).

The schema has a `redacted_at_UTC` column on `app_user` and `person` for in-place PII redaction (see [Archive-only lifecycle](#archive-only-lifecycle)). There is no redaction API route yet; see [operations.md](./operations.md#pii-redaction).

A **RACI assignment** ties one person to one work item with one role:

- **R**: Responsible. Does the work.
- **A**: Accountable. Signs off. **At most one active A per work item**, enforced by the database (see [Exactly-one-Accountable](#exactly-one-accountable)).
- **C**: Consulted. Two-way conversation expected.
- **I**: Informed. One-way notification expected.

The `work_item_type` names what the work item is (`project`, `flow`, `system`, `connection`, `mapping`, …) and `work_item_id` points at it. This lets you say "Ada is Accountable on the program", "Bob is Accountable on FLOW-01", and "Cara is Responsible for FLOW-01", all as separate rows. The same person can hold a role on a work item only once while active. RACI is managed in the web UI (a RACI card on the project Overview and on each flow, **Manage RACI** on systems and connections, and a read-only matrix on the RACI tab; see the [user guide](./user-guide.md#413-raci-assignments)) and through `/api/v1/projects/:projectId/raci`.

People can also be attached to specific entities through junction tables: `project_person` (a person's role in the project), `system_person` (per-system SME, API contact, data steward, …) and `connection_person` (firewall engineer, security approver, source/destination SME). Those say *who handles this thing*, while `raci_assignment` says *who is on the hook for this work item*. The preflight report lists the `connection_person` rows of every connection a flow uses.

A person's role in the project (`project_person.role`) is not free text. It must come from the project's **People roles** list, which is built from three layers:

```mermaid
flowchart LR
  B["Built-in roles<br/>(PROJECT_PERSON_ROLE)"] --> E["Effective People roles<br/>for the project"]
  C["Client options<br/>(person_role_option, scope client)"] --> E
  P["Project options<br/>(person_role_option, scope project)"] --> E
  E --> R["project_person.role"]
```

The built-ins (sponsor, delivery manager, project manager, business analyst, solution architect, lead engineer, integration developer, system SME, firewall engineer, security approver, tester, product owner) are always there. A client admin can add options for every project of the client, and the integration manager can add options for one project. Layers only add: nobody can hide a built-in or an inherited option, and a project can't redefine a code it already inherits. Archiving an option takes it out of the picker but keeps the people who already hold it, and legacy values from before the list existed still display. The project's own options are design data, so they are frozen while the project is locked; client options are not tied to a project lock. See [`person_role_option`](./data-model.md#person_role_option) and the [API reference](./api-reference.md#people-and-raci).

[↑ Back to TOC](#table-of-contents)

## System

A **system** is a stand-alone application or service that takes part in an integration: ACME CRM, ACME Billing, an in-house data warehouse, an external payment gateway. Systems carry the metadata you would capture in a discovery document: `vendor`, `product`, `version`, `hosting` (saas / on_prem / private_cloud / hybrid), `auth_method` (api_key / oauth2 / basic / mtls / saml / token / none), `base_url`, `api_doc_url`, `rate_limit_notes`, `sandbox_available`, and `notes`.

Which entities a system is the System of Record for is not typed on the system. It follows from the [SoR entries](#system-of-record-sor) that point at it, and the UI's system form shows that list read-only. (A legacy free-text `sor_for` column still exists in the API but the UI no longer edits it.)

Each system has a stable ID per project: the first system is `SYS-A`, then `SYS-B`, …, `SYS-Z`, `SYS-AA`, `SYS-AB` (bijective base-26), issued by `issueProjectScopedStableId` in `src/repo/ids.ts`.

A system has a `role`: `source`, `target`, or `both`. The engine does not enforce it (a mapping's source and target endpoints decide what is extracted and what is loaded), but it documents intent. The readiness check requires **at least 2 active systems per project**, and warns when a system has no `base_url` or no `auth_method`.

[↑ Back to TOC](#table-of-contents)

## Endpoint

An **endpoint** is one operation on one system: "List customers" on the CRM, "Upsert customer" on Billing, "Receive order webhook". Endpoints carry the protocol details:

- `mechanism`: rest / soap / graphql / webhook / file_sftp / message_queue / db. Only `rest` and `webhook` have working connectors; the others are registered as "not implemented" stubs (see [engine.md](./engine.md#built-in-connectors)).
- `operation` (GET/POST/PUT/DELETE/SUBSCRIBE/PUBLISH/QUERY), `path_or_resource`, `auth_method_override`, `rate_limit_notes`;
- `pagination_model` (none / offset / cursor / token / link_header), `delta_supported`, `delta_field` (e.g. `updated_at`);
- `idempotency_key_jsonpath`: for inbound webhook endpoints, a JSON path that picks the record's key out of the incoming payload;
- `version_jsonpath`: for inbound webhook endpoints, an optional JSON path to the record's version; a redelivery with a changed version is processed again;
- `webhook_secret_env_var`: for inbound webhook endpoints, the env var that holds the signing secret (API only; see [operations.md](./operations.md#webhook-secrets)).

A webhook endpoint can be a mapping *source* but never a mapping *target*. The base URL comes from the parent system, and can be overridden per environment in `endpoint_env_overlay`.

Endpoint stable IDs are **dotted**: `<system stable id>.E<local seq>`. The first endpoint on SYS-A is `SYS-A.E1`, the second is `SYS-A.E2`. The local sequence is per system (`endpoint.local_seq`, issued by `issueEndpointLocalSeq` in `src/repo/ids.ts`).

The readiness check requires **each active system to have at least 1 active endpoint**; otherwise the system cannot take part in a flow.

[↑ Back to TOC](#table-of-contents)

## Connection

A **connection** is the network reality between two endpoints: a source endpoint at one system reaches a destination endpoint at another. It captures `source_host` / `source_ip` / `source_cidr`, `dest_host` / `dest_ip` / `dest_cidr`, `ports` (CSV), `protocol` (tcp / udp / http / https / grpc / amqp / sftp / custom), `direction` (outbound / inbound), and free-text `notes`. Per-environment hosts, IPs and ports live in `connection_env_overlay`. Each system also records its own `hostname` and `ip_address`; the connection form prefills empty host/IP fields from the systems of the chosen endpoints.

A connection is what goes through firewalls, what egresses through a proxy, and what carries credentials. Firewall rules link to connections (and to flows that use them) via `firewall_rule_connection` and `firewall_rule_flow`. Credential locations link to a connection, to an endpoint, or to both, so the engine can resolve "which env var holds the API key for this endpoint on this connection".

Connections get stable IDs `CONN-01`, `CONN-02`, … per project.

The readiness check enforces that a connection's source and destination endpoints are both **active** (not archived). An archived endpoint with an active connection pointing at it is a blocking error.

[↑ Back to TOC](#table-of-contents)

## Path intermediary

A **path intermediary** sits *between* the source and destination on the wire: an egress proxy, an API gateway, a load balancer, a VPN concentrator, an ingress controller, a NAT, a bastion, a service mesh. It has no endpoint of its own; it is infrastructure the traffic passes through.

Path intermediaries are first-class so that preflight reports can say "traffic for CONN-01 goes via edge-proxy.acme.test". Each intermediary is attached to specific connections, flows, or endpoints via `path_intermediary_target` (through the API; the UI edits the intermediary itself but not its targets).

[↑ Back to TOC](#table-of-contents)

## Firewall rule

A **firewall rule** is an ACL entry on a network device. IMP does not manage the firewall; it tracks what was requested, what is open, and what is verified, so the team can see at a glance whether a flow is blocked by an outstanding change. Rules capture `source_host` / `source_cidr`, `dest_host` / `dest_cidr`, `ports`, `protocol`, `device`, `change_ref` (ticket reference), and `status` (`requested` / `open` / `verified`).

A rule is linked to one or more connections via `firewall_rule_connection`, and optionally to flows via `firewall_rule_flow`. The preflight report lists every rule linked to the connections a flow uses, with its status. Firewall rules get stable IDs `FW-01`, `FW-02`, … per project.

[↑ Back to TOC](#table-of-contents)

## Credential location

A **credential location** describes **where a secret lives**, not what its value is. The database stores the `secret_type` (`api_key`, `oauth2_client`, `basic`, `shared_secret`, …), a descriptive `store_location` (e.g. `env:IMP_SYS_A_API_KEY`), the `env_var_name` the engine reads, the `rotation_cadence`, an optional `expires_at_UTC`, and `notes`. It never stores the value.

A credential location is attached to a connection, an endpoint, or both. At run time `src/engine/resolve.ts` picks the most specific match for an endpoint on the flow's connection:

1. a row for that connection **and** that endpoint;
2. else a row for that endpoint with no connection;
3. else a row for that connection with no endpoint.

It then applies any per-environment `env_var_name` overlay and reads the variable from the process environment. Only names matching `^IMP_SYS_[A-Z0-9_]+$` are accepted: the API rejects other names with 422, and the engine refuses to read them. So a credential row can never make the engine send, say, the database password to an outbound host. The `store_location` text is descriptive only.

The value never passes through MariaDB and is never returned by the API. To rotate a secret, change the value in the repo-local `.env` and restart the services with `./scripts/restart.sh`. CONFIG does not change. See [operations.md](./operations.md#secrets).

[↑ Back to TOC](#table-of-contents)

## Data mapping and field rule

A **data mapping** describes how one entity (e.g. "Customer", "Order", "Invoice") moves from a source endpoint to a target endpoint. It captures:

- `entity`: the entity name (free text, but it ties the mapping to its System of Record entry);
- `source_endpoint_id`, `target_endpoint_id`;
- `direction`: `one_way` or `two_way`;
- `unique_key_strategy`: `source_field`, `target_field`, `xref_table`, or `composite`;
- `source_unique_field`, `target_unique_field`: the field names for the chosen strategy;
- `unmapped_field_policy`: what to do with source fields no field rule covers: `ignore`, `store` (pass them through to the target), or `error` (refuse to transform);
- `enum_lookups_json`: a JSON object of named translation tables; `enum_lookup` field rules reference these tables.

The unique-key fields document how a record is matched, and the readiness check requires `source_unique_field` when the strategy is `source_field`. The engine itself does not run a separate match step: the REST connector loads each record with `POST {path}/upsert`, and the target system decides whether that is an insert or an update. Repeated delivery is prevented by the [idempotency key](#idempotency-key).

A mapping owns an ordered list of **field rules**. Each rule turns one source field into one target field with one operator:

| Operator | What it does | `transform_args` |
|---|---|---|
| `copy` | Pass the value through unchanged | none |
| `trim` | Strip surrounding whitespace from a string | none |
| `upper` / `lower` | Uppercase / lowercase a string | none |
| `constant` | Always emit the given literal | `{ "value": ... }` |
| `concat` | Join several source fields with a separator | `{ "parts": ["a","b"], "sep": " " }` |
| `coerce` | Cast to another type | `{ "type": "number" }` (or `string`, `boolean`, `date`) |
| `enum_lookup` | Translate via a table in `enum_lookups_json` | `{ "table": "status" }` (defaults to the source field name) |
| `json_path` | Read a value at a dotted path | `{ "path": "$.address.city" }` |

A field rule also carries `required` (error if the result is empty) and `default_if_empty` (a literal used when the value is null, undefined or an empty string). The operators live in `src/engine/transform.ts`; see [engine.md](./engine.md#the-transform-dsl). Field rules are managed through `/api/v1/mappings/:id/field-rules`; the web UI has no field-rule editor yet.

Mapping stable IDs are `MAP-01`, `MAP-02`, … per project.

[↑ Back to TOC](#table-of-contents)

## System of record (SoR)

For each shared entity (Customer, Order, Invoice, …) there is exactly one **System of Record** within a project: the system whose copy of that entity wins on conflict. The `system_of_record` table allows one active row per `(project_id, entity)`, enforced by a unique index on a generated `_active` column. The row also carries a `conflict_policy` (`source_wins` / `target_wins` / `last_write_wins` / `field_merge` / `manual_queue`), which is descriptive today.

The readiness check ties SoR to mappings: **every entity that appears in an active mapping must have an SoR entry**. If you map "Customer" but no system claims it, the project is blocked until you decide which system owns the truth.

[↑ Back to TOC](#table-of-contents)

## Flow

A **flow** is one integration pipeline. It bundles an ordered set of mappings (extract from source, transform, load to target) and an ordered set of connections (which network paths are used). It has a trigger:

- `schedule`: fires on `trigger_cron` (`@minutely`, `@hourly`, `@daily`, or `*/N * * * *`);
- `poll`: like `schedule`, but semantically "go look for new things"; it also uses `trigger_cron`;
- `webhook`: fires on a signed `POST /api/v1/webhooks/:projectId/:endpointId`, where the endpoint is the flow's `trigger_endpoint_id`;
- `on_demand`: fires only from "Run now" or the run API.

The scheduler fires `schedule` and `poll` flows in **DEV only**. Any flow can also be run on demand, in any environment the caller may use.

A flow names its two sides with `endpoint_a_id` (**Endpoint A**) and `endpoint_b_id` (**Endpoint B**), both optional, in the same project and different from each other. Its `direction` (`a_to_b`, `b_to_a`, `bidirectional`, shown as `A → B`, `B → A`, `A ↔ B`) says which way data moves between them. A flow also has `operation_types` (comma-separated: `create`, `read`, `update`, `delete`, `upsert`), `delete_propagation` (`none` / `soft` / `hard`), `expected_volume`, and `notes`. Stable IDs are `FLOW-01`, `FLOW-02`, … per project.

A flow can have **flow dependencies** (`flow_dependency` rows): "FLOW-02 should not start until FLOW-01 has succeeded". They are declarative only; the engine does not block on them.

The readiness check (rule `flow.ready`) requires every active flow to have at least 1 mapping, at least 1 connection, and trigger settings that match the trigger type: `trigger_cron` for `schedule`, and for `webhook` a `trigger_endpoint_id` whose endpoint has `idempotency_key_jsonpath` set, so re-delivered webhooks deduplicate. The same check runs again before every run.

Every active open question, assumption and risk needs an active Accountable RACI assignment (rules `raci.open_question.accountable.required`, `raci.assumption.accountable.required`, `raci.risk.accountable.required`). A missing one is an error that blocks the project status, in any project status, but it does not block flow runs.

[↑ Back to TOC](#table-of-contents)

## Job, flow run, record sync log, dead letter

A trigger (manual run, scheduler, webhook, or dead-letter reprocess) inserts a row into the **job queue** with `status='ready'`. The worker claims it with `SELECT ... FOR UPDATE SKIP LOCKED`, marks it `running`, opens a **flow_run**, and walks the steps, each recorded as a **flow_run_step**: `preflight`, `validate-config`, one `extract-transform-load:<mapping>` step per mapping, and `reconcile`. The run's `trigger_source` is one of `manual`, `schedule`, `webhook`, `reprocess`, `dependency`.

Per record:

- The engine computes the [idempotency key](#idempotency-key) and claims it in **record_sync_log** (one row per processed record, unique on the key). The row starts as `pending` and ends as `succeeded`, `failed` or `skipped`. A record whose key already succeeded is skipped, so re-running a flow does not reload it.
- A failure becomes a **dead_letter** row. Source and transform errors are non-retryable; load errors are retryable. Dead letters are unique per flow and key among open rows: the same record failing again bumps `attempt_count` on the existing row instead of adding a new one.
- **Reprocessing** a retryable dead letter queues a job with `trigger_source='reprocess'` that replays the stored payload with the same key. The dead letter's `attempt_count` and `reprocessed_run_id` are updated, and it is archived (closed) only when that reprocess run succeeds or skips the record. Reprocess is refused with 409 if the dead letter is already closed, not retryable, or already queued.

A **reconciliation_report** row is written at the end of each run, and an **outbox_event** (`flow.finished` or `flow.failed`) is written for downstream consumers. A **preflight_report** row is written only when preflight is called through the API (the "Preflight" button); the preflight step inside a run is recorded as its `flow_run_step`.

See [engine.md](./engine.md) for the full lifecycle and [data-model.md](./data-model.md) for the column-level reference.

[↑ Back to TOC](#table-of-contents)

## Cross-cutting rules

These rules apply to every entity.

[↑ Back to TOC](#table-of-contents)

### Archive-only lifecycle

There is **no `DELETE`** in IMP. "Delete" means setting `archived_at_UTC = UTC_TIMESTAMP(6)`. "Restore" sets it back to `NULL`. Almost every table has `created_at_UTC`, `updated_at_UTC` and `archived_at_UTC`.

Uniqueness is enforced *among active rows only*. For each column that must be unique, the schema defines a generated column suffixed `_active` that equals the source column while `archived_at_UTC IS NULL` and is `NULL` otherwise; the unique index is on that generated column. So you can archive a project named "ACME Sync" and create a new one with the same name.

PII is meant to be **redacted in place** via `redacted_at_UTC` on `app_user` and `person`: name, email and phone are overwritten with placeholders but the row stays, so foreign keys and audit history stay intact. The columns and the `redact` audit action exist; see [operations.md](./operations.md#pii-redaction) for how it is done today.

[↑ Back to TOC](#table-of-contents)

### Exactly-one-Accountable

The RACI matrix has a hard rule: at most one active Accountable per work item. It is enforced in the database with a generated column and a unique index:

```sql
is_accountable_active TINYINT GENERATED ALWAYS AS
  (CASE WHEN role = 'A' AND archived_at_UTC IS NULL THEN 1 ELSE NULL END) STORED,
UNIQUE KEY uk_raci_accountable_one (work_item_type, work_item_id, is_accountable_active)
```

A second active Accountable on the same work item raises a duplicate-key error, which `src/repo/withAudit.ts` turns into `409 uniqueness_violation`. Archive the current Accountable first, then add the new one. "Exactly one" is completed by the approval rule in [Project](#project): an approved project must have its Accountable.

[↑ Back to TOC](#table-of-contents)

### Stable IDs

Stable IDs are issued by `src/repo/ids.ts` from counters in `id_sequence` (`INSERT IGNORE`, then `SELECT ... FOR UPDATE`, then `UPDATE`), so concurrent creates never collide. They are always issued by the server; any stable ID in a create request is ignored.

| Entity | Pattern | Source |
|---|---|---|
| Project | `PROJ-NN` (global counter) | `issueProjectStableId` |
| System | `SYS-A` … `SYS-Z`, `SYS-AA`, … | `issueProjectScopedStableId('system')` |
| Endpoint | `<sys>.E<n>` (per-system local seq) | `issueEndpointLocalSeq` |
| Connection | `CONN-NN` | `issueProjectScopedStableId('connection')` |
| Mapping | `MAP-NN` | `issueProjectScopedStableId('mapping')` |
| Flow | `FLOW-NN` | `issueProjectScopedStableId('flow')` |
| Firewall rule | `FW-NN` | `issueProjectScopedStableId('firewall_rule')` |
| Functional req | `FR-NN` | `issueProjectScopedStableId('functional_req')` |
| Non-functional req | `NFR-NN` | `issueProjectScopedStableId('non_functional_req')` |
| Business rule | `BR-NN` | `issueProjectScopedStableId('business_rule')` |

[↑ Back to TOC](#table-of-contents)

### UTC time convention

Every date/time column ends in `_UTC` and holds UTC. The database session runs at `+00:00` and values are written with `UTC_TIMESTAMP()`. The API sends and receives them as ISO 8601 strings with a trailing `Z` (e.g. `2026-11-21T14:05:09Z`). The UI converts them to the viewer's local time and shows them as `yyyy-MM-dd HH:mm:ss` (e.g. `2026-11-21 16:05:09`).

For date/time input the UI has a `DateTimeInput` component (`src/web/components/DateTimeInput.tsx`): the date is typed as `yyyy-MM-dd`, and the time is picked from a dropdown with an hour grid (00 to 23), minutes in 5-minute steps and seconds in 5-second steps. Values are entered in local time and converted to UTC before saving. No other date format (`dd-mm-yyyy`, `mm-dd-yyyy`, 12-hour clock) is used anywhere in IMP.

[↑ Back to TOC](#table-of-contents)

### Secrets-by-name

The database only ever stores the *name* of an env var (`env_var_name = IMP_SYS_A_API_KEY`), never the value. Values live in the repo-local `.env` (gitignored) and reach the containers through the Quadlet units. At run time a single function in `src/engine/resolve.ts` reads the variable, and only if its name matches `^IMP_SYS_[A-Z0-9_]+$`. No API endpoint returns a secret value, and there is no table of secret values. See [operations.md](./operations.md#secrets).

[↑ Back to TOC](#table-of-contents)

### Idempotency key

For each record a flow processes, the engine computes the **idempotency key** (version 2, `src/engine/idempotency.ts`):

```text
"v2:" + sha256( JSON.stringify(["v2", flowId, environmentId, mappingId,
                                targetEndpointId, sourceSystemId, sourcePk, sourceVersion]) )
```

`sourceVersion` is `null` when the source has no version. A record without a primary key uses `#payload:<sha256 of the canonical payload>` as its `sourcePk`. Because the key includes the environment, mapping and target endpoint, the same source record is tracked separately per environment and per target.

The key is unique on `record_sync_log`: a later run that meets a key that already succeeded skips the record. On `dead_letter` the key is unique per flow among open rows. Reprocessing a dead letter reuses its key, so a record that has meanwhile succeeded is skipped rather than loaded twice. See [engine.md](./engine.md#idempotency).

[↑ Back to TOC](#table-of-contents)

### Audit and outbox

Every API write goes through `src/repo/withAudit.ts`. In one transaction it locks and reads the row's before state, runs the change, reads the after state, and writes an `audit_entry` row (`actor_user_id`, `actor_label`, `project_id`, `entity_type`, `entity_id`, `action`, `before_json`, `after_json`, `request_id`). Actions are `create`, `update`, `archive`, `restore`, `redact`, `run`, `reprocess`, `login` and `logout`. It can also write an `outbox_event` row in the same transaction.

If anything throws, the whole transaction rolls back, so there is never a change without its audit row. Database errors are mapped to clean API errors: a duplicate key becomes `409 uniqueness_violation`, and bad references, nulls, over-long or out-of-range values and bad JSON become `422` codes. The raw database message is logged, never returned.

The worker's outbox loop claims unpublished `outbox_event` rows, writes each to the log, and marks it published. There is no external fan-out (Slack, SSE, metrics) yet; the outbox is the hook for it. See [engine.md](./engine.md#outbox-loop).

[↑ Back to TOC](#table-of-contents)

## Glossary

- **Accountable**: the single person on the hook for a work item; at most one active per work item, enforced by the database.
- **Archive**: soft-delete by setting `archived_at_UTC`. There is no hard delete.
- **Central person**: a client or global person, kept in a people directory and added to projects through a membership (`project_person_member`). The opposite is an own project person.
- **Connection**: the network path between a source endpoint and a destination endpoint, with hosts, CIDRs, ports, protocol and direction.
- **Connector**: the engine adapter that talks to a system through one mechanism. `rest` and `webhook` are implemented; `soap`, `graphql`, `file_sftp`, `message_queue` and `db` are stubs. The interface is in `src/engine/types.ts`.
- **CONFIG**: the data layer (project, systems, endpoints, mappings, flows, RACI, …) that lives in MariaDB and is changed through the API and UI.
- **Credential location**: a pointer to where a secret lives. The engine reads the env var named in `env_var_name` (must match `IMP_SYS_*`).
- **Dead letter**: a record that failed in a run. One open row per flow and idempotency key; retryable ones can be reprocessed.
- **Endpoint**: one operation on one system (e.g. "GET /customers" on SYS-A). Stable ID format `SYS-X.E<n>`.
- **ENGINE**: the generic pipeline (dequeue, preflight, validate config, extract-transform-load per mapping, reconcile, outbox) that runs whatever CONFIG describes.
- **Environment**: DEV / TEST / STG / PROD. Each project has all four. Env-varying fields live in overlay tables.
- **Field rule**: one transformation step inside a mapping, with an operator (`copy`, `trim`, `enum_lookup`, …) and arguments.
- **Firewall rule**: a tracked ACL entry. It does not change the firewall; it records what is requested, open or verified.
- **Flow**: one integration pipeline with a trigger, an ordered list of mappings and an ordered list of connections.
- **Idempotency key**: `v2:` plus a SHA-256 over flow, environment, mapping, target endpoint, source system, source PK and source version. Unique on `record_sync_log`.
- **Job**: a queued unit of work. The worker claims it with `SELECT ... FOR UPDATE SKIP LOCKED`.
- **Mapping**: how an entity (Customer, Order, …) moves between two endpoints. Owns an ordered list of field rules.
- **Member**: a user with a project role (`editor` or `viewer`) in one project. Not the same as a person's *membership* (see Central person).
- **Outbox**: the table the engine writes events to instead of publishing directly. The worker's outbox loop logs and marks them published.
- **Overlay**: a row in an `*_env_overlay` table that overrides parent fields for one environment.
- **Path intermediary**: a network component (egress proxy, gateway, bastion, …) between source and destination on the wire.
- **People roles**: the list of roles a person can hold on a project (`project_person.role`): built-in roles, plus options added on the project's client, plus options added on the project. Not to be confused with access grants (client roles and project roles).
- **Preflight**: a read-only check that an environment is ready to run a flow: probes each connector (`GET {baseUrl}/health` for REST), lists connections, firewall rules, path intermediaries and people, and checks that credential env vars are present.
- **Project**: the top-level scope. Owns all entities. Stable ID `PROJ-NN`.
- **RACI**: Responsible / Accountable / Consulted / Informed.
- **Readiness check**: a static check over CONFIG that returns `ready` / `warnings` / `blocked`, plus per-flow readiness. Lives in `src/validate/readiness.ts`.
- **Reconciliation**: the post-load step that records counts for the run in `reconciliation_report`.
- **Record sync log**: one row per processed record, unique on `idempotency_key`; `pending`, then `succeeded`, `failed` or `skipped`.
- **Restore**: undo an archive by setting `archived_at_UTC` back to `NULL`.
- **SoR (System of Record)**: the canonical system for an entity. One active entry per `(project, entity)`.
- **Stable ID**: a human-friendly identifier issued by the server through `src/repo/ids.ts`. Used in the UI, API, audit log and fixtures.
- **System**: a participating application or service. Stable ID `SYS-A`, `SYS-B`, …
- **Trigger**: what causes a flow to run: `schedule`, `poll`, `webhook`, `on_demand`.
- **User**: someone who signs in to IMP, with a global role (`admin`, `editor`, `viewer`).
- **Webhook trigger**: an inbound `POST /api/v1/webhooks/:projectId/:endpointId`, signed with `x-imp-signature: sha256=<HMAC>`, that queues the flow bound to that endpoint and answers `202`.

[↑ Back to TOC](#table-of-contents)

## License

This documentation is part of IMP and is licensed under [CC BY-NC-SA 4.0](../LICENSE.md) (Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International). See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
