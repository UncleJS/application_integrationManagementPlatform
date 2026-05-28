# Concepts

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

This document describes the **mental model** of IMP — the entities, how they relate, and the cross-cutting rules that govern all of them. Read this once and the rest of the docs (the user guide, the data model reference, the engine guide) should make sense without re-deriving the model each time.

## Table of Contents

- [The two layers](#the-two-layers)
- [Entity overview](#entity-overview)
- [Project](#project)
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
- [Glossary](#glossary)
- [License](#license)

## The two layers

IMP keeps a clean split between two layers, and you can read every other doc through this lens:

- **CONFIG** — every entity in the data model. Project, environment, person, system, endpoint, connection, mapping, field rule, flow, firewall rule, credential location, RACI assignment, requirements, business rules. All of it lives in MariaDB. The web UI is a CRUD over this layer. The API is a REST surface over this layer.
- **ENGINE** — one generic pipeline: dequeue a job, run preflight, then for each mapping do extract → transform → match → load, and finish with reconcile + outbox. The engine reads the CONFIG to know *what* to do. There is no per-project code path.

The contract between the two layers is: if a project's CONFIG passes readiness validation, the ENGINE can run any of its flows without any project-specific changes.

[↑ Back to top](#table-of-contents)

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
  CRED["Credential location<br/>env:VAR_NAME"]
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

[↑ Back to top](#table-of-contents)

## Project

A **project** is the unit of scope. One integration program = one project. It owns its own systems, endpoints, mappings, flows, people, requirements, RACI, firewall rules, credential locations, and audit log. Projects are independent of each other: archiving one does not affect another.

Every project gets a stable, human-friendly ID at creation time: `PROJ-01`, `PROJ-02`, … Issuance is centralised in `src/repo/ids.ts` so the same scheme is used everywhere (UI, API, audit, seed data).

When a project is created, IMP also creates:

- four **environments** (DEV, TEST, STG, PROD) with ordinals 1–4, and
- one **error-handling policy** row scoped to the project, with sensible defaults (retry_max=5, retry_backoff=exponential, partial_failure=continue, dead_letter_enabled=1).

A project carries free-text scoping fields — `problem_statement`, `desired_outcome`, `scope`, `out_of_scope`, `status` (draft / in_review / approved). These are descriptive, not enforced, except for one rule: **an `approved` project must have an Accountable person on the project itself** (a `raci_assignment` with `role='A'` and `work_item_type='project'`). The readiness check flags this.

[↑ Back to top](#table-of-contents)

## Environment

Each project has **DEV, TEST, STG, PROD** environments at creation. Almost every "physical" detail of an integration varies between environments — a base URL points at a sandbox in DEV and a real host in PROD, a credential is read from a different env var, a firewall rule may be `requested` in DEV but `verified` in PROD.

To keep CONFIG clean, env-varying fields live in dedicated **overlay tables** rather than being duplicated four times:

- `endpoint_env_overlay` — per-endpoint, per-env `base_url`
- `connection_env_overlay` — per-connection, per-env `source_host` / `dest_host` / `ports` / etc.
- `credential_location_env_overlay` — per-credential, per-env `store_location` / `env_var_name`
- `firewall_rule_env_overlay` — per-rule, per-env `status` / `change_ref` / `notes`

All resolution flows through `src/engine/resolve.ts`, so there is no scattered "if env, look up overlay" code throughout the engine. The same function handles "no overlay row exists" by returning the base row.

Env-invariant fields (mapping rules, RACI, business rules, etc.) stay on the parent table. Mapping logic that's the same in DEV and PROD doesn't need to be duplicated.

[↑ Back to top](#table-of-contents)

## Person and RACI

A **person** is somebody involved with the project — a sponsor, a system SME, a firewall engineer, a security approver, a vendor support contact. People are project-scoped (a person row belongs to one project). They carry `full_name`, `email`, `phone`, `channel` (Slack/Teams), `org`, `department`, and `notes`. PII is redacted in-place via `redacted_at_UTC` — see [Archive-only lifecycle](#archive-only-lifecycle) below.

A **RACI assignment** ties one person to one work item with one role:

- **R** — Responsible. Does the work.
- **A** — Accountable. Signs off. **There is exactly one A per work item**, enforced at the DB level (see [Exactly-one-Accountable](#exactly-one-accountable) below).
- **C** — Consulted. Two-way conversation expected.
- **I** — Informed. One-way notification expected.

The `work_item_type` can be `project`, `system`, `connection`, `flow`, `mapping`, `requirement`, etc. — anything that has a work item ID to point at. This lets you say "Ada is Accountable on the program", "Bob is Accountable on FLOW-01", and "Cara is Responsible for the CRM-side technical work on FLOW-01" — all as discrete rows.

People can also be attached to specific entities through separate junction tables — `system_person` (per-system SME / API contact / data steward / etc.) and `connection_person` (firewall engineer, security approver, source/destination SME). Those are about *who handles this thing*, while `raci_assignment` is about *who is on the hook for this work item*.

[↑ Back to top](#table-of-contents)

## System

A **system** is a stand-alone application or service that participates in an integration. ACME CRM, ACME Billing, the in-house data warehouse, an external payment gateway. Systems carry the kind of metadata you'd capture in a discovery doc: `vendor`, `product`, `version`, `hosting` (saas / on_prem / private_cloud / hybrid), `auth_method` (api_key / oauth2 / basic / mtls / saml / token / none), `base_url`, `api_doc_url`, `rate_limit_notes`, `sandbox_available`, `sor_for` (which entities this system is the System of Record for, as free text), `notes`.

Each system has a stable ID per project: the first system is `SYS-A`, then `SYS-B`, …, `SYS-Z`, `SYS-AA`, `SYS-AB`. The scheme is alphabetic-with-wraparound, issued by `issueProjectScopedStableId` in `src/repo/ids.ts`.

A system has a `role`: `source`, `target`, or `both`. The engine doesn't enforce this strictly — a flow's direction tells the engine which endpoint extracts and which loads — but it documents intent. The readiness check requires **≥2 active systems per project** before you can run anything; without two systems there's no integration to do.

[↑ Back to top](#table-of-contents)

## Endpoint

An **endpoint** is one operation on one system. "List customers" on the CRM, "Upsert customer" on Billing, "Receive order webhook" on the CRM, "Download SFTP file" on a partner system. Endpoints carry the protocol details: `mechanism` (rest / soap / graphql / webhook / file_sftp / message_queue / db), `operation` (GET/POST/PUT/DELETE/SUBSCRIBE/PUBLISH/QUERY), `path_or_resource`, `auth_method_override`, `pagination_model` (none / offset / cursor / token / link_header), `delta_supported`, `delta_field` (e.g. `updated_at`), `idempotency_key_jsonpath` (for inbound webhook endpoints — a JSON-path expression that picks the record's stable ID out of the incoming payload).

Endpoints inherit the parent system's environment-invariant defaults. The variable part (just `base_url`) is captured in `endpoint_env_overlay`.

Endpoint stable IDs are **dotted**: `<system stable id>.E<local seq>`. So the first endpoint on SYS-A is `SYS-A.E1`, the second is `SYS-A.E2`. The local sequence is per-system and lives in `endpoint.local_seq`, populated by `issueEndpointLocalSeq` in `src/repo/ids.ts`. The stable ID itself is a generated column: `stable_id_dotted = CONCAT(system_stable_id, '.E', local_seq)`.

The readiness check requires **each active system to have ≥1 active endpoint** — otherwise the system can't participate in a flow.

[↑ Back to top](#table-of-contents)

## Connection

A **connection** is the network reality between two endpoints — a source endpoint at one system reaches a destination endpoint at another. It captures `source_host` / `source_cidr`, `dest_host` / `dest_cidr`, `ports` (CSV), `protocol` (tcp / udp / http / https / grpc / amqp / sftp / custom), `direction` (outbound / inbound), and free-text `notes`. Per-environment variants live in `connection_env_overlay`.

A connection is what gets put through firewalls, what egresses through a proxy, what carries credentials. Firewall rules link to connections (and to flows that use those connections) via `firewall_rule_connection` and `firewall_rule_flow`. Credential locations link to connections (or to endpoints directly) so the engine can resolve "what env var holds the API key for the source endpoint of this flow".

Connections get stable IDs `CONN-01`, `CONN-02`, … per project.

The readiness check enforces that a connection's source and destination endpoints are both **active** (not archived). An archived endpoint with a still-active connection pointing at it is a blocking error.

[↑ Back to top](#table-of-contents)

## Path intermediary

A **path intermediary** is something that sits *between* the source endpoint and the destination endpoint on the wire — an egress proxy, an API gateway, a load balancer, a VPN concentrator, an ingress controller, a NAT, a bastion, a service mesh. It doesn't have an endpoint of its own; it's a piece of infrastructure data plane passes through.

Path intermediaries are first-class so that preflight reports can list "your traffic from CRM to Billing goes through edge-proxy.acme.test before reaching the FW, then through ingress-prod.acme.test before reaching Billing". Each intermediary gets attached to specific connections, flows, or endpoints via `path_intermediary_target`.

[↑ Back to top](#table-of-contents)

## Firewall rule

A **firewall rule** is exactly what it sounds like: an ACL entry on a network device. IMP doesn't manage the firewall — it tracks what was requested, what was approved, and what is verified, so the team can see at a glance whether a flow is blocked by an outstanding FW change. Rules capture `source_host` / `source_cidr`, `dest_host` / `dest_cidr`, `ports`, `protocol`, `device`, `change_ref` (ticket reference), and `status` (`requested` / `open` / `verified`). Per-environment variants live in `firewall_rule_env_overlay`.

A rule is linked to one or more connections via `firewall_rule_connection`, and (optionally) to specific flows via `firewall_rule_flow`. Preflight (DEV) shows you every rule that applies to the connections used by a flow, plus its status per env. Firewall rules get stable IDs `FW-01`, `FW-02`, … per project.

[↑ Back to top](#table-of-contents)

## Credential location

A **credential location** describes **where a secret lives**, not what its value is. The DB stores `store_location` (e.g. `env:IMP_SYS_A_API_KEY` or `vault:/imp/sys-a/api-key`), the secret type (`api_key` / `oauth2_client` / `basic` / `mtls_cert` / `mtls_key` / `shared_secret` / …), the rotation cadence, and the expiry. It never stores the value.

A credential location is attached to either a connection or an endpoint. At run time the engine calls `resolveCredentialForConnection` (in `src/engine/resolve.ts`) which, after applying any per-environment overlay, reads `process.env[envVarName]` to fetch the actual value. The value never round-trips through MariaDB and is never returned by an API response.

To rotate a secret you edit the value in the repo-local `.env` and restart the dev container (`./dev.sh restart`). The CONFIG layer is unchanged.

[↑ Back to top](#table-of-contents)

## Data mapping and field rule

A **data mapping** describes how one entity (e.g. "Customer", "Order", "Invoice") flows between a source endpoint and a target endpoint. It captures:

- `entity` — the entity name (free text, but used to tie a mapping to its System of Record entry)
- `source_endpoint_id`, `target_endpoint_id`
- `direction` — `one_way` or `two_way`
- `unique_key_strategy` — how the engine matches a source record to an existing target record: `source_field` (use one column from the source), `target_field` (use one column from the target), `xref_table` (use a cross-reference table — not yet implemented), or `composite` (multiple fields)
- `source_unique_field`, `target_unique_field` — the field names used by the chosen strategy
- `unmapped_field_policy` — what to do with source fields not covered by any field rule: `ignore`, `store` (pass them through to the target), or `error` (refuse to transform)
- `enum_lookups_json` — a JSON map of translation tables, keyed by table name; field rules with the `enum_lookup` transform reference these tables by name

A mapping owns an ordered list of **field rules**. Each rule transforms one source field into one target field with one operator:

| Operator | What it does | Required `transform_args` |
|---|---|---|
| `copy` | Pass the value through unchanged | — |
| `trim` | Strip surrounding whitespace from a string | — |
| `upper` / `lower` | Uppercase / lowercase a string | — |
| `constant` | Always emit the given literal | `{ value: ... }` |
| `concat` | Join several source fields with a separator | `{ parts: ["a","b"], sep: " " }` |
| `coerce` | Cast to a different type | `{ type: "number" / "string" / "boolean" / "date" }` |
| `enum_lookup` | Translate via an enum table named in `enum_lookups_json` | `{ table: "status" }` |
| `json_path` | Pull a value at a dotted JSON path | `{ path: "$.address.city" }` |

A field rule also carries `required` (raise an error if the result is empty) and `default_if_empty` (substitute a literal when the source is null / undefined / empty string). The full operator set lives in `src/engine/transform.ts`.

Mapping stable IDs are `MAP-01`, `MAP-02`, … per project.

[↑ Back to top](#table-of-contents)

## System of record (SoR)

For each shared entity (Customer, Order, Invoice, …) there is exactly one **System of Record** within a project — the system whose copy of that entity wins on conflict. The `system_of_record` table has one active row per `(project_id, entity)`, enforced by a unique index on `(project_id, entity_active)`. The row also carries a `conflict_policy` (`source_wins` / `target_wins` / `last_write_wins` / `field_merge` / `manual_queue`).

The readiness check ties SoR to mappings: **every entity that appears in a mapping must have an SoR entry**. If you map "Customer" but no system claims it, the project is blocked until you decide which system owns the truth.

[↑ Back to top](#table-of-contents)

## Flow

A **flow** is one integration pipeline. It bundles an ordered set of mappings (extract from source → transform → load to target) and an ordered set of connections (which network paths are used). It has a trigger:

- `schedule` — fires on `trigger_cron` (`@minutely`, `@hourly`, `@daily`, or `*/N * * * *`)
- `webhook` — fires on inbound HTTP to `POST /webhooks/:projectId/:endpointId` (the trigger endpoint is named in `trigger_endpoint_id`)
- `poll` — like schedule but semantically "go look for new things"
- `on_demand` — fires only from "Run now"

It also has a `direction` (`a_to_b`, `b_to_a`, `bidirectional`), `operation_types` (a comma-separated list of `create`, `read`, `update`, `delete`, `upsert`), `delete_propagation` (`none` / `soft` / `hard`), `expected_volume`, and `notes`. Stable IDs are `FLOW-01`, `FLOW-02`, … per project.

A flow can also have **flow dependencies** (`flow_dependency` rows): "FLOW-02 cannot start until FLOW-01 has succeeded today". The current engine does not yet block on dependencies automatically — they're declarative for now — but the data is there for ordering.

The readiness check requires every active flow to have ≥1 mapping, ≥1 connection, and trigger config matching its trigger type. A `webhook` trigger requires an endpoint with `idempotency_key_jsonpath` set, so the engine can dedupe re-delivered webhooks.

[↑ Back to top](#table-of-contents)

## Job, flow run, record sync log, dead letter

When a flow is triggered (UI, scheduler, webhook, reprocess), a row goes into the **job queue** with `status='ready'`. The worker dequeues with `SELECT ... FOR UPDATE SKIP LOCKED`, marks it `running`, opens a **flow_run** record, and walks the lifecycle (preflight → for each mapping: extract → transform → match → load → reconcile → outbox).

Each step writes a **flow_run_step** row. Each individual record that succeeds gets a **record_sync_log** row keyed by the **idempotency key** (see below). Each individual record that fails gets a **dead_letter** row keyed by the same idempotency key. A **reconciliation_report** row is written at the end. A **preflight_report** row is written for the preflight step. An **outbox_event** row (`flow.finished` or `flow.failed`) is written for fan-out.

See [`engine.md`](./engine.md) for the full lifecycle and [`data-model.md`](./data-model.md) for the column-level reference.

[↑ Back to top](#table-of-contents)

## Cross-cutting rules

### Archive-only lifecycle

There is **no `DELETE`** in IMP. "Delete" means setting `archived_at_UTC = UTC_TIMESTAMP(6)`. "Restore" means setting it back to `NULL`. Almost every table has these columns: `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC`.

Uniqueness is enforced *among active rows only*. For every column that needs uniqueness, the schema defines a generated column suffixed `_active` that equals the source column when `archived_at_UTC IS NULL` and `NULL` otherwise; the unique index is on that generated column. So you can archive `SYS-A`, create a new `SYS-A` with the same stable ID, and the index allows it.

PII is **redacted in-place** via `redacted_at_UTC` on `app_user` and `person`. Redaction overwrites name/email/phone fields with placeholders but keeps the row, so foreign keys and audit history stay intact.

### Exactly-one-Accountable

The RACI matrix has a hard rule: one Accountable per work item. This is enforced at the DB layer with a generated column + unique index:

```sql
is_accountable_active TINYINT GENERATED ALWAYS AS (
  CASE WHEN role = 'A' AND archived_at_UTC IS NULL THEN 1 ELSE NULL END
) STORED,
UNIQUE KEY uk_raci_one_accountable (work_item_type, work_item_id, is_accountable_active)
```

A second Accountable on the same work item triggers a duplicate-key error, which `src/repo/withAudit.ts` translates into a 409 Conflict at the API layer. The test suite asserts this end-to-end.

### Stable IDs

Stable IDs are issued by `src/repo/ids.ts` from per-project, per-entity-type counters in `id_sequence`:

| Entity | Pattern | Source |
|---|---|---|
| Project | `PROJ-NN` (global counter) | `issueProjectStableId` |
| System | `SYS-A` … `SYS-Z`, `SYS-AA`, … | `issueProjectScopedStableId('system')` |
| Endpoint | `<sys>.E<n>` (per-system local seq) | `issueEndpointLocalSeq` + generated column |
| Connection | `CONN-NN` | `issueProjectScopedStableId('connection')` |
| Mapping | `MAP-NN` | `issueProjectScopedStableId('mapping')` |
| Flow | `FLOW-NN` | `issueProjectScopedStableId('flow')` |
| Firewall rule | `FW-NN` | `issueProjectScopedStableId('firewall_rule')` |
| Functional req | `FR-NN` | `issueProjectScopedStableId('functional_req')` |
| Non-functional req | `NFR-NN` | `issueProjectScopedStableId('non_functional_req')` |
| Business rule | `BR-NN` | `issueProjectScopedStableId('business_rule')` |

Issuance is transactional (`SELECT ... FOR UPDATE`) so concurrent creates do not collide.

### UTC time convention

Every datetime column in the schema ends in `_UTC`. The API transports them as ISO-8601 strings with a trailing `Z`. The UI converts to the viewer's local time and renders as `yyyy-MM-dd HH:mm:ss`. Date and date-time inputs use the `DateTimeInput` component (`src/web/components/DateTimeInput.tsx`), which enforces keyboard input as `yyyy-MM-dd` and uses matrix-style hour / minute / second selectors. The format `dd-mm-yyyy` and `mm-dd-yyyy` are **not used** anywhere in IMP.

### Secrets-by-name

The DB only ever stores the *name* of an env var: `env:IMP_SYS_A_API_KEY` and `env_var_name = IMP_SYS_A_API_KEY`. The value lives in the repo-local `.env` (gitignored). At run time, the engine calls `process.env[envVarName]`. No API endpoint returns a secret value. There is no "secrets table" with values.

### Idempotency key

For each record processed by a flow, the engine computes a SHA-256 of `flowId | sourceSystemId | sourcePk | sourceVersion`. This is the **idempotency key**, stored on every `record_sync_log` and `dead_letter` row, with a UNIQUE index globally. Re-running a flow is a no-op for records that already succeeded (the engine sees an existing `record_sync_log` row with `status='succeeded'` and skips). Reprocessing a dead letter reuses the same key, so any already-succeeded partial work short-circuits.

### Audit and outbox

Every mutation goes through `src/repo/withAudit.ts`. In a single transaction it loads the row's before state, runs the caller's change, loads the after state, and writes a `audit_entry` row with `actor_user_id` / `actor_label` / `entity_type` / `entity_id` / `action` / `before_json` / `after_json`. It also optionally writes an `outbox_event` row for fan-out (Slack, SSE, metrics). If anything in the chain throws, the whole transaction rolls back; if it throws a duplicate-key error, it becomes a 409 Conflict at the API edge. There is no "write a row then write the audit row" double-write problem.

[↑ Back to top](#table-of-contents)

## Glossary

- **Accountable** — the unique person on the hook for a work item, enforced one-per-work-item by the DB.
- **Archive** — soft-delete by setting `archived_at_UTC`. There is no hard delete.
- **Connection** — the network path between a source endpoint and a destination endpoint, including hosts, CIDRs, ports, protocol, and direction.
- **Connector** — the engine adapter that knows how to talk to a system through one mechanism (REST, Webhook, SOAP, GraphQL, SFTP, message queue, DB). Defined in `src/engine/types.ts`.
- **CONFIG** — the data layer (project, systems, endpoints, mappings, flows, RACI, …) that lives in MariaDB and is mutated by the UI/API.
- **Credential location** — a pointer to where a secret lives. Stored as `env:VAR_NAME`; the value is read from `process.env` at run time.
- **Dead letter** — a failed record. Keyed by the same idempotency key as a successful record would be, so reprocessing is safe.
- **Endpoint** — one operation on one system (e.g. "GET /customers" on SYS-A). Stable ID format `SYS-X.E<n>`.
- **ENGINE** — the generic pipeline (dequeue → preflight → extract → transform → match → load → reconcile → outbox) that runs whatever CONFIG describes.
- **Environment** — DEV / TEST / STG / PROD. Each project has all four. Env-varying fields live in overlay tables.
- **Field rule** — one transformation step inside a mapping, with an operator (`copy`, `trim`, `enum_lookup`, etc.) and arguments.
- **Firewall rule** — a tracked ACL entry. Doesn't change the firewall; records what was requested / open / verified.
- **Flow** — one integration pipeline. Has a trigger, an ordered list of mappings, and an ordered list of connections.
- **Idempotency key** — `sha256(flowId | sourceSystemId | sourcePk | sourceVersion)`. UNIQUE globally on `record_sync_log` and `dead_letter`.
- **Job** — a queued unit of work. The worker pulls with `SELECT ... FOR UPDATE SKIP LOCKED`.
- **Mapping** — describes how an entity (Customer, Order, …) flows between two endpoints. Owns an ordered list of field rules.
- **Outbox** — the table the engine writes to instead of directly publishing events. A loop in the worker reads unpublished rows and fans them out.
- **Overlay** — a row in an `*_env_overlay` table that overrides parent fields per environment.
- **Path intermediary** — a network component (egress proxy, gateway, bastion, …) between source and destination on the wire.
- **Preflight** — read-only check that confirms an environment is ready to run a flow. Reaches `/health` on each connector, lists firewall rules, asserts credential env vars are present.
- **Project** — the top-level scope. Owns all entities. Stable ID `PROJ-NN`.
- **RACI** — Responsible / Accountable / Consulted / Informed. Exactly one Accountable per work item.
- **Readiness check** — a static analysis over CONFIG that returns `ready` / `warnings` / `blocked`. Lives in `src/validate/readiness.ts`.
- **Reconciliation** — the post-load step that counts and checksums what was synced. Currently intra-pipeline; can be extended to re-pull source + target and diff.
- **Record sync log** — one row per record processed. UNIQUE on `idempotency_key`.
- **Restore** — undo an archive by setting `archived_at_UTC = NULL`.
- **SoR (System of Record)** — the canonical system for an entity. Exactly one per `(project, entity)`.
- **Stable ID** — a human-friendly identifier issued by `src/repo/ids.ts`. Used in the UI, API, audit log, and fixtures.
- **System** — a participating application or service. Stable ID `SYS-A`, `SYS-B`, …
- **Trigger** — what causes a flow to run: `schedule`, `webhook`, `poll`, `on_demand`.
- **Webhook trigger** — an endpoint with `idempotency_key_jsonpath` set, exposed at `POST /webhooks/:projectId/:endpointId`, gated by `x-imp-webhook-secret`.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
