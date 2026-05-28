# Data Model

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

The canonical schema lives in `src/db/migrations/0001_initial.sql`. This document is a structured tour of it — what each table is for, the key columns, the constraints, and the cross-cutting patterns (archive-only lifecycle, generated `*_active` uniqueness, env overlays, idempotency).

Drizzle types in `src/db/schema/index.ts` mirror the SQL tables one-for-one. The generated `*_active` columns are not declared in Drizzle because the app never writes them — the DB computes them.

## Table of Contents

- [Patterns used throughout](#patterns-used-throughout)
- [Identity and access](#identity-and-access)
- [ID sequencing](#id-sequencing)
- [Project and environments](#project-and-environments)
- [People and RACI](#people-and-raci)
- [Systems and endpoints](#systems-and-endpoints)
- [Network: connections, connectivity, path intermediaries](#network-connections-connectivity-path-intermediaries)
- [Credentials](#credentials)
- [Mappings and field rules](#mappings-and-field-rules)
- [System of record](#system-of-record)
- [Flows and their links](#flows-and-their-links)
- [Firewall rules](#firewall-rules)
- [Requirements, rules, error policy](#requirements-rules-error-policy)
- [Runtime tables (the engine's working set)](#runtime-tables-the-engines-working-set)
- [Audit and outbox](#audit-and-outbox)
- [Quick-reference: which tables have what](#quick-reference-which-tables-have-what)
- [License](#license)

## Patterns used throughout

Read these once; every table below assumes them.

### Archive-only lifecycle

Almost every entity table has:

```sql
created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
                ON UPDATE CURRENT_TIMESTAMP(6),
archived_at_UTC DATETIME(6) NULL
```

`archived_at_UTC IS NULL` means the row is **active**. Archiving = `UPDATE ... SET archived_at_UTC = UTC_TIMESTAMP(6)`. Restoring = `UPDATE ... SET archived_at_UTC = NULL`. There is no production code path that issues a `DELETE`.

### Uniqueness among active rows (generated `*_active` columns)

MariaDB does not support partial unique indexes (no `WHERE archived_at_UTC IS NULL` on a UNIQUE), so the schema uses STORED generated columns that go `NULL` once the row is archived, then puts the UNIQUE on the generated column. Example from `project`:

```sql
stable_id_active VARCHAR(32) GENERATED ALWAYS AS
  (CASE WHEN archived_at_UTC IS NULL THEN stable_id ELSE NULL END) STORED,
UNIQUE KEY uk_project_stable_id_active (stable_id_active)
```

Active rows hold the value; archived rows hold `NULL`. The UNIQUE allows many `NULL`s and one non-`NULL` per value. You can archive `PROJ-01`, mint a new `PROJ-01`, and the index allows it.

The same pattern names appear over and over: `email_active`, `name_active`, `stable_id_active`, `code_active`, `role_active`, `local_seq_active`, `env_active`, `connection_active`, `mapping_active`, `flow_active`, `conn_active`, `responsibility_active`, `entity_active`, `term_active`, `is_accountable_active`.

### Environment overlays

Fields that vary between DEV / TEST / STG / PROD live in companion `*_env_overlay` tables. The parent row holds the env-invariant value (or the default); the overlay holds per-env overrides. Resolution happens in `src/engine/resolve.ts` — there's no scattered overlay lookup in routes or in the engine pipeline.

| Parent | Overlay | What varies |
|---|---|---|
| `endpoint` | `endpoint_env_overlay` | `base_url` |
| `connection` | `connection_env_overlay` | `source_host`, `source_cidr`, `dest_host`, `dest_cidr`, `ports` |
| `credential_location` | `credential_location_env_overlay` | `store_location`, `env_var_name` |
| `firewall_rule` | `firewall_rule_env_overlay` | `status`, `change_ref`, `notes` |

Each overlay has a `UNIQUE KEY uk_*_env (parent_id, env_active)` so there's at most one active overlay per env per parent.

### Stable IDs

Human-friendly identifiers issued by `src/repo/ids.ts` from `id_sequence`:

- Global project counter at `(project_id=0, entity_type='project')` → `PROJ-01`, `PROJ-02`, ...
- Per-project counters at `(project_id=N, entity_type='system'|'connection'|'mapping'|'flow'|'firewall_rule'|'functional_req'|'non_functional_req'|'business_rule')`.
- Endpoints use a per-system `local_seq` (1, 2, 3, ...) and a DB-generated dotted stable ID: `CONCAT(system_stable_id, '.E', local_seq)`. The system stable ID is denormalised onto the endpoint row because MariaDB generated columns can't reach across tables.

Issuance is transactional (`SELECT ... FOR UPDATE` on `id_sequence`).

### UTC time convention

Every datetime column ends in `_UTC`. The DB session is `SET SESSION time_zone = '+00:00'`. Read [`concepts.md`](./concepts.md#utc-time-convention).

---

[↑ Back to top](#table-of-contents)

## Identity and access

### `app_user`

Application users (humans who sign in).

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `email` | VARCHAR(255) NOT NULL | |
| `display_name` | VARCHAR(255) NOT NULL | |
| `password_hash` | VARCHAR(255) NOT NULL | bcrypt / Bun.password output |
| `role` | ENUM('admin','editor','viewer') | default 'viewer' |
| `last_login_at_UTC` | DATETIME(6) | bumped by `auth.login` |
| `redacted_at_UTC` | DATETIME(6) | PII redaction marker, in-place |
| `created/updated/archived_at_UTC` | | standard |

**Unique among active**: `email_active`.

### `app_session`

Server-side sessions. The cookie carries only the random `id`; everything else (user, expiry, revocation) lives here.

| Column | Type | Notes |
|---|---|---|
| `id` | CHAR(64) PK | random hex token |
| `user_id` | BIGINT UNSIGNED FK → app_user | |
| `created_at_UTC` | DATETIME(6) | |
| `expires_at_UTC` | DATETIME(6) NOT NULL | 12 h from create by default |
| `revoked_at_UTC` | DATETIME(6) | set on logout |

Index `idx_app_session_user`.

[↑ Back to top](#table-of-contents)

## ID sequencing

### `id_sequence`

Counter rows used by `src/repo/ids.ts`. PK is `(project_id, entity_type)`. `project_id=0` is reserved for global counters (currently just the project counter for `PROJ-NN`). Seeded with one row: `(0, 'project', 1)`.

| Column | Type | Notes |
|---|---|---|
| `project_id` | BIGINT UNSIGNED | 0 for global |
| `entity_type` | VARCHAR(64) | `project`, `system`, `endpoint`, `connection`, `mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| `next_value` | INT UNSIGNED | bumped under `FOR UPDATE` |
| `updated_at_UTC` | DATETIME(6) | |

[↑ Back to top](#table-of-contents)

## Project and environments

### `project`

The top-level scope. Owns systems, endpoints, mappings, flows, RACI, etc.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `stable_id` | VARCHAR(32) | `PROJ-NN` |
| `name` | VARCHAR(255) | |
| `status` | ENUM('draft','in_review','approved') | drives "approved must have an Accountable" rule |
| `problem_statement`, `desired_outcome`, `scope`, `out_of_scope` | TEXT | scoping fields |
| standard timestamps + `archived_at_UTC` | | |

**Unique among active**: `name_active`, `stable_id_active`.

### `environment`

DEV / TEST / STG / PROD per project. Created automatically when a project is created.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `project_id` | FK → project | |
| `code` | VARCHAR(16) | `DEV` / `TEST` / `STG` / `PROD` |
| `name` | VARCHAR(64) | display name |
| `ordinal` | SMALLINT UNSIGNED | 1..4 |
| `notes` | TEXT | |

**Unique among active**: `(project_id, code_active)`.

[↑ Back to top](#table-of-contents)

## People and RACI

### `person`

Project-scoped people. PII is redacted in-place via `redacted_at_UTC` — the row stays so foreign keys (RACI assignments, audit history) keep working.

| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED PK | |
| `project_id` | FK → project | |
| `full_name` | VARCHAR(255) | |
| `email`, `phone`, `channel`, `org`, `department` | various | optional |
| `notes` | TEXT | their area of knowledge / ownership |
| `redacted_at_UTC` | DATETIME(6) | PII marker |

### `project_person`

Free-text role binding (sponsor, delivery_manager, BA, etc.). Distinct from RACI: this is "what does this person *do* on this project", whereas RACI is "who is on the hook for *this work item*".

**Unique among active**: `(project_id, person_id, role_active)`.

### `raci_assignment`

The RACI matrix. **Enforces exactly one Accountable per work item** at the DB level via:

```sql
is_accountable_active TINYINT GENERATED ALWAYS AS
  (CASE WHEN role='A' AND archived_at_UTC IS NULL THEN 1 ELSE NULL END) STORED,
UNIQUE KEY uk_raci_accountable_one (work_item_type, work_item_id, is_accountable_active)
```

A second active `A` row triggers a duplicate-key error which `withAudit.ts` translates to a 409.

Also enforces "one R/C/I per person per work item" via `role_person_active = CONCAT(role,'|',person_id)`.

| Column | Type | Notes |
|---|---|---|
| `work_item_type` | VARCHAR(64) | `project`, `system`, `connection`, `flow`, `mapping`, `requirement`, ... |
| `work_item_id` | BIGINT UNSIGNED | FK into the relevant table (not enforced cross-table) |
| `role` | ENUM('R','A','C','I') | |
| `person_id` | FK → person | |
| `notes` | TEXT | |

Index `idx_raci_work_item (work_item_type, work_item_id)`.

[↑ Back to top](#table-of-contents)

## Systems and endpoints

### `system`

A participating application or service. Stable ID per project, alphabetic with wrap.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `SYS-A` ... `SYS-Z`, `SYS-AA`, ... |
| `name` | VARCHAR(255) | |
| `role` | ENUM('source','target','both') | |
| `vendor`, `product`, `version` | VARCHAR | |
| `hosting` | ENUM('saas','on_prem','private_cloud','hybrid') | |
| `auth_method` | ENUM('api_key','oauth2','basic','mtls','saml','token','none') | |
| `base_url`, `api_doc_url` | VARCHAR(512) | |
| `rate_limit_notes` | TEXT | |
| `sandbox_available` | BOOLEAN | |
| `sor_for` | TEXT | free-text comma list of entities |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

The DDL uses a backtick-quoted name (`` `system` ``) because `SYSTEM` is reserved in MariaDB.

### `system_person`

Per-system role bindings: business owner, technical SME, API contact, vendor support, security contact, data steward.

**Unique among active**: `(system_id, person_id, responsibility_active)`.

### `endpoint`

One operation on one system. The dotted stable ID is a STORED generated column.

| Column | Type | Notes |
|---|---|---|
| `system_id`, `project_id` | FK | |
| `local_seq` | INT UNSIGNED | 1, 2, 3, ... per system |
| `system_stable_id` | VARCHAR(32) | denormalised so the dotted ID is computable |
| `stable_id_dotted` | VARCHAR(48) GENERATED | `CONCAT(system_stable_id, '.E', local_seq)` |
| `name` | VARCHAR(255) | |
| `purpose` | TEXT | |
| `mechanism` | ENUM | `rest`, `soap`, `graphql`, `webhook`, `file_sftp`, `message_queue`, `db` |
| `operation` | VARCHAR(32) | `GET`/`POST`/`PUT`/`DELETE`/`SUBSCRIBE`/`PUBLISH`/`QUERY` |
| `path_or_resource` | VARCHAR(512) | |
| `auth_method_override` | VARCHAR(64) | overrides parent system's auth_method when set |
| `pagination_model` | ENUM | `none`/`offset`/`cursor`/`token`/`link_header` |
| `delta_supported` | BOOLEAN | |
| `delta_field` | VARCHAR(128) | e.g. `updated_at` |
| `idempotency_key_jsonpath` | VARCHAR(512) | for webhook endpoints, e.g. `$.id` |

**Unique among active**: `(system_id, local_seq_active)`. Index on `stable_id_dotted` for lookups.

### `endpoint_env_overlay`

Per-environment `base_url` override.

**Unique among active**: `(endpoint_id, env_active)`.

[↑ Back to top](#table-of-contents)

## Network: connections, connectivity, path intermediaries

### `connection`

The network path between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `CONN-NN` |
| `name` | VARCHAR(255) | |
| `source_endpoint_id`, `dest_endpoint_id` | FK → endpoint | |
| `source_host`, `source_cidr`, `dest_host`, `dest_cidr` | various | |
| `ports` | VARCHAR(255) | CSV: `"443"` or `"443,8443"` |
| `protocol` | ENUM | `tcp`/`udp`/`http`/`https`/`grpc`/`amqp`/`sftp`/`custom` |
| `direction` | ENUM('outbound','inbound') | |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

### `connection_env_overlay`

Per-environment overrides of host/cidr/ports.

### `connection_person`

People responsible for the connection. Carries `responsibility` (source_sme, dest_sme, firewall_engineer, security_approver, cert_owner, proxy_owner, vpn_owner, dns_owner, oncall) and `side` (source, destination, network, both).

**Unique among active**: `(connection_id, person_id, responsibility_active, side)`.

### `connectivity`

Recorded connectivity facts per endpoint per environment — FQDN, resolved IPs, ports, TLS details, egress source IP. Used by preflight reports.

### `path_intermediary` and `path_intermediary_target`

Network components between source and destination on the wire. `path_intermediary` rows are per-project (component, role, host). `path_intermediary_target` is the junction to connections/endpoints/flows.

| `path_intermediary.component` ENUM-like values | `egress_proxy`, `api_gateway`, `load_balancer`, `vpn`, `ingress`, `nat`, `bastion`, `mesh` |

`path_intermediary_target.target_type` is `connection` / `endpoint` / `flow`. **Unique**: `(path_intermediary_id, target_type, target_id)`.

[↑ Back to top](#table-of-contents)

## Credentials

### `credential_location`

Where a secret lives — never what its value is.

| Column | Type | Notes |
|---|---|---|
| `connection_id` | FK → connection NULL | EITHER this... |
| `endpoint_id` | FK → endpoint NULL | ...OR this |
| `secret_type` | VARCHAR(64) | `api_key`, `oauth2_client`, `basic`, `mtls_cert`, `mtls_key`, `shared_secret`, ... |
| `store_location` | VARCHAR(255) NOT NULL | e.g. `env:IMP_SYS_A_API_KEY` or `vault:/imp/sys-a/key` |
| `env_var_name` | VARCHAR(255) | denormalised for env:* stores |
| `rotation_cadence` | VARCHAR(128) | e.g. "90 days" |
| `expires_at_UTC` | DATETIME(6) | |

### `credential_location_env_overlay`

Per-environment override of `store_location` and `env_var_name` — e.g. DEV reads `IMP_SYS_A_API_KEY_DEV` while PROD reads `IMP_SYS_A_API_KEY_PROD`.

[↑ Back to top](#table-of-contents)

## Mappings and field rules

### `data_mapping`

How one entity flows between two endpoints.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `MAP-NN` |
| `entity` | VARCHAR(128) | `Customer`, `Order`, ... |
| `source_endpoint_id`, `target_endpoint_id` | FK → endpoint | |
| `direction` | ENUM('one_way','two_way') | |
| `unique_key_strategy` | ENUM | `source_field`, `target_field`, `xref_table`, `composite` |
| `source_unique_field`, `target_unique_field` | VARCHAR(255) | used by chosen strategy |
| `unmapped_field_policy` | ENUM('ignore','store','error') | |
| `enum_lookups_json` | JSON | `{ "status": { "A": "active", "I": "inactive" } }` |

**Unique among active**: `(project_id, stable_id_active)`.

### `field_rule`

One transformation step. See [`engine.md`](./engine.md#the-transform-dsl) for operator reference.

| Column | Type | Notes |
|---|---|---|
| `mapping_id` | FK | |
| `ordinal` | INT UNSIGNED | execution order |
| `source_field`, `target_field` | VARCHAR(255) | |
| `source_type`, `target_type` | VARCHAR(64) | informational + used by `coerce` default |
| `transform` | VARCHAR(64) | `copy`/`trim`/`upper`/`lower`/`constant`/`concat`/`coerce`/`enum_lookup`/`json_path` |
| `transform_args` | JSON | shape depends on operator |
| `required` | BOOLEAN | empty result → error |
| `default_if_empty` | TEXT | substitute when source is null/empty |

[↑ Back to top](#table-of-contents)

## System of record

### `system_of_record`

The canonical system for an entity. Exactly one active row per `(project, entity)`.

| Column | Type | Notes |
|---|---|---|
| `entity` | VARCHAR(128) | `Customer`, `Order`, ... |
| `system_id` | FK → system | the SoR |
| `conflict_policy` | ENUM | `source_wins`/`target_wins`/`last_write_wins`/`field_merge`/`manual_queue` |

**Unique among active**: `(project_id, entity_active)`.

[↑ Back to top](#table-of-contents)

## Flows and their links

### `flow`

One integration pipeline.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `FLOW-NN` |
| `name` | VARCHAR(255) | |
| `direction` | ENUM('a_to_b','b_to_a','bidirectional') | |
| `trigger_type` | ENUM('schedule','webhook','poll','on_demand') | |
| `trigger_cron` | VARCHAR(64) | for schedule / poll. `@minutely`/`@hourly`/`@daily`/`*/N * * * *` |
| `trigger_endpoint_id` | FK → endpoint NULL | for webhook |
| `operation_types` | SET('create','read','update','delete','upsert') | default `'upsert'` |
| `delete_propagation` | ENUM('none','soft','hard') | |
| `expected_volume` | INT | |
| `ordering_notes` | TEXT | |
| `end_to_end_path_json` | JSON | stored ordered chain (set at validate-time) |
| `verified_working_at_UTC`, `verified_working_by` | DATETIME / FK | manual sign-off marker |
| `notes` | TEXT | |

**Unique among active**: `(project_id, stable_id_active)`.

### `flow_connection`

Links a flow to one or more connections with `ordinal`.

**Unique among active**: `(flow_id, connection_active)`.

### `flow_mapping`

Links a flow to one or more mappings with `ordinal`. The engine processes mappings in `ordinal` order.

**Unique among active**: `(flow_id, mapping_active)`.

### `flow_dependency`

`flow_id` depends on `depends_on_flow_id`. Declarative for now — the engine does not block on dependencies yet.

**Unique among active**: `(flow_id, depends_on_active)`.

[↑ Back to top](#table-of-contents)

## Firewall rules

### `firewall_rule`

A tracked ACL entry. IMP doesn't change the firewall; it records request/approval/verification status.

| Column | Type | Notes |
|---|---|---|
| `stable_id` | VARCHAR(32) | `FW-NN` |
| `source_host`, `source_cidr`, `dest_host`, `dest_cidr`, `ports` | various | |
| `protocol` | ENUM('tcp','udp','any') | |
| `device` | VARCHAR(255) | which firewall? |
| `change_ref` | VARCHAR(255) | ticket reference |
| `status` | ENUM('requested','open','verified') | |

**Unique among active**: `(project_id, stable_id_active)`.

### `firewall_rule_connection`, `firewall_rule_flow`

n-to-n junction tables. A rule applies to one or more connections, and optionally to one or more flows directly.

**Unique among active**: `(firewall_rule_id, conn_active)` / `(firewall_rule_id, flow_active)`.

### `firewall_rule_env_overlay`

Per-environment `status`, `change_ref`, `notes`. A rule can be `requested` in DEV but `verified` in PROD.

[↑ Back to top](#table-of-contents)

## Requirements, rules, error policy

### `functional_req`, `non_functional_req`, `business_rule`

Scoping artefacts. Stable IDs `FR-NN`, `NFR-NN`, `BR-NN`.

- `functional_req`: `statement`, `priority` (MoSCoW), `acceptance`, `notes`.
- `non_functional_req`: `category`, `target` (free text like "Latency < 5s"), `notes`.
- `business_rule`: `rule`, `applies_to` (entity name), `conflict_policy`, `notes`.

### `error_handling_policy`

One active row per project (`active_flag` generated column + unique).

| Column | Default | Notes |
|---|---|---|
| `retry_max` | 5 | |
| `retry_backoff` | `exponential` | also `fixed`/`linear` |
| `retry_base_ms` | 1000 | |
| `partial_failure` | `continue` | also `halt`/`rollback` |
| `dead_letter_enabled` | TRUE | |
| `alert_threshold` | 1 | |
| `notification_target` | NULL | |

### `open_question`, `assumption`, `risk`, `glossary_term`

Documentation tables for the scoping process. `glossary_term` has unique-among-active `term_active`.

[↑ Back to top](#table-of-contents)

## Runtime tables (the engine's working set)

### `job_queue`

The work queue. See [`engine.md`](./engine.md#the-job-queue).

| Column | Type | Notes |
|---|---|---|
| `status` | ENUM('ready','running','done','failed','cancelled') | |
| `trigger_source` | ENUM('schedule','webhook','manual','reprocess','dependency') | |
| `payload_json` | JSON | webhook body / reprocess record |
| `not_before_UTC` | DATETIME(6) | dequeue gate; used for retry backoff |
| `picked_up_at_UTC`, `finished_at_UTC` | DATETIME(6) | |
| `worker_id` | VARCHAR(64) | `${hostname}#${pid}` |
| `attempt` | INT UNSIGNED | bumped on every claim |
| `last_error` | TEXT | populated by `failRun` |

Indexes: `(status, not_before_UTC)` for the dequeue, `(flow_id, created_at_UTC)` for per-flow listings.

### `flow_run`

One row per execution of a flow.

| Column | Type | Notes |
|---|---|---|
| `job_id` | FK → job_queue | |
| `status` | ENUM('running','succeeded','partial','failed','cancelled') | |
| `records_total`, `records_succeeded`, `records_failed`, `records_skipped` | INT UNSIGNED | |
| `started_at_UTC`, `finished_at_UTC` | DATETIME(6) | |
| `error_summary` | TEXT | |

### `flow_run_step`

One row per step of a `flow_run`. The engine writes ordinals 1 (preflight), 2 (per-mapping extract/transform/load), 3 (reconcile). `step_name` is a free-text label so additional steps can be logged without schema changes.

### `record_sync_log`

One row per record that was processed. **Globally unique** on `idempotency_key` (CHAR(64), SHA-256 hex).

| Column | Type | Notes |
|---|---|---|
| `idempotency_key` | CHAR(64) | `sha256(flowId|sourceSystemId|sourcePk|sourceVersion)` |
| `status` | ENUM('succeeded','failed','skipped') | |
| `flow_run_id`, `flow_id`, `project_id` | FK | |
| `source_system_id`, `target_system_id` | BIGINT UNSIGNED | |
| `source_pk` | VARCHAR(255) | stable source primary key |
| `remote_id` | VARCHAR(255) | as returned by the target's `load` |
| `remote_version` | VARCHAR(128) | |
| `payload_json` | JSON | transformed payload |
| `error` | TEXT | |
| `recorded_at_UTC` | DATETIME(6) | |

The UNIQUE on `idempotency_key` is what makes re-runs idempotent. The engine uses `INSERT ... ON DUPLICATE KEY UPDATE` to refresh `remote_id` / `remote_version` when a record is re-loaded under the same key.

### `dead_letter`

One row per record that failed. Same `idempotency_key` formula as `record_sync_log` so reprocessing short-circuits successful sinks.

| Column | Type | Notes |
|---|---|---|
| `idempotency_key` | CHAR(64) | |
| `flow_run_id`, `flow_id`, `project_id` | FK | |
| `source_pk` | VARCHAR(255) | |
| `payload_json` | JSON NOT NULL | original (or transformed) payload |
| `error` | TEXT NOT NULL | |
| `retryable` | BOOLEAN | `true` for transient (network); `false` for permanent (malformed) |
| `reprocessed_run_id` | BIGINT UNSIGNED NULL | set when reprocess succeeded |
| `archived_at_UTC` | DATETIME(6) | set on successful reprocess |

Index on `(flow_id, created_at_UTC)` and on `idempotency_key`.

### `reconciliation_report`

Post-run consistency check.

| Column | Notes |
|---|---|
| `source_count`, `target_count`, `drift_count` | INT |
| `source_checksum`, `target_checksum` | CHAR(64) (SHA-256 hex) |
| `detail_json` | JSON — extensible payload for richer reconcilers |

### `preflight_report`

Snapshot of the preflight result. `detail_json` carries hosts, ports, firewall rule IDs, path intermediaries, credential presence, RACI.

[↑ Back to top](#table-of-contents)

## Audit and outbox

### `audit_entry`

Every mutation writes one row, in the same transaction as the change. Written by `src/repo/withAudit.ts`.

| Column | Notes |
|---|---|
| `actor_user_id` | NULL when actor is a system label |
| `actor_label` | `admin@…`, `system:worker`, `system:webhook`, ... |
| `entity_type`, `entity_id` | what was changed |
| `action` | `create`/`update`/`archive`/`restore`/`redact`/`run`/`reprocess`/`login`/`logout` |
| `before_json`, `after_json` | row state before and after |
| `request_id` | UUID — ties multiple audit rows to one API request |
| `occurred_at_UTC` | DATETIME(6) |

Indexes: `(entity_type, entity_id, occurred_at_UTC)` and `(actor_user_id, occurred_at_UTC)`.

### `outbox_event`

Events to fan out. Written in the same transaction as the change; published asynchronously by the worker's outbox loop.

| Column | Notes |
|---|---|
| `topic` | `flow.finished`, `flow.failed`, ... |
| `payload_json` | JSON NOT NULL |
| `published_at_UTC` | NULL until the outbox loop processes it |

Index: `(published_at_UTC, created_at_UTC)` for the publisher loop.

---

[↑ Back to top](#table-of-contents)

## Quick-reference: which tables have what

| Pattern | Tables that use it |
|---|---|
| Archive-only (`archived_at_UTC`) | every table except `id_sequence`, `job_queue`, `flow_run`, `flow_run_step`, `record_sync_log`, `reconciliation_report`, `preflight_report`, `audit_entry`, `outbox_event`, `connectivity` |
| Stable ID (`stable_id_active`) | `project`, `system`, `connection`, `data_mapping`, `flow`, `firewall_rule`, `functional_req`, `non_functional_req`, `business_rule` |
| Env overlay | `endpoint_env_overlay`, `connection_env_overlay`, `credential_location_env_overlay`, `firewall_rule_env_overlay` |
| PII redaction (`redacted_at_UTC`) | `app_user`, `person` |
| Generated `*_active` for uniqueness | every table that needs uniqueness among active rows |
| One-per-project constraint | `error_handling_policy` (via `active_flag`) |
| One-per-(project, entity) | `system_of_record` (via `entity_active`) |
| One-Accountable-per-work-item | `raci_assignment` (via `is_accountable_active`) |
| Idempotency unique | `record_sync_log.idempotency_key` (globally unique) |

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
