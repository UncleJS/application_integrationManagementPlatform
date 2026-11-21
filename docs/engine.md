# Engine

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The IMP engine is one generic pipeline. It reads CONFIG (the data model, see [`concepts.md`](./concepts.md) and [`data-model.md`](./data-model.md)) and runs whatever it finds. This document covers the run lifecycle, the job queue, leases and retries, the worker loops, the connector interface, the transform DSL, idempotency, dead letters, reconciliation and outbound HTTP safety. Code paths refer to files under `src/engine/` unless noted.

## Table of Contents

- [The lifecycle in one diagram](#the-lifecycle-in-one-diagram)
- [The job queue](#the-job-queue)
  - [Job states](#job-states)
  - [Dequeue](#dequeue)
  - [Enqueue](#enqueue)
- [`runJobById` in detail](#runjobbyid-in-detail)
  - [Run steps](#run-steps)
  - [Per-record processing](#per-record-processing)
  - [Final status](#final-status)
- [Inline runs](#inline-runs)
- [Leases, retries and shutdown](#leases-retries-and-shutdown)
  - [Heartbeat and reaper](#heartbeat-and-reaper)
  - [Retries and backoff](#retries-and-backoff)
  - [Graceful shutdown](#graceful-shutdown)
- [The `Connector` interface](#the-connector-interface)
  - [The registry](#the-registry)
- [Built-in connectors](#built-in-connectors)
  - [REST connector](#rest-connector)
  - [Webhook connector](#webhook-connector)
  - [NotImplemented stubs](#notimplemented-stubs)
- [Credential resolution](#credential-resolution)
- [Outbound HTTP safety](#outbound-http-safety)
- [The transform DSL](#the-transform-dsl)
  - [Operators](#operators)
  - [`enum_lookups_json`](#enum_lookups_json)
  - [What a transform never does](#what-a-transform-never-does)
- [Idempotency](#idempotency)
  - [Record claim](#record-claim)
- [Dead letters and reprocess](#dead-letters-and-reprocess)
- [Reconciliation](#reconciliation)
- [Preflight](#preflight)
- [Worker loops](#worker-loops)
  - [Job loop](#job-loop)
  - [Reaper loop](#reaper-loop)
  - [Scheduler loop](#scheduler-loop)
  - [Outbox loop](#outbox-loop)
- [Stub services](#stub-services)
- [Adding a new connector](#adding-a-new-connector)
- [Adding a new transform operator](#adding-a-new-transform-operator)
- [License](#license)

## The lifecycle in one diagram

```mermaid
sequenceDiagram
  autonumber
  participant T as Trigger (UI, scheduler, webhook, reprocess)
  participant Q as job_queue
  participant W as Runner (worker or inline API)
  participant E as Engine (lifecycle.ts)
  participant C as Connectors
  participant DB as MariaDB

  T->>Q: enqueueFlow (status=ready, or running/inline)
  W->>Q: SELECT ... FOR UPDATE SKIP LOCKED, then UPDATE ... WHERE status='ready'
  W->>E: runJobById(jobId, ownerId)
  E->>DB: INSERT flow_run (status=running)
  E->>E: flow active? assertFlowReady(flowId)
  E->>C: step 1 preflight (runPreflight, not stored)
  E->>C: step 2 validate-config (resolve + validateConfig per mapping)
  loop step 3..n: extract-transform-load per mapping
    E->>C: srcConnector.extract(ctx) (or the stored dead-letter record)
    loop each SourceRecord
      E->>E: transform.apply(payload)
      E->>DB: claim record_sync_log row as 'pending'
      E->>C: dstConnector.load(ctx, transformed)
      E->>DB: UPDATE record_sync_log (final status)
      opt load failed
        E->>DB: INSERT or bump dead_letter
      end
    end
  end
  E->>DB: last step reconcile (reconciliation_report)
  E->>DB: one transaction: flow_run + job_queue + outbox_event 'flow.finished'
```

The same code runs whether the trigger was a schedule, an inbound webhook, a "Run now" click or a dead-letter reprocess. The trigger is stored in `trigger_source` on `job_queue` and `flow_run`.

[↑ Back to TOC](#table-of-contents)

## The job queue

`job_queue` is a regular MariaDB table that the engine uses as a transactional queue. Main columns (full list in [`data-model.md`](./data-model.md#job_queue)):

- `not_before_UTC`: the earliest time a worker may claim the job. Retry backoff sets it in the future.
- `payload_json`: the inbound body for webhook jobs; the stored record for reprocess jobs; `NULL` otherwise.
- `worker_id`: the owner while `status='running'`: `<hostname>#<pid>` for a worker, `inline` or `inline:<host>:<pid>:<token>` for inline runs.
- `heartbeat_at_UTC`: refreshed by the runner while the job runs (lease).
- `attempt`: incremented on every worker claim.
- `schedule_slot`: `<flowId>:<envId>:<yyyyMMddHHmm>` for scheduler jobs (UNIQUE).
- `dead_letter_id`: set on reprocess jobs.
- `last_error`: the latest failure summary.

[↑ Back to TOC](#table-of-contents)

### Job states

```mermaid
stateDiagram-v2
  [*] --> ready: enqueueFlow / enqueueScheduled
  [*] --> running: enqueueFlow(inline) worker_id='inline'
  ready --> running: takeNextJob (attempt+1)
  running --> done: run finished (succeeded or partial)
  running --> failed: run failed, not retryable or attempts used up
  running --> ready: retryable failure (not_before_UTC = now + backoff)
  running --> ready: reaper or releaseJob, attempts left
  running --> failed: reaper or releaseJob, attempts used up
  done --> [*]
  failed --> [*]
```

The enum also has `cancelled`, but no code path sets it today.

[↑ Back to TOC](#table-of-contents)

### Dequeue

`takeNextJob(workerId)` in `lifecycle.ts` claims one job atomically:

```sql
BEGIN;
SELECT id FROM job_queue
 WHERE status = 'ready' AND not_before_UTC <= UTC_TIMESTAMP(6)
 ORDER BY not_before_UTC, id
 LIMIT 1 FOR UPDATE SKIP LOCKED;

UPDATE job_queue
   SET status = 'running', worker_id = ?, picked_up_at_UTC = UTC_TIMESTAMP(6),
       heartbeat_at_UTC = UTC_TIMESTAMP(6), attempt = attempt + 1
 WHERE id = ? AND status = 'ready';   -- affectedRows must be 1
COMMIT;
```

`FOR UPDATE SKIP LOCKED` lets several workers pull from the same queue without blocking each other. The `WHERE status = 'ready'` guard and the `affectedRows` check make sure only one runner ever owns a job. `runJobById` refuses (409) to run a job that is not `running` under the caller's owner id.

[↑ Back to TOC](#table-of-contents)

### Enqueue

`enqueueFlow(conn, args)` inserts one row inside the caller's transaction. It is called from:

- `src/api/routes/run.ts`: `POST /flows/:id/run` (queued by default, `?inline=true` for a synchronous run).
- `src/api/routes/webhooks.ts`: inbound webhooks (always queued, `payload_json` = the body).
- `enqueueDeadLetterReprocess` in `lifecycle.ts`: `POST /dead-letter/:id/reprocess`.

The scheduler uses `enqueueScheduled` instead, which adds dedupe (see [Scheduler loop](#scheduler-loop)).

[↑ Back to TOC](#table-of-contents)

## `runJobById` in detail

`runJobById(jobId, ownerId)` is the engine's entry point. It loads the job, checks ownership, starts the heartbeat, inserts a `flow_run` row and calls `executeRun`. Any unexpected error marks the run failed through `failRun` (retryable).

Before any step, `executeRun` checks:

1. The flow exists and is not archived. Otherwise the run fails, **not retryable**.
2. `assertFlowReady(flowId)` (`src/validate/readiness.ts`) passes: the flow has at least one mapping and one connection, a schedule flow has `trigger_cron`, and a webhook flow has a trigger endpoint with `idempotency_key_jsonpath`. Otherwise the run fails with `not ready: …`, **not retryable**.

[↑ Back to TOC](#table-of-contents)

### Run steps

Each step is a `flow_run_step` row (`ordinal`, `step_name`, `status`, `detail`):

| Ordinal | `step_name` | What it does | On failure |
|---|---|---|---|
| 1 | `preflight` | `runPreflight(projectId, flowId, environmentId)`; a `failed` report stops the run | run failed, **retryable** |
| 2 | `validate-config` | for every active mapping: resolve both endpoints for the environment, resolve credentials, pick connectors, call `validateConfig` on both, compile the transform | run failed, **not retryable** (`config invalid: …`) |
| 3 … n+2 | `extract-transform-load:<mapping stable_id>` | one step per mapping, in `flow_mapping.ordinal` order | mapping error is recorded; other mappings still run |
| last | `reconcile` | writes the run's `reconciliation_report` | step marked failed; run status unaffected |

The preflight result of a run is only kept as the step's `detail` (`status=ok|warning`). A `preflight_report` row is written only by the API route `POST /flows/:id/preflight`.

Only active mappings are used: the `flow_mapping` link and the `data_mapping` must both be unarchived. A flow with no active mapping fails (not retryable). A webhook endpoint cannot be a mapping target (validate-config error).

[↑ Back to TOC](#table-of-contents)

### Per-record processing

For each `SourceRecord` from `extract` (or the single stored record of a reprocess):

1. Compute the [idempotency key](#idempotency).
2. If the connector set `rec.error` (for example a REST item without `id`/`externalId`): dead letter, **not retryable**, outcome `failed`.
3. `transform.apply(rec.payload)`. On `{ ok: false }`: dead letter, **not retryable** (the data is malformed; a retry would fail the same way).
4. [Claim the record](#record-claim) as `pending`. If it is already loaded or in flight: outcome `skipped`.
5. `dstConnector.load(ctx, { sourcePk, transformed })`. A thrown error becomes `{ status: "failed" }`.
6. Update the `record_sync_log` row with the final status, `remote_id`, `remote_version`, the transformed payload (on success) or the error.
7. On `failed`: dead letter, **retryable**.

The lease is checked before every record, so a runner whose job was reclaimed stops at once.

[↑ Back to TOC](#table-of-contents)

### Final status

- `succeeded`: no record failures and no mapping errors.
- `partial`: some failures, at least one record succeeded.
- `failed`: failures and nothing succeeded.

If the run is `failed` only because of mapping-level errors (for example the source GET returned 500) with no record-level failures, it goes through `failRun` with **retryable** set. Otherwise one transaction updates `flow_run` (counts, `error_summary`, `finished_at_UTC`), sets `job_queue.status` to `done` (or `failed` for a failed run), and inserts an `outbox_event` with topic `flow.finished`.

`failRun` writes the failed `flow_run`, the job update (retry or fail) and a `flow.failed` outbox event in one transaction. Job updates are guarded with `WHERE worker_id = ? AND status = 'running'`, so a reclaimed job is never overwritten.

[↑ Back to TOC](#table-of-contents)

## Inline runs

`POST /flows/:id/run?env=DEV&inline=true` runs a flow synchronously in the API process:

1. `enqueueFlow(conn, { inline: true })` inserts the job already `running` with `worker_id='inline'`, so no worker can claim it.
2. After commit, `runFlowInline(jobId)` re-owns the job atomically with a unique token (`inline:<host>:<pid>:<uuid8>`). It only succeeds while the job is `running` with `worker_id='inline'`; a second call gets a 409.
3. `runJobById(jobId, token)` runs it; the response carries `{ jobId, run }`.

Inline jobs heartbeat like worker jobs but are **never retried**: a retryable failure fails the job. Without `inline=true` the API returns `{ jobId, queued: true }` (HTTP 202 for `POST /flows/:id/run`) and a worker picks the job up. The UI "Run now" button and dead-letter reprocess use the queued form by default (`?inline=true` is optional on both).

[↑ Back to TOC](#table-of-contents)

## Leases, retries and shutdown

[↑ Back to TOC](#table-of-contents)

### Heartbeat and reaper

- While a job runs, the runner updates `heartbeat_at_UTC` every `IMP_WORKER_LEASE_SECONDS / 3` seconds (at least every 5 s). The default lease is 300 s.
- If the heartbeat update matches no row (the job was reclaimed), the lease is marked lost. The run stops at the next record, its `flow_run` is marked `failed` (`lease lost (job reclaimed)`), and the job row is left to its new owner.
- The worker's reaper (every 30 s) finds `running` jobs whose `COALESCE(heartbeat_at_UTC, picked_up_at_UTC, created_at_UTC)` is older than the lease. Each one goes back to `ready` (or to `failed` once `attempt >= IMP_WORKER_MAX_ATTEMPTS`); its open `flow_run` is failed, and a `job.reaped` outbox event is written, all in one transaction.

[↑ Back to TOC](#table-of-contents)

### Retries and backoff

| Failure | Retryable |
|---|---|
| preflight failed or threw | yes |
| unexpected error in the run | yes |
| run failed only from mapping-level errors (no record failures) | yes |
| flow archived or missing | no |
| flow not ready (`assertFlowReady`) | no |
| config invalid (validate-config) | no |
| no active mappings, or the dead letter / its mapping is gone | no |

A retryable failure of a **worker** job with `attempt < IMP_WORKER_MAX_ATTEMPTS` (default 3, counting the first run) puts the job back to `ready` with `not_before_UTC = now + min(900, 30 · 2^(attempt-1))` seconds (30 s, 60 s, 120 s, … capped at 15 minutes). Otherwise the job becomes `failed`. Inline jobs never retry. The `flow.failed` outbox event carries `attempt`, `willRetry` and `retryInSeconds`.

Record-level failures do not retry the job; they live in `dead_letter` and are retried with [reprocess](#dead-letters-and-reprocess).

[↑ Back to TOC](#table-of-contents)

### Graceful shutdown

On `SIGTERM` or `SIGINT` the worker stops claiming new jobs and wakes all sleeping loops. It waits up to `IMP_WORKER_SHUTDOWN_TIMEOUT_MS` (default 30000) for the current job. If the job is still running after that, `releaseJob` gives it back: `ready` (or `failed` when attempts are used up) and the open `flow_run` failed. Then the pool is closed and the process exits. The `imp-dev` container's `StopTimeout=45` leaves room for this.

[↑ Back to TOC](#table-of-contents)

## The `Connector` interface

```ts
export interface Connector {
  name: string;
  validateConfig(cfg: ResolvedConfig): Promise<{ ok: boolean; errors: string[] }>;
  preflight(cfg: ResolvedConfig): Promise<PreflightDetail>;
  extract(ctx: ConnectorContext, cursor: string | null): AsyncIterable<SourceRecord>;
  load(ctx: ConnectorContext, record: { sourcePk: string; transformed: Record<string, unknown> }): Promise<LoadResult>;
}
```

Supporting types (in `src/engine/types.ts`):

```ts
export interface SourceRecord {
  sourcePk: string;          // stable source primary key ("" when the item has none)
  payload: Record<string, unknown>;
  version?: string | null;   // source row version / updated_at, when known
  error?: string | null;     // set by a connector when the item cannot be processed
}

export interface LoadResult {
  status: "succeeded" | "failed" | "skipped";
  remoteId?: string | null;
  remoteVersion?: string | null;
  error?: string | null;
}

export interface ResolvedConfig {
  baseUrl: string | null;        // endpoint env overlay, else system.base_url
  envVarName: string | null;     // credential env var name (^IMP_SYS_[A-Z0-9_]+$)
  pathOrResource: string | null;
  authMethod: string | null;     // endpoint override, else system.auth_method
  paginationModel: string | null;
  mechanism: string;
  rawEndpoint: Record<string, unknown>;
}

export interface ConnectorContext {
  projectId: number; flowId: number; environmentId: number;
  endpointId: number; mappingId: number; jobId: number; flowRunId: number;
  payload: unknown | null;       // this job's own payload_json (webhook extract reads only this)
  source: ResolvedConfig;
  target: ResolvedConfig;
}
```

The interface is small on purpose. A SOAP connector would implement the same four methods; the engine does not care how envelopes are built.

[↑ Back to TOC](#table-of-contents)

### The registry

`connectorFor(mechanism)` in `src/engine/connectors/registry.ts`:

```ts
const REG: Record<string, Connector> = {
  rest: RestConnector,
  webhook: WebhookConnector,
  soap: SoapConnector,           // NotImplemented stub
  graphql: GraphQLConnector,     // NotImplemented stub
  file_sftp: SftpConnector,      // NotImplemented stub
  message_queue: MqConnector,    // NotImplemented stub
  db: DbConnector,               // NotImplemented stub
};
```

An unknown mechanism throws. A stub mechanism fails `validateConfig`, so the run stops at the validate-config step before any data moves.

[↑ Back to TOC](#table-of-contents)

## Built-in connectors

[↑ Back to TOC](#table-of-contents)

### REST connector

`src/engine/connectors/RestConnector.ts` matches the shape of the stub services and is the working example for real connectors. All HTTP goes through [`safeFetch`](#outbound-http-safety).

- **`validateConfig`**: `baseUrl` is required and must be a valid `http`/`https` URL; `pathOrResource` is required.
- **`preflight`**: `GET {baseUrl}/health` (body capped at 64 KiB). **Any HTTP status below 500 passes**, including 404, because it proves the host is reachable. Network errors, timeouts, blocked destinations and 5xx fail. The detail shows only the status or error category, never raw internal error text.
- **`extract`**: `GET {baseUrl}/{pathOrResource}`, expecting `{ items: [...] }`. Each item becomes a `SourceRecord` with `sourcePk = item.id ?? item.externalId` and `version = item.version`. An item that is not an object, or has no id, gets `error` set and is dead-lettered (not retryable). Pagination follows `endpoint.pagination_model`:

  | Model | Behaviour |
  |---|---|
  | `none` / `NULL` | single GET |
  | `offset` | `?offset=N&limit=100` until a page has fewer than 100 items |
  | `cursor` | next value from `next`, `nextCursor`, `next_cursor` or `cursor`; a URL or `/path` is followed as-is, any other string is sent as `?cursor=<v>` |
  | `token` | next value from `nextToken`, `next_token`, `nextPageToken` or `next`, sent as `?token=<v>` (or followed if it is a URL) |
  | `link_header` | follows `Link: <…>; rel="next"` |

  Cursor and token paging stop on an empty page. A repeated URL (loop) or more than 1000 pages stops the extract with an error. A non-2xx response, invalid JSON or a body that is not an object fails the mapping step.
- **`load`**: `POST {baseUrl}/{pathOrResource}/upsert` with the transformed JSON body. On 2xx it returns `{ status: "succeeded", remoteId: body.id, remoteVersion: body.version }`; on a network error or non-2xx it returns `failed` with the status and the first 200 characters of the body.
- **Auth**: when the resolved credential env var (`^IMP_SYS_…`) has a value, it is sent as the `x-api-key` header. `authMethod` is not used for other schemes yet.

[↑ Back to TOC](#table-of-contents)

### Webhook connector

`src/engine/connectors/WebhookConnector.ts` is **source-only**. The API route `POST /api/v1/webhooks/:projectId/:endpointId` verifies the `x-imp-signature` HMAC (see [`api-reference.md`](./api-reference.md)) and enqueues a job with `payload_json` = the body. When that job runs:

- **`extract`** reads **only this job's payload** (`ctx.payload`); it never looks at other jobs. A missing, non-object or empty payload throws (mapping error). The `sourcePk` is read with `endpoint.idempotency_key_jsonpath` (for example `$.id`); no value there throws. When `endpoint.version_jsonpath` (added in `0004`) is set, the connector reads the record version from the payload at that path; the version is part of the idempotency key, so a redelivered record with the same key but a changed version is processed again. Without it the version is `null` and a redelivery of an already loaded key is skipped.
- **`load`** always returns `failed`: a webhook endpoint cannot be a mapping target (validate-config also rejects it).
- **`validateConfig`** requires `idempotency_key_jsonpath`; the readiness check requires it on the flow's trigger endpoint too.
- **`preflight`** always passes (the listener is imp-api itself). A webhook source needs no outbound credential.

[↑ Back to TOC](#table-of-contents)

### NotImplemented stubs

`src/engine/connectors/NotImplemented.ts` provides `SoapConnector`, `GraphQLConnector`, `SftpConnector`, `MqConnector` and `DbConnector`. `validateConfig` returns `"<name> connector is not yet implemented in this build"`, `preflight` fails, `extract` throws and `load` returns `failed`. They let a project reference these mechanisms in CONFIG; replacing one with a real implementation is a drop-in change.

[↑ Back to TOC](#table-of-contents)

## Credential resolution

`src/engine/resolve.ts` is the one place that resolves environment overlays and credentials; runs and preflight both use it.

- `resolveEndpointForEnv(endpointId, envId)`: refuses archived endpoints and systems; `baseUrl` is the latest active `endpoint_env_overlay.base_url` for the environment, else `system.base_url`.
- `resolveCredentialForFlowEndpoint(flowId, endpointId, otherEndpointId, envId)`: picks the flow's connection for that endpoint (the exact source/target pair first), then calls `resolveCredential`.
- `resolveCredential({ connectionId, endpointId, environmentId })`, most specific tier first, lowest id inside a tier:
  1. a `credential_location` bound to this connection **and** this endpoint;
  2. one bound to this endpoint only;
  3. one bound to this connection only.

  Then an active `credential_location_env_overlay` for the environment replaces the env var name.
- Only names matching `^IMP_SYS_[A-Z0-9_]+$` are ever read from the process environment (`readCredentialEnv`). Any other name throws `CredentialResolutionError`, so CONFIG cannot point a credential at a platform secret such as `IMP_DB_PASSWORD`. The API also rejects such names with 422.

[↑ Back to TOC](#table-of-contents)

## Outbound HTTP safety

Every request to a customer-configured URL goes through `safeFetch` in `src/engine/net.ts`:

- Only `http:` and `https:` URLs are allowed.
- The host name is resolved first, and **every** resolved address must be public unicast. Loopback, RFC 1918, link-local, unique-local, CGNAT, cloud metadata, multicast, reserved and IPv4-in-IPv6 forms of these are refused, unless `host:port` is listed in `IMP_OUTBOUND_ALLOWLIST` (comma-separated; the dev default is `localhost:28602,localhost:28603` for the stubs).
- Redirects are followed manually, at most 5, and every hop is checked again. `authorization`, `x-api-key`, `cookie` and `proxy-authorization` headers are dropped when a redirect changes origin.
- The whole exchange is bounded by `IMP_OUTBOUND_TIMEOUT_MS` (default 10000) and the body by `IMP_OUTBOUND_MAX_BYTES` (default 5242880, 5 MiB).
- **Known limitation:** the address check runs before `fetch()` resolves the name again, so a DNS-rebinding attacker with a very low TTL could race it. In production the allow-list and a network egress policy remain the main control.

[↑ Back to TOC](#table-of-contents)

## The transform DSL

`compileTransform(meta, rules)` in `src/engine/transform.ts` (loaded by `buildTransformForMapping(mappingId)`) turns one `data_mapping` row and its active `field_rule` rows into a pure `apply(source) → { ok: true, out } | { ok: false, errors }`.

For each rule, in `ordinal` order:

1. Read the value: the whole record when `source_field` is `*`, else the record's own property `source_field`.
2. If the value is `null`, `undefined` or `""` and `default_if_empty` is set, use the default.
3. Apply the operator. An operator error (for example a failed `coerce`) is recorded for that field.
4. If `required` is set and the result is `null` or `""`, record an error.
5. Assign to `out[target_field]`.

Then the `unmapped_field_policy`:

- `ignore`: source fields no rule uses are dropped.
- `store`: they are copied to `out` unchanged (never overwriting a mapped field).
- `error`: any unmapped field is an error.

A field counts as mapped when it is a rule's `source_field`, a `concat` part, or the root segment of a `json_path` rule on `*`.

Any error makes the whole record fail with `{ ok: false, errors }`, which the engine dead-letters as **not retryable**.

Safety: the keys `__proto__`, `constructor` and `prototype` are refused as source fields, target fields, `concat` parts and path segments. Values are read only from own properties.

[↑ Back to TOC](#table-of-contents)

### Operators

| Operator | What it does | `transform_args` | Example |
|---|---|---|---|
| `copy` | pass through unchanged | none | `id → externalId` |
| `trim` | `trim()` on strings | none | strip whitespace from `email` |
| `upper` / `lower` | change case of strings | none | normalise `currency` to `USD` |
| `constant` | always emit the literal | `{ "value": "active" }` | hard-code `status` |
| `concat` | join several source fields | `{ "parts": ["first","last"], "sep": " " }` | build `fullName` |
| `coerce` | cast to `string`, `number`, `boolean` or `date` (ISO 8601); type defaults to `target_type`, then `string` | `{ "type": "number" }` | `"42"` → `42`; `"abc"` → field error |
| `enum_lookup` | translate through a table in `enum_lookups_json`; no match leaves the value | `{ "table": "status" }` (defaults to the source field name) | `"A"` → `"active"` |
| `json_path` | read a nested value with a dotted path | `{ "path": "$.address.city" }` | pull a value out of a webhook body |

`coerce` is strict: a number must be finite; a boolean accepts `true/false/1/0/yes/no` (and the numbers 1 and 0); a date must parse. A bad value is an error for that field, so the record is dead-lettered. `null` passes through `coerce` unchanged.

An unknown operator passes the value through unchanged. It is logged once per run as a `transform warning` when the mapping is compiled, so a CONFIG that uses a newer operator does not break older flows.

[↑ Back to TOC](#table-of-contents)

### `enum_lookups_json`

`data_mapping.enum_lookups_json` is a JSON object of translation tables, keyed by table name. Each table maps source values to target values:

```json
{
  "status":   { "A": "active", "I": "inactive" },
  "currency": { "EUR": "EUR", "USD": "USD", "ZAR": "ZAR" }
}
```

This is where "the CRM stores status as `A`/`I`, Billing expects `active`/`inactive`" belongs: declarative, visible in the UI, audited and per mapping.

[↑ Back to TOC](#table-of-contents)

### What a transform never does

- It never calls the network or the DB. `apply()` is pure; only `buildTransformForMapping` reads the rules.
- It cannot see the target's current state. "Merge with target" would be a connector's job.
- It does not enforce business rules. `business_rule` and `error_handling_policy` document them; they are not executed by the engine.

[↑ Back to TOC](#table-of-contents)

## Idempotency

`computeIdempotencyKey` in `src/engine/idempotency.ts` (key version 2):

```ts
const encoded = JSON.stringify([
  "v2", flowId, environmentId, mappingId, targetEndpointId,
  sourceSystemId, String(sourcePk), sourceVersion ?? null,
]);
key = "v2:" + sha256(encoded).hex;   // 67 characters
```

- **Environment** is part of the key, so a DEV load never short-circuits the PROD load.
- **Mapping and target endpoint** are part of the key, so a fan-out flow (one source, several targets) loads every target.
- Encoding a fixed-order JSON array means values that contain separators cannot collide.
- A record without a source PK uses `#payload:<sha256 of the payload as sorted-key JSON>` in place of the PK, so its dead letter still has a stable key.

The key is stored on `record_sync_log` (UNIQUE) and `dead_letter`. Consequences:

1. **Re-running a flow is safe.** Records already `succeeded` under the same key are counted as `skipped`.
2. **`sourceVersion` decides whether updates propagate.** When the source sends a version (REST `item.version`), a changed record gets a new key and is loaded again. With no version the key means "this record, ever", so later changes are not loaded again.

[↑ Back to TOC](#table-of-contents)

### Record claim

Before calling the target, the engine claims the `record_sync_log` row as `pending`, so two runs can never load the same record at the same time:

| Existing row for the key | Result |
|---|---|
| none | insert `pending`, claimed |
| `succeeded` | skip (already loaded) |
| `pending` from this run | skip (duplicate in this extract) |
| `pending` from another run that is still `running` | skip (in flight elsewhere) |
| anything else (`failed`, `skipped`, `pending` of a dead run) | take over under `SELECT … FOR UPDATE`, claimed |

After the load the row is updated to `succeeded`, `failed` or `skipped`.

[↑ Back to TOC](#table-of-contents)

## Dead letters and reprocess

A failed record is written to `dead_letter` with its mapping, environment, source PK, source version, payload, error and `retryable` flag:

- **Dedupe:** there is at most one unarchived dead letter per flow and idempotency key (UNIQUE `flow_id, key_active`). A repeat failure bumps `attempt_count`, sets `last_flow_run_id` and refreshes the error and payload.
- **Retryable:** `true` for load failures (network, HTTP errors); `false` for source-item and transform errors.

`POST /dead-letter/:id/reprocess` calls `enqueueDeadLetterReprocess`, which returns 409 when the dead letter is archived, not retryable, already has a `ready`/`running` reprocess job, or has no environment. The job has `trigger_source='reprocess'` and `dead_letter_id` set.

A reprocess run goes through preflight and validate-config like any run, then handles **one record**: the stored payload for the dead letter's mapping only, with no re-extract. A failure updates that same dead letter (`attempt_count + 1`, `last_flow_run_id`, `reprocessed_run_id`). The dead letter is archived (with `reprocessed_run_id`) only when the record ends `succeeded` or `skipped`.

[↑ Back to TOC](#table-of-contents)

## Reconciliation

`reconcile(conn, { flowRunId, flowId, projectId, counts })` in `src/engine/reconcile.ts` writes one `reconciliation_report` per run (UNIQUE `flow_run_id`; a re-run replaces the row):

| Column | Value |
|---|---|
| `source_count` | records extracted this run (`total`) |
| `target_count` | `succeeded + skipped` (in the target after this run) |
| `drift_count` | `source_count − target_count` (the failed records) |
| `source_checksum` | sha256 over the sorted source PKs seen this run (sync log and dead letters) |
| `target_checksum` | `NULL`: the target is not re-read, so no target checksum is claimed |
| `detail_json` | counts, drift, dead letters and retryable dead letters for this run |

The counts come from the run itself, not from a second read of source and target. A full reconciler would re-pull both sides and diff them; `detail_json` is free-form so a richer version can attach its findings.

[↑ Back to TOC](#table-of-contents)

## Preflight

`runPreflight(projectId, flowId, environmentId)` in `src/engine/preflight.ts` is a read-only walk of what should be true before the flow runs:

- The flow and environment exist and are not archived.
- For **every** active mapping: resolve source and target endpoints for the environment, resolve credentials the same way a run does, and call each connector's `preflight` (each endpoint is probed once). A webhook target, a failed probe, or a credential env var that is not set is an error.
- For each active connection of the flow: apply the connection overlay, list joined firewall rules (`firewall_rule_connection` and `firewall_rule_flow`), path intermediaries, credential presence (only whether the variable is set, never its value) and connection people. A firewall rule that is not `verified`, or a missing connection credential, is a warning.
- Flow RACI; no Accountable person is a warning.

Status is `failed` with any error, `warning` with any warning, else `ok`. `POST /flows/:id/preflight?env=DEV` (the UI "Preflight" button) runs it and stores a `preflight_report` row; `GET /flows/:id/preflight-reports` lists them. Every run also calls it as step 1 but does not store a report.

[↑ Back to TOC](#table-of-contents)

## Worker loops

`src/worker/index.ts` runs four loops at once in the `imp-dev` container. The worker id is `<hostname>#<pid>`.

[↑ Back to TOC](#table-of-contents)

### Job loop

Claims one job with `takeNextJob` and runs it with `runJobById`; polls every second when the queue is empty. Failures are already recorded by `runJobById`/`failRun`, so the loop only logs unexpected errors and carries on.

[↑ Back to TOC](#table-of-contents)

### Reaper loop

Every 30 s, `reapExpiredJobs()` recovers jobs whose lease expired (see [Heartbeat and reaper](#heartbeat-and-reaper)).

[↑ Back to TOC](#table-of-contents)

### Scheduler loop

Once a minute, aligned to the minute boundary. The current minute is taken from the **database UTC clock** (`UTC_TIMESTAMP()`), not the container clock. It selects active flows with `trigger_type` in `schedule`/`poll` and a `trigger_cron`, joined to the project's active **DEV** environment, and checks each cron:

| Cron | Fires when (UTC) |
|---|---|
| `@minutely` | every minute |
| `@hourly` | minute 0 |
| `@daily` | 00:00 |
| `*/N * * * *` | minute divisible by N |

Any other expression never fires. A due flow is enqueued with `enqueueScheduled`, which skips it when the flow already has a `ready` or `running` job in that environment, and sets `schedule_slot = '<flowId>:<envId>:<yyyyMMddHHmm>'`. The UNIQUE index on `schedule_slot` makes sure several workers cannot enqueue the same tick twice.

Scheduled runs only target DEV today; TEST, STG and PROD runs are started manually.

[↑ Back to TOC](#table-of-contents)

### Outbox loop

Outbox rows are written inside the same transaction as the state change they describe. Topics today: `flow.finished`, `flow.failed` and `job.reaped`.

Every 2 s the loop claims up to 50 unpublished rows with one `UPDATE … SET claim_token = <uuid>, claimed_at_UTC = …`. A claim older than 60 s that was never published can be claimed again. It then "publishes" each claimed row and sets `published_at_UTC`. Publishing is a log line for now; a real deployment would fan out to Slack, email, SSE or metrics here, without changes to the engine.

[↑ Back to TOC](#table-of-contents)

## Stub services

`src/stubs/crm` and `src/stubs/billing` are small in-memory REST services (`imp-stub-crm` on 28602, `imp-stub-billing` on 28603, pod-internal) that the seed project and the tests run against. They share `src/stubs/shared.ts`:

- `GET /health` answers `{ ok: true, name }` (the REST preflight probe).
- `POST /__reset` restores the initial in-memory state (used by tests).
- List routes return `{ items, total }` and support `?offset=&limit=` paging.
- A malformed or non-object JSON body gets 400.

[↑ Back to TOC](#table-of-contents)

## Adding a new connector

1. **Pick the mechanism string** that will appear in `endpoint.mechanism`. `soap`, `graphql`, `file_sftp`, `message_queue` and `db` already have stubs. A new value such as `kafka` also needs a new migration (`src/db/migrations/0004_*.sql`) that extends the `endpoint.mechanism` ENUM.
2. **Implement** `src/engine/connectors/KafkaConnector.ts`:

   ```ts
   import type { Connector } from "../types.ts";

   export const KafkaConnector: Connector = {
     name: "kafka",
     async validateConfig(cfg) { /* check brokers, topic */ },
     async preflight(cfg) { /* ping broker / list topics */ },
     async *extract(ctx) { /* consume and yield one SourceRecord per message */ },
     async load(ctx, { sourcePk, transformed }) { /* produce and return a LoadResult */ },
   };
   ```

   Use `safeFetch` for any HTTP, and read secrets only through `readCredentialEnv`.
3. **Register it** in `src/engine/connectors/registry.ts`.
4. **Test it** in `tests/`: define a project with a `kafka` endpoint, run a flow, and assert `record_sync_log` or `dead_letter` rows. Run the suite with `./scripts/test.sh`, which runs it inside the container.

If `extract` and `load` need to share state, extend `ConnectorContext` instead of using module-level globals.

[↑ Back to TOC](#table-of-contents)

## Adding a new transform operator

In `src/engine/transform.ts`, add the name to `KNOWN_TRANSFORMS` and a case to the `transformValue` switch. For example `slugify`:

```ts
case "slugify": {
  if (typeof v === "string") {
    v = v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
  break;
}
```

Throw a `RuleError` for bad input so the record is dead-lettered with a clear message. Document the operator and its `transform_args` in the [Operators](#operators) table, and add a field rule that uses it to a test mapping. Until an operator is in `KNOWN_TRANSFORMS`, it passes values through with a warning.

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)**, Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International. Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
