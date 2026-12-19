# Concepts

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This document describes the **mental model** of IMP: the entities, how they relate, and the cross-cutting rules that govern all of them. Read it once and the rest of the docs (the [user guide](./user-guide.md), the [data model reference](./data-model.md), the [architecture](./architecture.md)) should make sense without re-deriving the model each time.

## Table of Contents

- [Design, not execution](#design-not-execution)
- [Entity overview](#entity-overview)
- [Project](#project)
- [Users, roles and access](#users-roles-and-access)
- [Environment](#environment)
- [People and RACI](#people-and-raci)
- [System](#system)
- [Endpoint](#endpoint)
- [Connection](#connection)
- [Path intermediary](#path-intermediary)
- [Firewall rule](#firewall-rule)
- [Credential location](#credential-location)
- [Data mapping and field rule](#data-mapping-and-field-rule)
- [The transform DSL](#the-transform-dsl)
  - [Operators](#operators)
  - [How a rule is applied](#how-a-rule-is-applied)
  - [Enum lookup tables](#enum-lookup-tables)
  - [What a transform never does](#what-a-transform-never-does)
  - [Previewing a mapping](#previewing-a-mapping)
  - [Adding a new transform operator](#adding-a-new-transform-operator)
- [System of record (SoR)](#system-of-record-sor)
- [Flow](#flow)
- [The completeness check](#the-completeness-check)
  - [Project-level rules](#project-level-rules)
  - [Flow-level rules](#flow-level-rules)
  - [Status and report](#status-and-report)
- [Design export](#design-export)
- [Cross-cutting rules](#cross-cutting-rules)
  - [Archive-only lifecycle](#archive-only-lifecycle)
  - [Exactly-one-Accountable](#exactly-one-accountable)
  - [Stable IDs](#stable-ids)
  - [UTC time convention](#utc-time-convention)
  - [Secrets-by-name](#secrets-by-name)
  - [Audit](#audit)
- [Glossary](#glossary)
- [License](#license)

## Design, not execution

IMP is a standalone integration **design and documentation** platform. It captures how systems are to be integrated and keeps that design complete, reviewable and exportable. It does **not** run integrations.

- **What IMP is:** a database of design facts (project, environments, people, RACI, systems, endpoints, connections, mappings, flows, firewall rules, credential locations, requirements, risks, open questions) with a REST API and a web UI over it.
- **What IMP does with it:** [checks completeness](#the-completeness-check), [previews a mapping](#previewing-a-mapping) on a sample record, [exports the design](#design-export) as PDF, JSON or YAML, and records an audit trail.
- **What IMP never does:** call a designed system, move data, queue jobs, receive webhooks, keep run history, or read a secret. Fields like `trigger_cron`, `idempotency_key_jsonpath`, `version_jsonpath`, `webhook_secret_env_var`, `dead_letter_enabled` and the error-handling policy are **documentation** of how the real integration is meant to work.

[↑ Back to TOC](#table-of-contents)

## Entity overview

```mermaid
graph TD
  PROJECT["Project (PROJ-NN)"]
  ENV["Environment<br/>DEV / TEST / STG / PROD"]
  PERSON["User (person)"]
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
```

The rest of this document walks through each box.

[↑ Back to TOC](#table-of-contents)

## Project

A **project** is the unit of scope. One integration program is one project. It owns its systems, endpoints, mappings, flows, people, requirements, RACI, firewall rules, credential locations, and audit log. Projects are independent of each other: archiving one does not affect another.

Every project gets a stable, human-friendly ID at creation time: `PROJ-01`, `PROJ-02`, … from one global counter. Issuance is centralised in `src/repo/ids.ts`, so the same scheme is used everywhere (UI, API, audit, seed data).

When a project is created (`POST /api/v1/projects`, global role admin or editor), IMP also creates, in the same transaction:

- four **environments** (DEV, TEST, STG, PROD), in that order;
- one **error-handling policy** row with the default values (retry, backoff, partial-failure and dead-letter settings, alert threshold);
- a project grant for the creator with the project role `integration_manager`.

The error-handling policy is **documentation**: it records how the real integration should retry and what to do on partial failure. It can be read and edited through `/api/v1/projects/:projectId/error-handling`; nothing in IMP acts on it.

A project carries free-text scoping fields (`problem_statement`, `desired_outcome`, `scope`, `out_of_scope`) and a `status` (`draft` / `in_review` / `approved`). These are descriptive, with two rules around `approved`:

- A project cannot be *created* as `approved`; the API returns 422.
- Only the project's integration manager or an admin can approve a project. Granting a project role that includes the export permission also requires the integration manager (or an admin).
- Changing a project to `approved` requires an active Accountable on the project itself (a `raci_assignment` with `role='A'` and `work_item_type='project'`). Without one, the update is refused. The completeness check also reports `raci.project.accountable.required` for an approved project that lost its Accountable.

A project can be **locked** against design edits. An approved project is always locked; to change it, the integration manager or a platform admin moves its status back to `draft` or `in_review` (a status-only update; nothing else can change while it is approved). On top of that, the integration manager (or a client admin, who inherits the role) can set an `integration_manager` lock, and a platform admin can set an `admin` lock, which only an admin can remove. While locked, every create, update, link, unlink, archive or restore of the project's design data answers `409`. Reading, the completeness check, mapping previews, the design export and access management keep working, and an admin can still archive or restore the project. The lock is stored in `project.lock_level` / `locked_UTC` / `locked_by_user_id` / `lock_reason`, and the API reports the effective state as `lock_state` (`admin`, `integration_manager`, `approved` or `null`). See [Project locks](./api-reference.md#project-locks) in the API reference.

[↑ Back to TOC](#table-of-contents)

## Users, roles and access

**Users** (`app_user`) are the one table of humans in IMP: everybody who signs in, and everybody who is only named on a project. A user has one **application (global) role**:

| Global role | What it allows |
|---|---|
| `admin` | Everything, in every project. Archives and restores projects. Manages users, groups and settings. |
| `editor` | Create projects. Inside a project, still needs a grant. |
| `viewer` | Read-only, inside projects they have a grant for. |
| `none` | Shown as "Project access only": no application access, only the client and project grants (`role_assignment`) the user holds. |

**Login and passwords.** `login_enabled` is a separate per-user switch, off by default. With login off the user cannot sign in (the API answers a generic `401`), and turning it off ends the user's sessions. Every user has a password: one an admin enters (12 to 256 characters) or a random 50-character one generated and shown once. The user must change it at first sign-in. **Reset password** generates a new 50-character one. A user can be appointed integration manager whatever their role or login setting.

Inside a project, access comes from **grants** (`role_assignment`). A grant gives a user or a user group a role at **client** scope (all projects of a client) or at **project** scope (one project):

- Project roles: `integration_manager`, `editor`, `viewer`.
- Client roles: `client_admin`, `editor`, `viewer`. A client admin inherits the integration manager role on every project of the client.

Admins (and the internal system actor) count as integration managers everywhere. Everyone else needs an applying grant:

- **No grant**: the project and all its rows answer `404`, as if they did not exist. Project lists show only projects you can see.
- **Viewer**: can read everything in the project; any write answers `403`.
- **Editor**: can change the project's design data.
- **Integration manager**: also manages access, locks the project and manages the project's People roles. Each project has at most one active integration manager; any user can be appointed, and the appointment also adds them to the project's People list.

The design export is open to read-access members who are admins or hold the Product owner, Project manager or Integration developer role on the project (see [Design export](#design-export)).

The first admin user is created at startup from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` (see [operations.md](./operations.md#bootstrap-admin)).

[↑ Back to TOC](#table-of-contents)

## Environment

Each project has **DEV, TEST, STG, PROD** environments from creation. Many physical details of an integration vary between environments: a base URL points at a sandbox in DEV and a real host in PROD, a credential is read from a different env var, a firewall rule may be `requested` in DEV but `verified` in PROD.

To keep the design clean, env-varying fields live in dedicated **overlay tables** rather than being duplicated four times:

| Overlay table | Overrides | API | Used for |
|---|---|---|---|
| `endpoint_env_overlay` | `base_url` | `/api/v1/endpoints/:id/overlays` | documentation, completeness, export |
| `connection_env_overlay` | `source_host`, `source_ip`, `source_cidr`, `dest_host`, `dest_ip`, `dest_cidr`, `ports` | `/api/v1/connections/:id/overlays` | documentation, export |
| `credential_location_env_overlay` | `store_location`, `env_var_name` | none yet | documentation; `env_var_name` is checked for format |
| `firewall_rule_env_overlay` | `status`, `change_ref` | none yet | documentation |

When no overlay row exists, the base row's value is the value for every environment. The web UI has no overlay screens; overlays are set through the API.

Env-invariant fields (mapping rules, RACI, business rules, and so on) stay on the parent table. Mapping logic that is the same in DEV and PROD is not duplicated.

[↑ Back to TOC](#table-of-contents)

## People and RACI

There is **one table of humans**: `app_user`. A sponsor, a system SME, a firewall engineer, a security approver, a vendor support contact and a platform admin are all users. They differ only in **access**: the application role, whether login is on, and the client and project grants they hold. There is no separate "person" or contact record.

Each user carries `email` (required, unique among active users), `display_name`, `phone`, `org` (defaults to the project's client when the user is created on a project's People tab, otherwise to the platform owner company), `department`, `notes`, and any number of **channels** (`user_channel`): a type from a fixed list (Slack, Microsoft Teams, Google Chat, Mattermost, Discord, WhatsApp, Signal, Telegram, SMS, other), a handle and one primary. The fixed type list is the hook for future channel integrations.

A project's **People list** is `project_member(project_id, user_id)`. Adding someone by an email that already belongs to a user reuses that user. A new person added on a project becomes a user with application role `none` ("Project access only") and login off, with a generated password nobody sees. Being on the People list is separate from access: a member may have no grant at all.

Who can edit contact details: platform admins edit any user (Admin > Users). The project's integration manager edits the contact details of members who have role `none` and login off; a member who can sign in or has application access is edited by an admin only.

```mermaid
erDiagram
  app_user ||--o{ user_channel : "has channels"
  app_user ||--o{ project_member : "on People list"
  project ||--o{ project_member : "People list"
  app_user ||--o{ project_user_role : "holds role"
  project ||--o{ project_user_role : "in project"
  project_role_option }o..o{ project_user_role : "role code"
  app_user ||--o{ system_user_link : "responsible for"
  system ||--o{ system_user_link : "people"
  app_user ||--o{ connection_user_link : "responsible for"
  connection ||--o{ connection_user_link : "people"
  app_user ||--o{ raci_assignment : "R / A / C / I"
  app_user ||--o{ role_assignment : "access grant"
  client |o--o{ role_assignment : "client scope"
  project |o--o{ role_assignment : "project scope"
```

The link tables are `project_user_role` (a user's role in the project), `system_user_link` (per-system manager, SME or backup SME), `connection_user_link` (firewall engineer, security approver, source/destination SME) and `raci_assignment`. Every one of them points at a user, and the API accepts a `userId` only for a user on the project's People list (otherwise `422`). Removing a member keeps the links made earlier as history, but no new link can point at a former member.

The schema has a `redacted_at_UTC` column on `app_user` for in-place PII redaction (see [Archive-only lifecycle](#archive-only-lifecycle)). There is no redaction API route yet; see [operations.md](./operations.md#pii-redaction).

A **RACI assignment** ties one user to one work item with one role:

- **R**: Responsible. Does the work.
- **A**: Accountable. Signs off. **At most one active A per work item**, enforced by the database (see [Exactly-one-Accountable](#exactly-one-accountable)).
- **C**: Consulted. Two-way conversation expected.
- **I**: Informed. One-way notification expected.

The `work_item_type` names what the work item is (`project`, `flow`, `system`, `connection`, `mapping`, `open_question`, `assumption`, `risk`, …) and `work_item_id` points at it. This lets you say "Ada is Accountable on the program", "Bob is Accountable on FLOW-01", and "Cara is Responsible for FLOW-01", all as separate rows. The same person can hold a role on a work item only once while active. RACI is managed in the web UI (a RACI card on the project Overview and on each flow, **Manage RACI** on systems and connections, and a read-only matrix on the RACI tab; see the [user guide](./user-guide.md#413-raci-assignments)) and through `/api/v1/projects/:projectId/raci`.

Those link tables say *who handles this thing*, while `raci_assignment` says *who is on the hook for this work item*.

A user's role in the project (`project_user_role.role`) is not free text. It must come from the project's **People roles** list, which is built from three layers:

```mermaid
flowchart LR
  B["Built-in roles<br/>(PROJECT_USER_ROLE)"] --> E["Effective People roles<br/>for the project"]
  C["Client options<br/>(project_role_option, scope client)"] --> E
  P["Project options<br/>(project_role_option, scope project)"] --> E
  E --> R["project_user_role.role"]
```

The built-ins (sponsor, delivery manager, project manager, business analyst, solution architect, lead engineer, integration developer, system SME, firewall engineer, security approver, tester, product owner) are always there. A client admin can add options for every project of the client, and the integration manager can add options for one project. Layers only add: nobody can hide a built-in or an inherited option, and a project can't redefine a code it already inherits. Archiving an option takes it out of the picker but keeps the people who already hold it, and legacy values from before the list existed still display. The project's own options are design data, so they are frozen while the project is locked; client options are not tied to a project lock. See [`project_role_option`](./data-model.md#project_role_option) and the [API reference](./api-reference.md#people-and-raci).

[↑ Back to TOC](#table-of-contents)

## System

A **system** is a stand-alone application or service that takes part in an integration: ACME CRM, ACME Billing, an in-house data warehouse, an external payment gateway. Systems carry the metadata you would capture in a discovery document: `vendor`, `product`, `version`, `hosting` (saas / on_prem / private_cloud / hybrid), `auth_method` (api_key / oauth2 / basic / mtls / saml / token / none), `base_url`, `api_doc_url`, `rate_limit_notes`, `sandbox_available`, and `notes`.

Which entities a system is the System of Record for is not typed on the system. It follows from the [SoR entries](#system-of-record-sor) that point at it, and the UI's system form shows that list read-only. (A legacy free-text `sor_for` column still exists in the API but the UI no longer edits it.)

Each system has a stable ID per project: the first system is `SYS-A`, then `SYS-B`, …, `SYS-Z`, `SYS-AA`, `SYS-AB` (bijective base-26), issued by `issueProjectScopedStableId` in `src/repo/ids.ts`.

A system has a `role`: `source`, `target`, or `both`. It documents intent; a mapping's source and target endpoints say what is read and what is written. The completeness check requires **at least 2 active systems per project**, and warns when a system has no `base_url` or no `auth_method`.

[↑ Back to TOC](#table-of-contents)

## Endpoint

An **endpoint** is one operation on one system: "List customers" on the CRM, "Upsert customer" on Billing, "Receive order webhook". Endpoints carry the protocol details:

- `mechanism`: rest / soap / graphql / webhook / file_sftp / message_queue / db;
- `operation` (GET/POST/PUT/DELETE/SUBSCRIBE/PUBLISH/QUERY), `path_or_resource`, `auth_method_override`, `rate_limit_notes`;
- `pagination_model` (none / offset / cursor / token / link_header), `delta_supported`, `delta_field` (e.g. `updated_at`);
- `idempotency_key_jsonpath`: for inbound webhook endpoints, a JSON path that says where the record's key sits in the incoming payload (documentation of how the real receiver deduplicates);
- `version_jsonpath`: for inbound webhook endpoints, an optional JSON path to the record's version;
- `webhook_secret_env_var`: for inbound webhook endpoints, the name of the env var that holds the signing secret on the real receiver (API only; IMP never reads it).

A webhook endpoint can be a mapping *source* but never a mapping *target*. The base URL comes from the parent system, and can be overridden per environment in `endpoint_env_overlay`.

Endpoint stable IDs are **dotted**: `<system stable id>.E<local seq>`. The first endpoint on SYS-A is `SYS-A.E1`, the second is `SYS-A.E2`. The local sequence is per system (`endpoint.local_seq`, issued by `issueEndpointLocalSeq` in `src/repo/ids.ts`), and the dotted ID is a generated column.

The completeness check requires **each active system to have at least 1 active endpoint**; otherwise the system cannot take part in a flow.

[↑ Back to TOC](#table-of-contents)

## Connection

A **connection** is the network reality between two endpoints: a source endpoint at one system reaches a destination endpoint at another. It captures `source_host` / `source_ip` / `source_cidr`, `dest_host` / `dest_ip` / `dest_cidr`, `ports` (CSV), `protocol` (tcp / udp / http / https / grpc / amqp / sftp / custom), `direction` (outbound / inbound), and free-text `notes`. Per-environment hosts, IPs and ports live in `connection_env_overlay`. Each system also records its own `hostname` and `ip_address`; the connection form prefills empty host/IP fields from the systems of the chosen endpoints.

A connection is what goes through firewalls, what egresses through a proxy, and what carries credentials. Firewall rules link to connections (and to flows that use them) via `firewall_rule_connection` and `firewall_rule_flow`. Credential locations link to a connection, to an endpoint, or to both, to document "which env var holds the API key for this endpoint on this connection".

Connections get stable IDs `CONN-01`, `CONN-02`, … per project.

The completeness check enforces that a connection's source and destination endpoints are both **active** (not archived). An archived endpoint with an active connection pointing at it is an error.

[↑ Back to TOC](#table-of-contents)

## Path intermediary

A **path intermediary** sits *between* the source and destination on the wire: an egress proxy, an API gateway, a load balancer, a VPN concentrator, an ingress controller, a NAT, a bastion, a service mesh. It has no endpoint of its own; it is infrastructure the traffic passes through.

Path intermediaries are first-class so that the design can say "traffic for CONN-01 goes via edge-proxy.acme.test". Each intermediary is attached to specific connections, flows, or endpoints via `path_intermediary_target` (through the API; the UI edits the intermediary itself but not its targets).

[↑ Back to TOC](#table-of-contents)

## Firewall rule

A **firewall rule** is an ACL entry on a network device. IMP does not manage the firewall; it tracks what was requested, what is open, and what is verified, so the team can see at a glance whether a flow is blocked by an outstanding change. Rules capture `source_host` / `source_cidr`, `dest_host` / `dest_cidr`, `ports`, `protocol`, `device`, `change_ref` (ticket reference), and `status` (`requested` / `open` / `verified`).

A rule is linked to one or more connections via `firewall_rule_connection`, and optionally to flows via `firewall_rule_flow`. The completeness check warns when a connection used by a flow has no verified rule. Firewall rules get stable IDs `FW-01`, `FW-02`, … per project.

[↑ Back to TOC](#table-of-contents)

## Credential location

A **credential location** describes **where a secret lives**, not what its value is. The database stores the `secret_type` (`api_key`, `oauth2_client`, `basic`, `shared_secret`, …), a descriptive `store_location` (e.g. `env:IMP_SYS_A_API_KEY`), the `env_var_name`, the `rotation_cadence`, an optional `expires_at_UTC`, and `notes`. It never stores the value, and IMP never reads the variable. It is a note for the people who build and run the real integration.

A credential location is attached to a connection, an endpoint, or both. When the completeness check looks for the credential of an endpoint on a flow's connection, it picks the most specific match:

1. a row for that connection **and** that endpoint;
2. else a row for that endpoint with no connection;
3. else a row for that connection with no endpoint.

Only names matching `^IMP_SYS_[A-Z0-9_]+$` are accepted as `env_var_name`: the API rejects other names with 422, and the completeness check reports a malformed name (including in a per-environment overlay) as an error. The `store_location` text is descriptive only and is not checked.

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

The unique-key fields document how a record is matched, and the completeness check requires `source_unique_field` when the strategy is `source_field`.

A mapping owns an ordered list of **field rules**. Each rule turns one source field into one target field with one operator (see [the transform DSL](#the-transform-dsl)). A field rule also carries `required` (error if the result is empty) and `default_if_empty` (a literal used when the value is null, undefined or an empty string). Field rules are managed through `/api/v1/mappings/:id/field-rules`.

Mapping stable IDs are `MAP-01`, `MAP-02`, … per project.

[↑ Back to TOC](#table-of-contents)

## The transform DSL

The field rules of a mapping form a small, declarative transform language. It lives in `src/mapping/transform.ts`: pure code with no database or server imports, shared by the API and the web app. `src/mapping/load.ts` (`buildTransformForMapping`) compiles a mapping and its active field rules. IMP uses the DSL for exactly one thing: [previewing a mapping](#previewing-a-mapping) on a sample record, so the designer can see what a mapping does.

[↑ Back to TOC](#table-of-contents)

### Operators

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

An operator name that isn't in this list passes the value through unchanged and adds a warning to the result.

[↑ Back to TOC](#table-of-contents)

### How a rule is applied

Rules run in `ordinal` order. For each rule:

1. Read `source_field` from the record (`*` means the whole record).
2. If the value is null, undefined or an empty string, apply `default_if_empty`.
3. Apply the operator.
4. If the rule is `required` and the result is empty, record an error.
5. Assign the result to `target_field`.

Source fields that no rule covers are handled by the mapping's `unmapped_field_policy` (`ignore`, `store` or `error`).

[↑ Back to TOC](#table-of-contents)

### Enum lookup tables

`enum_lookups_json` is a JSON object of translation tables, keyed by table name:

```json
{
  "status": { "A": "active", "I": "inactive" },
  "country": { "ZA": "South Africa", "NL": "Netherlands" }
}
```

An `enum_lookup` rule with `{ "table": "status" }` replaces `A` with `active`. If no table name is given, the table named after the source field is used.

[↑ Back to TOC](#table-of-contents)

### What a transform never does

A transform is pure data in, data out:

- No network, no file access, no `eval`.
- The keys `__proto__`, `constructor` and `prototype` are forbidden in paths and as target fields, and only a record's own properties are read, so a crafted sample can't reach into the prototype chain.
- A bad rule (unknown table, bad coercion, missing required value) produces an error entry for that rule, never an exception that escapes.

[↑ Back to TOC](#table-of-contents)

### Previewing a mapping

`POST /api/v1/mappings/:id/preview` takes `{ "record": { ... } }` and runs the mapping's rules over it:

- Success: `{ "ok": true, "out": { ... }, "warnings": [ ... ] }`.
- Rule errors: `{ "ok": false, "errors": [ ... ], "warnings": [ ... ] }`.

The preview is read-only: it writes nothing and no audit row, so it also works on a locked project. It needs read access to the project, and the record is capped at 64 KiB. Nothing is sent to any system.

[↑ Back to TOC](#table-of-contents)

### Adding a new transform operator

1. Add the name to `KNOWN_TRANSFORMS` in `src/mapping/transform.ts`. The web app imports this list, so the field-rule form offers it automatically.
2. Add a case to the `transformValue` switch in the same file. Throw `RuleError` with a clear message on bad input.
3. Add tests to `tests/transform.test.ts` (the operator itself) and `tests/mapping-preview.test.ts` (through the preview route).
4. Document the operator in the [operators table](#operators).

[↑ Back to TOC](#table-of-contents)

## System of record (SoR)

For each shared entity (Customer, Order, Invoice, …) there is exactly one **System of Record** within a project: the system whose copy of that entity wins on conflict. The `system_of_record` table allows one active row per `(project_id, entity)`, enforced by a partial unique index on `lower(entity)`. The row also carries a `conflict_policy` (`source_wins` / `target_wins` / `last_write_wins` / `field_merge` / `manual_queue`), which documents the intended behaviour.

The completeness check ties SoR to mappings: **every entity that appears in an active mapping must have an SoR entry** (rule `sor.entity.required`). If you map "Customer" but no system claims it, the project reports an error until you decide which system owns the truth.

[↑ Back to TOC](#table-of-contents)

## Flow

A **flow** is one integration pipeline as designed. It bundles an ordered set of mappings (read from source, transform, write to target) and an ordered set of connections (which network paths are used). It has a trigger, which documents how the real integration is started:

- `schedule`: fires on `trigger_cron` (`@minutely`, `@hourly`, `@daily`, or `*/N * * * *`);
- `poll`: like `schedule`, but semantically "go look for new things"; it also uses `trigger_cron`;
- `webhook`: fires when the system calls the endpoint named by `trigger_endpoint_id`;
- `on_demand`: started by a person or another process.

A flow names its two sides with `endpoint_a_id` (**Endpoint A**) and `endpoint_b_id` (**Endpoint B**), both optional, in the same project and different from each other. Its `direction` (`a_to_b`, `b_to_a`, `bidirectional`, shown as `A → B`, `B → A`, `A ↔ B`) says which way data moves between them. A flow also has `operation_types` (comma-separated: `create`, `read`, `update`, `delete`, `upsert`), `delete_propagation` (`none` / `soft` / `hard`), `expected_volume`, and `notes`. Stable IDs are `FLOW-01`, `FLOW-02`, … per project.

A flow can have **flow dependencies** (`flow_dependency` rows): "FLOW-02 should not start until FLOW-01 has succeeded". They are declarative documentation.

Every active flow is judged by the [completeness check](#flow-level-rules): it is **complete** when it has no blocking finding (rule `flow.complete` and the flow rules below).

[↑ Back to TOC](#table-of-contents)

## The completeness check

The completeness check answers one question about a project: *is the design finished enough to hand over?* It is a static, read-only analysis of the active design rows. It never calls a designed system, never resolves a secret and never reads `process.env`. It lives in `src/validate/completeness.ts`; `POST /api/v1/projects/:projectId/completeness` runs it for any member with read access, and the web UI shows it on the **Completeness** tab (`/projects/:id/completeness`).

Every finding has a `rule` code, a severity (`error` or `warning`), a message and the entity it points at.

[↑ Back to TOC](#table-of-contents)

### Project-level rules

| Rule | Severity | Meaning |
|---|---|---|
| `project.systems.min2` | error | The project needs at least 2 active systems |
| `system.base_url.recommended` | warning | A system has no `base_url` |
| `system.auth_method.recommended` | warning | A system has no `auth_method` |
| `system.endpoints.min1` | error | An active system has no active endpoint |
| `connection.source_endpoint.active` | error | A connection's source endpoint is archived or missing |
| `connection.dest_endpoint.active` | error | A connection's destination endpoint is archived or missing |
| `mapping.unique_key.source_field.required` | error | Strategy `source_field` without `source_unique_field` |
| `sor.entity.required` | error | A mapped entity has no System of Record entry |
| `raci.project.accountable.required` | error | An approved project has no active Accountable |
| `raci.open_question.accountable.required` | error | An open question has no active Accountable |
| `raci.assumption.accountable.required` | error | An assumption has no active Accountable |
| `raci.risk.accountable.required` | error | A risk has no active Accountable |

[↑ Back to TOC](#table-of-contents)

### Flow-level rules

| Rule | Severity | Meaning |
|---|---|---|
| `flow.complete` | error | The flow has at least 1 mapping and 1 connection, and trigger settings that match its type: `trigger_cron` for `schedule`/`poll`; for `webhook` a `trigger_endpoint_id` whose endpoint has `idempotency_key_jsonpath` |
| `flow.mapping.target.webhook` | error | A mapping of the flow targets a webhook endpoint |
| `flow.credentials.documented` | error / warning | See below |
| `flow.firewall.verified` | warning | A connection of the flow has no firewall rule, or none with status `verified` (rules linked through the connection or the flow count) |
| `flow.raci.accountable` | warning | The flow has no active Accountable |

`flow.credentials.documented` works per endpoint:

- It looks at the source and target endpoint of each mapping, and at the endpoints of the flow's connections. An endpoint whose effective authentication (the endpoint override, else the system's) is `none` needs nothing, and a webhook source is exempt.
- Otherwise an active credential location must exist, found in the order connection+endpoint, endpoint only, connection only. A missing credential location is a **warning**; the flow still counts as complete.
- The `env_var_name` (and each of its overlays) must match `^IMP_SYS_[A-Z0-9_]+$`; otherwise it is an error. `store_location` is not checked.

[↑ Back to TOC](#table-of-contents)

### Status and report

Errors make the project `incomplete`, warnings alone make it `warnings`, and no findings make it `complete`. The report has this shape:

```json
{
  "projectId": 1,
  "status": "warnings",
  "findings": [ { "rule": "flow.firewall.verified", "severity": "warning", "message": "..." } ],
  "counts": { "errors": 0, "warnings": 1 },
  "flows": [ { "flowId": 3, "flowStableId": "FLOW-01", "complete": true, "reasons": [] } ]
}
```

A flow is `complete` when none of its rules reports an error; `reasons` lists the codes that stop it. Missing Accountables on open questions, assumptions and risks are project errors and apply in any project status.

[↑ Back to TOC](#table-of-contents)

## Design export

The finished design can be taken out of IMP as a document. All three formats are built from the current, active records of one project:

| Route | Format |
|---|---|
| `GET /api/v1/projects/:projectId/export.pdf` | A paginated PDF design document |
| `GET /api/v1/projects/:projectId/export.json` | Structured JSON |
| `GET /api/v1/projects/:projectId/export.yaml` | The same model as YAML |

The export is restricted to **admins** and to project members who hold the **Product owner**, **Project manager** or **Integration developer** role on the project (and have read access). Others get `403`.

The JSON and YAML model (`src/api/export/serialize.ts`, `formatVersion` 1) is built for handover and diffing:

- **No numeric database ids.** References use stable IDs (`SYS-A`, `SYS-A.E1`, `CONN-01`, `MAP-01`, `FLOW-01`, …), environments are referenced by code and people by a unique `ref`.
- Children are nested under their parent, and keys and rows have a fixed order, so two exports of the same design are identical and two versions diff cleanly.
- Timestamps are ISO 8601 UTC with `Z`. Archived records are left out. No secret values exist to export.

[↑ Back to TOC](#table-of-contents)

## Cross-cutting rules

These rules apply to every entity.

[↑ Back to TOC](#table-of-contents)

### Archive-only lifecycle

There is **no `DELETE`** in IMP's API. "Delete" means setting `archived_at_UTC = now()`. "Restore" sets it back to `NULL`. Almost every table has `created_at_UTC`, `updated_at_UTC` and `archived_at_UTC`.

Uniqueness is enforced *among active rows only*, with **partial unique indexes** (`CREATE UNIQUE INDEX ... WHERE archived_at_UTC IS NULL`), using `lower(column)` for case-insensitive keys. So you can archive a project named "ACME Sync" and create a new one with the same name.

PII is meant to be **redacted in place** via `redacted_at_UTC` on `app_user`: name, email and phone are overwritten with placeholders but the row stays, so foreign keys and audit history stay intact. The columns and the `redact` audit action exist; see [operations.md](./operations.md#pii-redaction) for how it is done today.

[↑ Back to TOC](#table-of-contents)

### Exactly-one-Accountable

The RACI matrix has a hard rule: at most one active Accountable per work item. It is enforced in the database with a partial unique index:

```sql
CREATE UNIQUE INDEX uk_raci_accountable_one
  ON raci_assignment (work_item_type, work_item_id)
  WHERE role = 'A' AND archived_at_UTC IS NULL;
```

A second active Accountable on the same work item raises a unique violation (SQLSTATE `23505`), which `src/repo/withAudit.ts` turns into `409 uniqueness_violation`. Archive the current Accountable first, then add the new one. "Exactly one" is completed by the approval rule in [Project](#project): an approved project must have its Accountable.

[↑ Back to TOC](#table-of-contents)

### Stable IDs

Stable IDs are issued by `src/repo/ids.ts` from counters in `id_sequence` (`INSERT ... ON CONFLICT DO NOTHING`, then `SELECT ... FOR UPDATE`, then `UPDATE`), so concurrent creates never collide. They are always issued by the server; any stable ID in a create request is ignored.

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

Every date/time column ends in `_UTC`, is a `timestamptz` and holds UTC. The database runs with `timezone=UTC` and values are written with `now()`. PostgreSQL folds the unquoted column names to lower case (`created_at_utc`); the data client renames them back to `_UTC` in query results, so the API and audit JSON keep the documented names. The API sends and receives values as ISO 8601 strings with a trailing `Z` (e.g. `2026-11-21T14:05:09Z`). The UI converts them to the viewer's local time and shows them as `yyyy-MM-dd HH:mm:ss` (e.g. `2026-11-21 16:05:09`).

For date/time input the UI has a `DateTimeInput` component (`src/web/components/DateTimeInput.tsx`): the date is typed as `yyyy-MM-dd`, and the time is picked from a dropdown with an hour grid (00 to 23), minutes in 5-minute steps and seconds in 5-second steps. Values are entered in local time and converted to UTC before saving. No other date format (`dd-mm-yyyy`, `mm-dd-yyyy`, 12-hour clock) is used anywhere in IMP.

[↑ Back to TOC](#table-of-contents)

### Secrets-by-name

The database only ever stores the *name* of an env var (`env_var_name = IMP_SYS_A_API_KEY`), never the value. The name is documentation: it tells the team that builds the real integration where the secret is expected. IMP itself never reads the variable. No API endpoint returns a secret value, and there is no table of secret values. IMP's own secrets (database password, session secret, bootstrap admin password) live in the repo-local `.env` (gitignored) and reach the containers through the Quadlet units. See [operations.md](./operations.md#secrets).

[↑ Back to TOC](#table-of-contents)

### Audit

Every API write goes through `src/repo/withAudit.ts`. In one transaction it locks and reads the row's before state, runs the change, reads the after state, and writes an `audit_entry` row (`actor_user_id`, `actor_label`, `project_id`, `entity_type`, `entity_id`, `action`, `before_json`, `after_json`, `request_id`). Actions are `create`, `update`, `archive`, `restore`, `redact`, `login`, `logout`, `password_reset`, `lock` and `unlock`.

If anything throws, the whole transaction rolls back, so there is never a change without its audit row. Database errors are mapped to clean API errors: a duplicate key becomes `409 uniqueness_violation`, and bad references, nulls, over-long or out-of-range values and bad JSON become `422` codes. The raw database message is logged, never returned. `audit_entry` has no foreign keys, so audit rows outlive the records they describe.

[↑ Back to TOC](#table-of-contents)

## Glossary

- **Accountable**: the single person on the hook for a work item; at most one active per work item, enforced by the database.
- **Archive**: soft-delete by setting `archived_at_UTC`. There is no hard delete.
- **People list**: the users on a project (`project_member`). Every per-project link (project role, RACI, system or connection people) points at a user on this list.
- **Completeness check**: a static, read-only check over the design that returns `complete` / `warnings` / `incomplete`, plus per-flow completeness. Lives in `src/validate/completeness.ts`.
- **Connection**: the network path between a source endpoint and a destination endpoint, with hosts, CIDRs, ports, protocol and direction.
- **Credential location**: a pointer to where a secret lives. The `env_var_name` (must match `IMP_SYS_*`) is documentation; IMP never reads it.
- **Design export**: the PDF, JSON or YAML document built from a project's active design records.
- **Endpoint**: one operation on one system (e.g. "GET /customers" on SYS-A). Stable ID format `SYS-X.E<n>`.
- **Environment**: DEV / TEST / STG / PROD. Each project has all four. Env-varying fields live in overlay tables.
- **Field rule**: one transformation step inside a mapping, with an operator (`copy`, `trim`, `enum_lookup`, …) and arguments.
- **Firewall rule**: a tracked ACL entry. It does not change the firewall; it records what is requested, open or verified.
- **Flow**: one designed integration pipeline with a trigger, an ordered list of mappings and an ordered list of connections.
- **Grant**: a `role_assignment` giving a user or group a role on a client or a project.
- **Mapping**: how an entity (Customer, Order, …) moves between two endpoints. Owns an ordered list of field rules.
- **Mapping preview**: running a mapping's field rules over a sample record to see the result. Read-only; nothing is sent anywhere.
- **Overlay**: a row in an `*_env_overlay` table that overrides parent fields for one environment.
- **Path intermediary**: a network component (egress proxy, gateway, bastion, …) between source and destination on the wire.
- **People roles**: the list of roles a person can hold on a project (`project_user_role.role`): built-in roles, plus options added on the project's client, plus options added on the project. Not to be confused with access grants (client roles and project roles).
- **Project**: the top-level scope. Owns all entities. Stable ID `PROJ-NN`.
- **RACI**: Responsible / Accountable / Consulted / Informed.
- **Restore**: undo an archive by setting `archived_at_UTC` back to `NULL`.
- **SoR (System of Record)**: the canonical system for an entity. One active entry per `(project, entity)`.
- **Stable ID**: a human-friendly identifier issued by the server through `src/repo/ids.ts`. Used in the UI, API, audit log and exports.
- **System**: a participating application or service. Stable ID `SYS-A`, `SYS-B`, …
- **Trigger**: how a flow is documented to start: `schedule`, `poll`, `webhook`, `on_demand`.
- **User**: someone who signs in to IMP, with a global role (`admin`, `editor`, `viewer`).

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
