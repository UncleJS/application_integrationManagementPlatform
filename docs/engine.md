# Engine

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

The IMP engine is one generic pipeline that reads CONFIG (the data model — see [`concepts.md`](./concepts.md)) and executes whatever it finds. This document covers the lifecycle, the worker loops, the connector interface, the transform DSL, idempotency, and reconciliation. Code paths refer to files under `src/engine/` unless noted.

## Table of Contents

- [The lifecycle in one diagram](#the-lifecycle-in-one-diagram)
- [The job queue](#the-job-queue)
- [`runJobById` in detail](#runjobbyid-in-detail)
- [Inline runs](#inline-runs)
- [The `Connector` interface](#the-connector-interface)
- [Built-in connectors](#built-in-connectors)
- [The transform DSL](#the-transform-dsl)
- [Idempotency](#idempotency)
- [Reconciliation](#reconciliation)
- [Preflight](#preflight)
- [Worker loops](#worker-loops)
- [Adding a new connector](#adding-a-new-connector)
- [Adding a new transform operator](#adding-a-new-transform-operator)
- [License](#license)

## The lifecycle in one diagram

```mermaid
sequenceDiagram
  autonumber
  participant Caller as "Caller (UI / scheduler / webhook / reprocess)"
  participant Q as "job_queue"
  participant W as "Worker"
  participant E as "Engine (lifecycle.ts)"
  participant R as "Resolve + Connectors"
  participant DB as "MariaDB"
  participant Out as "outbox_event"

  Caller->>Q: enqueueFlow (status=ready)
  W->>Q: SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1
  W->>Q: UPDATE status=running, attempt=attempt+1
  W->>E: runJobById(jobId)
  E->>DB: INSERT flow_run (started_at_UTC)
  E->>DB: assertFlowReady -> readiness check
  E->>R: preflight (per-connector + per-connection walk)
  R-->>E: PreflightReport (ok / warning / failed)
  E->>DB: INSERT preflight_report + flow_run_step
  loop For each mapping (ordinal)
    E->>R: resolveEndpointForEnv(src, env)
    E->>R: resolveEndpointForEnv(dst, env)
    E->>R: resolveCredentialForConnection(src/dst)
    R-->>E: ResolvedConfig (src + dst)
    E->>R: srcConnector.extract(ctx)
    loop For each SourceRecord
      E->>E: transform.apply(payload)
      E->>E: computeIdempotencyKey(flow, src system, sourcePk, version)
      E->>DB: SELECT record_sync_log WHERE idempotency_key = ?
      alt already succeeded
        E->>DB: counts.skipped++
      else not yet
        E->>R: dstConnector.load(ctx, transformed)
        alt succeeded
          E->>DB: INSERT record_sync_log (status=succeeded)
        else skipped
          E->>DB: INSERT record_sync_log (status=skipped)
        else failed
          E->>DB: INSERT dead_letter (retryable=true)
        end
      end
    end
  end
  E->>R: reconcile (counts + checksums)
  E->>DB: INSERT reconciliation_report + flow_run_step
  E->>DB: UPDATE flow_run SET status, counts, finished_at_UTC
  E->>DB: UPDATE job_queue SET status=done|failed, finished_at_UTC
  E->>Out: INSERT outbox_event ('flow.finished' / 'flow.failed')
```

The same code runs whether the trigger was a schedule, an inbound webhook, a "Run now" click, or a dead-letter reprocess. The trigger source is just a column on `job_queue` and `flow_run`.

[↑ Back to top](#table-of-contents)

## The job queue

`job_queue` is a regular MariaDB table that the engine uses as a transactional queue. Status transitions: `ready` → `running` → `done` | `failed`. Optional fields:

- `not_before_UTC` — earliest time the worker may pick the job up. Used for retry backoff.
- `payload_json` — for webhook jobs, the inbound body; for reprocess jobs, the original record's `payload_json`.
- `worker_id` — `${hostname}#${pid}` of the worker that claimed it.
- `attempt` — incremented on every claim.
- `last_error` — populated when `failRun` writes a failure summary.

### Dequeue

`takeNextJob(workerId)` in `lifecycle.ts`:

```sql
BEGIN;
SELECT id FROM job_queue
 WHERE status = 'ready' AND not_before_UTC <= UTC_TIMESTAMP(6)
 ORDER BY not_before_UTC, id
 LIMIT 1 FOR UPDATE SKIP LOCKED;

UPDATE job_queue
   SET status='running', picked_up_at_UTC=UTC_TIMESTAMP(6), worker_id=?, attempt=attempt+1
 WHERE id=?;
COMMIT;
```

`FOR UPDATE SKIP LOCKED` is the linchpin: it lets multiple workers pull from the same queue without ever blocking on each other.

### Enqueue

`enqueueFlow(conn, args)` inserts one row with the calling args. It is called from:

- `src/api/routes/run.ts` — manual "Run now" (with `inline=true` for sync execution)
- `src/api/routes/webhooks.ts` — inbound webhooks
- `src/worker/index.ts` — `schedulerLoop` when a cron fires
- `lifecycle.ts` — `reprocessDeadLetter`

[↑ Back to top](#table-of-contents)

## `runJobById` in detail

`runJobById(jobId, workerId)` is the engine's entry point. The shape:

1. Load the `job_queue` row. Parse `payload_json` if it's a string.
2. Open a `flow_run` row with `started_at_UTC`.
3. `assertFlowReady(flowId)` — runs the readiness check; raises if blocking errors remain.
4. **Preflight step** (ordinal 1, name `preflight`):
   - Calls `runPreflight(projectId, flowId, environmentId)`.
   - Walks the flow's first mapping to get source/target endpoints.
   - Calls `preflight()` on each connector.
   - Walks the flow's connections, joins firewall rules and path intermediaries, checks credential presence in `process.env`, walks RACI assignments.
   - Status: `ok` / `warning` / `failed`. `failed` ends the run with `failRun`.
5. **Mapping loop** (ordinal 2, one `flow_run_step` per mapping):
   - For each `flow_mapping` in ordinal order:
     - `resolveEndpointForEnv(srcEndpointId, envId)` — returns `{ endpoint, systemId, config: ResolvedConfig }`, with overlays applied.
     - Same for target.
     - `resolveCredentialForConnection(connectionId?, endpointId, envId)` — returns the env var name (the value is read later in the connector).
     - Pick connectors with `connectorFor(mechanism)`.
     - `buildTransformForMapping(mappingId)` — loads `data_mapping` + `field_rule` rows and produces a `BuiltTransform` whose `apply(payload)` is pure.
     - `for await (const rec of srcConnector.extract(ctx, null))` — the engine processes records as a stream.
     - For each record:
       - `transform.apply(rec.payload)` — pure function. If `{ ok: false }`, write `dead_letter` with `retryable=false` (the data is malformed; retrying won't help).
       - `computeIdempotencyKey({ flowId, sourceSystemId, sourcePk, sourceVersion })`.
       - `SELECT id, status FROM record_sync_log WHERE idempotency_key = ?`. If `status='succeeded'`, increment `skipped` and continue — re-running a flow does not re-load already-loaded records.
       - `dstConnector.load(ctx, { sourcePk, transformed })`. The result is `{ status, remoteId?, remoteVersion?, error? }`.
         - On `succeeded`: `INSERT ... ON DUPLICATE KEY UPDATE` into `record_sync_log` (the UNIQUE on `idempotency_key` makes the second run an UPDATE).
         - On `skipped`: `INSERT IGNORE` into `record_sync_log` with `status='skipped'`.
         - On `failed`: `INSERT INTO dead_letter` with `retryable=true` (network errors are typically retryable).
6. **Reconcile step** (ordinal 3, name `reconcile`):
   - Calls `reconcile(conn, { flowRunId, flowId, projectId })`.
   - The current implementation in `src/engine/reconcile.ts` computes counts and checksums over `record_sync_log` and writes a `reconciliation_report` row.
7. Update `flow_run`:
   - Status: `failed` if `failed > 0 && succeeded == 0`, `partial` if `failed > 0 && succeeded > 0`, `succeeded` otherwise.
   - `records_total`, `records_succeeded`, `records_failed`, `records_skipped`, `finished_at_UTC`.
8. Update `job_queue`:
   - Status: `failed` if `flow_run.status == 'failed'`, `done` otherwise.
9. Write an `outbox_event` row: `'flow.finished'` or `'flow.failed'` with the counts.

If anything before the mapping loop throws, `failRun(runId, jobId, summary)` writes `status='failed'` to both `flow_run` and `job_queue`, plus a `'flow.failed'` outbox event.

[↑ Back to top](#table-of-contents)

## Inline runs

`runFlowInline(jobId)` is the same as `runJobById(jobId, 'inline')`. The API exposes it as `POST /flows/:id/run?env=DEV&inline=true`. It is used by:

- The "Run now (DEV)" button in the UI, so the user gets the run result back in the same response.
- The test suite, so tests can assert flow outcomes without polling.
- Dead-letter reprocess, so the new run completes before the API responds (and the original dead-letter row gets archived with `reprocessed_run_id` set).

Otherwise the regular worker job loop picks it up.

[↑ Back to top](#table-of-contents)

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

with these supporting types (in `src/engine/types.ts`):

```ts
export interface SourceRecord {
  sourcePk: string;        // stable source primary key
  payload: Record<string, unknown>;
  version?: string | null; // source row version / updated_at, when known
}

export interface LoadResult {
  status: "succeeded" | "failed" | "skipped";
  remoteId?: string | null;
  remoteVersion?: string | null;
  error?: string | null;
}

export interface ResolvedConfig {
  baseUrl: string | null;
  envVarName: string | null;     // for credential read
  pathOrResource: string | null;
  authMethod: string | null;
  paginationModel: string | null;
  mechanism: string;
  rawEndpoint: Record<string, unknown>;
}

export interface ConnectorContext {
  projectId: number;
  flowId: number;
  environmentId: number;
  endpointId: number;
  source: ResolvedConfig;
  target: ResolvedConfig;
}
```

The minimal interface is the point. Adding a SOAP connector means implementing four methods; the engine doesn't care how SOAP envelopes get built.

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

If the engine encounters an endpoint with `mechanism='soap'` today, `validateConfig` returns errors and the run fails fast. To enable a mechanism, replace the stub with a real implementation — see [Adding a new connector](#adding-a-new-connector) below.

[↑ Back to top](#table-of-contents)

## Built-in connectors

### REST (`src/engine/connectors/RestConnector.ts`)

A deliberately minimal REST connector that matches the seed stub services' shape. It exists to exercise the full pipeline and serve as the working example for real-world replacements.

- **`validateConfig`**: requires `baseUrl` and `pathOrResource`.
- **`preflight`**: `GET {baseUrl}/health`. Returns `ok: true` on 2xx, `ok: false` with the status code otherwise.
- **`extract`**:
  - `GET {baseUrl}{pathOrResource}` with `x-api-key: ${process.env[envVarName]}` if set.
  - Expects `{ items: [...] }`. Yields one `SourceRecord` per item with `sourcePk = item.id ?? item.externalId` and `version = item.version`.
- **`load`**:
  - `POST {baseUrl}{pathOrResource}/upsert` with the transformed JSON body.
  - On 2xx: returns `{ status: "succeeded", remoteId: body.id, remoteVersion: body.version }`.
  - On network error or non-2xx: returns `{ status: "failed", error: ... }` (the engine will write a `dead_letter` row).

Real REST APIs are more diverse than the stub. To support paginated GETs, change the `extract` generator to follow `next`/`Link` headers or use a `?page` cursor depending on `cfg.paginationModel`. To support more auth methods, branch on `cfg.authMethod` and inject the right headers.

### Webhook (`src/engine/connectors/WebhookConnector.ts`)

Source-only. The handler at `POST /webhooks/:projectId/:endpointId` enforces `x-imp-webhook-secret` and enqueues a job with `payload_json` = the inbound body. When the engine runs that job, the webhook connector's `extract`:

- Looks up the most recent ready/running job for the flow that has a non-null `payload_json`.
- Pulls `idempotency_key_jsonpath` from the source endpoint config (e.g. `$.id`).
- Reads the value at that JSON path from the payload — that's the `sourcePk`.
- Yields one `SourceRecord` with `{ sourcePk, payload, version: null }`.

`load` always returns `{ status: "skipped" }`. Webhook flows pair with a REST load on the target endpoint; the lifecycle picks the right load connector based on the mapping's target endpoint mechanism.

`validateConfig` requires the source endpoint to have `idempotency_key_jsonpath` set; the readiness check requires the same so this never fails at run time.

### NotImplemented stubs

`src/engine/connectors/NotImplemented.ts` provides `SoapConnector`, `GraphQLConnector`, `SftpConnector`, `MqConnector`, `DbConnector`. Their `validateConfig` returns an error like `"soap connector not implemented"`. They satisfy the interface so TypeScript is happy and the engine's switch through mechanism types stays exhaustive; replacing one with a real impl is a drop-in change.

[↑ Back to top](#table-of-contents)

## The transform DSL

`buildTransformForMapping(mappingId)` in `src/engine/transform.ts` produces a pure function `apply(source) -> { ok, out } | { ok: false, errors }` from one `data_mapping` row and its `field_rule` rows.

For each rule, in ordinal order:

1. Read the value: `rule.source_field === '*' ? source : source[rule.source_field]`.
2. If the value is null / undefined / empty string and `default_if_empty` is set, substitute the default.
3. Apply the operator.
4. If `rule.required` and the result is null or empty string, append an error.
5. Assign to `out[rule.target_field]`.

After all rules, handle `unmapped_field_policy`:

- `ignore` — drop any source field not used by any rule.
- `store` — pass them through to `out` unchanged.
- `error` — append an error listing unmapped fields.

Return `{ ok: false, errors }` if any errors were appended, otherwise `{ ok: true, out }`.

### Operators

| Operator | What it does | `transform_args` shape | Example |
|---|---|---|---|
| `copy` | Pass through unchanged | — | `id → externalId` |
| `trim` | `String#trim()` (string-typed values only) | — | strip whitespace from `email` |
| `upper` / `lower` | `toUpperCase` / `toLowerCase` (string-typed) | — | normalise `currency` to `USD` |
| `constant` | Always emit the configured literal | `{ value: "active" }` | hard-code `status` to `"active"` |
| `concat` | Read several source fields, join with separator | `{ parts: ["first","last"], sep: " " }` | build `fullName` from `first` + `last` |
| `coerce` | Cast to `number`, `string`, `boolean`, or `date` (ISO-8601) | `{ type: "number" }` | string `"42"` → number `42`. For `date`, `new Date(v).toISOString()` |
| `enum_lookup` | Translate via a named table in `enum_lookups_json` | `{ table: "status" }` | with `enum_lookups_json = { status: { A: "active", I: "inactive" } }`, `"A"` → `"active"` |
| `json_path` | Read a nested value via dotted JSON path (`$.a.b.c`) | `{ path: "$.address.city" }` | pull a value out of a nested webhook payload |

Unknown operators fall through as "leave the value alone" with a warning at run time. This is forgiving on purpose — adding a new operator shouldn't break flows that haven't been updated yet.

### `enum_lookups_json`

`data_mapping.enum_lookups_json` is a JSON object of translation tables, keyed by table name. Each table is a flat object of `{ source_value: target_value }`. A field rule references a table by name in `transform_args.table` (defaulting to the source field name).

```json
{
  "status":   { "A": "active", "I": "inactive" },
  "currency": { "EUR": "EUR", "USD": "USD", "ZAR": "ZAR" }
}
```

This is the right place to encode "the CRM stores status as `A`/`I`, the Billing system expects `active`/`inactive`" — declarative, visible in the UI, audited, and per-mapping.

### What a transform never does

- It does not call out to the network or the DB. `apply()` is pure.
- It does not have access to the *target* current state. If you need "merge with target", that's a job for the connector (or a future `xref_table` unique-key strategy).
- It does not validate ranges or business rules. Use the `error_handling_policy` and `business_rule` tables to document them; enforcement is the connector's job.

[↑ Back to top](#table-of-contents)

## Idempotency

`computeIdempotencyKey({ flowId, sourceSystemId, sourcePk, sourceVersion })` in `src/engine/idempotency.ts`:

```ts
sha256(`${flowId}|${sourceSystemId}|${sourcePk}|${sourceVersion ?? ""}`)
```

returned as a 64-char hex string. Stored on both `record_sync_log` and `dead_letter` with a UNIQUE index on `record_sync_log.idempotency_key` (and an index on `dead_letter.idempotency_key`).

Three consequences worth internalising:

1. **Re-running a flow is safe**: the second run sees `record_sync_log` rows with `status='succeeded'` and skips them. Counts come out as `skipped`, not `succeeded`.
2. **Reprocessing a dead letter is safe**: the new run computes the same key, sees the same `record_sync_log` row if there was partial success on a later mapping, and short-circuits there. Only the actually-failed record gets re-attempted.
3. **`sourceVersion` matters when sources change**: if a source row's `version` (or `updated_at`) is included in the key, an updated source record gets a *new* key, so the target gets re-loaded with the new value. If `sourceVersion` is omitted, the key is "this record, ever", and updates after a successful load won't be propagated.

The REST connector defaults `sourceVersion` to `item.version` when present, `null` otherwise. The Webhook connector defaults to `null` (webhooks already deliver new payloads under new IDs).

[↑ Back to top](#table-of-contents)

## Reconciliation

`reconcile(conn, { flowRunId, flowId, projectId })` in `src/engine/reconcile.ts` is the post-load step. The current implementation computes counts and checksums over `record_sync_log` for the run and writes a `reconciliation_report` row. The report carries `source_count`, `target_count`, `drift_count`, `source_checksum`, `target_checksum`, and a free-form `detail_json`.

A production reconciler would extend this to **re-pull** the full set of records from source and target, diff them, and report missing or mismatched rows. The data model is already there — `reconciliation_report.detail_json` is a deliberate JSON blob so a richer impl can attach as much detail as it wants.

[↑ Back to top](#table-of-contents)

## Preflight

`runPreflight(projectId, flowId, environmentId)` in `src/engine/preflight.ts` is a read-only walk of everything that *should* be true before the flow runs:

- Resolve the source and target endpoints for the flow's first mapping under this environment.
- Call `srcConnector.preflight(srcCfg)` and `dstConnector.preflight(dstCfg)`. For REST this hits `GET {baseUrl}/health`.
- For each connection on the flow:
  - Apply env overlays.
  - List joined firewall rules (both `firewall_rule_connection` and `firewall_rule_flow`).
  - List joined path intermediaries.
  - Assert the credential env var names exist in `process.env` (does not read the value).
  - List people responsible for each side.
- For the flow itself: list RACI assignments by role.

The result is a structured `PreflightReport` (status, source/dest connector checks, per-connection details, flow people, warnings, errors). A row in `preflight_report` is written for history.

Preflight is callable directly via the API (`POST /flows/:id/preflight?env=DEV`) — that's what the UI's "Preflight (DEV)" button does. It's also called from `runJobById` as the first step of every run.

[↑ Back to top](#table-of-contents)

## Worker loops

`src/worker/index.ts` runs three loops concurrently:

### Job loop

```ts
for (;;) {
  const j = await takeNextJob(WORKER_ID);
  if (!j) { await sleep(1000); continue; }
  try { await runJobById(j.id, WORKER_ID); }
  catch (e) { log.error("job failed unexpectedly", { jobId: j.id, err: ... }); }
}
```

1-second poll when there's nothing. Errors are logged and the loop continues — a failed job's `flow_run` and `job_queue` rows are already marked `failed` by `failRun`, so the worker doesn't need to clean up.

### Scheduler loop

Every 60 s, aligned to the minute boundary (`sleep(SCHED_MS - (Date.now() % SCHED_MS))`):

```ts
SELECT id, project_id, trigger_cron
  FROM flow
 WHERE archived_at_UTC IS NULL
   AND trigger_type IN ('schedule','poll')
   AND trigger_cron IS NOT NULL;
```

For each row, evaluate `shouldFireNow(cron, now)`:

| Cron | Fires when |
|---|---|
| `@minutely` | every minute |
| `@hourly` | every minute at UTC minute 0 |
| `@daily` | every minute at UTC hour 0, minute 0 |
| `*/N * * * *` | when `now.getUTCMinutes() % N === 0` |

If due, enqueue to the project's DEV environment with `triggerSource='schedule'`. (Why DEV only: in this scope, scheduled runs are dev/test triggers; promoting a scheduled run to TEST/STG/PROD is a future change — see [`development.md`](./development.md).)

The cron grammar is minimal on purpose; adding day-of-week or specific-minute patterns would mean shipping a real cron parser. The TODO is to add one when a project actually needs it.

### Outbox loop

Every 2 s:

```ts
SELECT id, topic, payload_json
  FROM outbox_event
 WHERE published_at_UTC IS NULL
 ORDER BY id LIMIT 50;
```

For each row, log it (in production: fan out to Slack / SSE / metrics / email — replace the `log.info` call). Then `UPDATE outbox_event SET published_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`.

The outbox is the right place to add "notify on flow failure" — write a webhook publisher in this loop that POSTs `'flow.failed'` payloads to a configurable URL. The engine doesn't need to know about it.

[↑ Back to top](#table-of-contents)

## Adding a new connector

1. **Pick the mechanism string** — what value will appear in `endpoint.mechanism`? `soap` is reserved; `kafka` would be a new one (you'd also add it to the `endpoint.mechanism` enum in `src/db/migrations/000X_*.sql`).

2. **Implement `src/engine/connectors/KafkaConnector.ts`**:
   ```ts
   import type { Connector } from "../types.ts";

   export const KafkaConnector: Connector = {
     name: "kafka",
     async validateConfig(cfg) { /* check baseUrl-equivalent (brokers), topic */ },
     async preflight(cfg) { /* ping broker / list topics */ },
     async *extract(ctx) { /* consume + yield SourceRecord per message */ },
     async load(ctx, { sourcePk, transformed }) { /* produce + return LoadResult */ },
   };
   ```

3. **Register it** in `src/engine/connectors/registry.ts`:
   ```ts
   import { KafkaConnector } from "./KafkaConnector.ts";
   const REG = { ..., kafka: KafkaConnector };
   ```

4. **Drive it with the test pattern** in `tests/`: define a project with a `kafka` endpoint, queue a flow, assert `record_sync_log` rows or `dead_letter` rows as appropriate. The existing tests all drive through the public REST API, so adding one for the new connector follows the same pattern.

The interface is deliberately small. If you find yourself reaching outside it (e.g. needing to share state between `extract` and `load`), use `ConnectorContext` — extend the type if necessary — rather than module-level globals.

[↑ Back to top](#table-of-contents)

## Adding a new transform operator

In `src/engine/transform.ts`, the `transformValue` switch is the home of operators. To add e.g. `slugify`:

```ts
case "slugify": {
  if (typeof v === "string") {
    v = v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
  break;
}
```

Document the operator in this file (the table above) and the `transform_args` shape, if any. Add a field rule using it in a test mapping so the test suite exercises the new path.

The `default` case in the switch falls through with no transformation, so an unknown operator left in a CONFIG is a non-blocking inconsistency, not a failure. The engine doesn't ship enforcement for "every operator referenced by a field rule must be implemented" — if your team needs that guard, add it to the readiness check in `src/validate/readiness.ts`.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
