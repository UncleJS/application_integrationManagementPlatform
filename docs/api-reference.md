# API Reference

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

The IMP API is an OpenAPI 3.x contract served by Elysia. The live spec is always authoritative:

- **Swagger UI**: `http://localhost:28601/docs` (admin session required in production)
- **Spec JSON**: `http://localhost:28601/openapi.json`

This document is a structured tour of the API — conventions, the auth flow, and the endpoints grouped by OpenAPI tag. For any payload-level question, the Swagger UI is the source of truth.

## Table of Contents

- [Conventions](#conventions)
- [The auth flow in three calls](#the-auth-flow-in-three-calls)
- [Endpoints by OpenAPI tag](#endpoints-by-openapi-tag)
- [API examples with `curl`](#api-examples-with-curl)
- [License](#license)

## Conventions

### Base path

All routes (except `/health`, `/docs`, `/openapi.json`) sit under `/api/v1`. A future v2 would mount a parallel `/api/v2` rather than mutating v1.

### Authentication

Sessions are cookie-based. After `POST /api/v1/auth/login`, the server sets an HttpOnly cookie:

```
Set-Cookie: imp_session=<64-hex>; Path=/; HttpOnly; SameSite=Lax[; Secure]
```

The `Secure` flag is added in production (`IMP_NODE_ENV=production`). The session row in `app_session` carries `expires_at_UTC` (12 hours from creation) and a nullable `revoked_at_UTC`. A request that omits the cookie, sends an unknown cookie, or sends a revoked/expired session gets `401 Unauthorized`.

Every protected route runs through `authPlugin()` in `src/api/auth.ts`, which loads the actor and attaches it to the request context. Routes that mutate write actions then call `requireRole(actor, "admin", "editor")` (or similar) to gate by role.

### Roles

| Role | Read | Create / Update / Link | Archive / Restore project, redact, modify users |
|---|---|---|---|
| `viewer` | yes | no | no |
| `editor` | yes | yes | no |
| `admin` | yes | yes | yes |

The bootstrap admin user is created by `scripts/bootstrap-admin.ts` from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` on first start.

### Request ID

Pass an `X-Request-Id` header to tie multiple writes in one request together in the audit log. If absent, audit entries still get an internal request id but you won't be able to correlate them externally.

### Error model

Errors are JSON objects with a stable shape:

```json
{ "error": "human-readable message", "details": null | <object> }
```

Status codes used:

| Status | When |
|---|---|
| `400` | Validation error (Elysia / Zod schema rejected the body) |
| `401` | Missing or invalid session cookie |
| `403` | Authenticated but role insufficient |
| `404` | Entity not found (or accessible only via a different project scope) |
| `409` | DB duplicate key — typically "exactly-one Accountable" or active-stable-ID collision |
| `422` | Domain validation rejection (e.g. webhook payload missing the idempotency key) |
| `500` | Unhandled error (logged with no detail returned) |

A `HttpError` subclass in `src/shared/errors.ts` controls status + message; anything else is caught by Elysia's `onError` and returned as a 500.

### Pagination

List endpoints that can grow unbounded accept `?limit=<n>&offset=<n>`. Defaults vary per endpoint (see each section). Maxima are enforced server-side:

- Most lists: default 1000, max 5000.
- `GET /flows/:id/runs`: default 50, max 500.
- `GET /flow-runs/:id/records`: default 1000, max 10000.

Pagination is via `parsePagination` + `pageClause` in `src/api/pagination.ts`. The shape is intentionally minimal; ordering is fixed per endpoint (typically `ORDER BY id DESC` or by a timestamp).

### Archive vs delete

There is no `DELETE` verb in this API. Every "remove" is `POST /<entity>/:id/archive`; every "undelete" is `POST /<entity>/:id/restore`. The lists you read normally return both active and archived rows so the UI can toggle visibility; clients filter on `archived_at_UTC`.

[↑ Back to top](#table-of-contents)

## The auth flow in three calls

```sh
# 1. Log in
curl -i -X POST http://localhost:28601/api/v1/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"admin@example.com","password":"admin"}'
# response: 200 + Set-Cookie: imp_session=...

# 2. Use the cookie
curl http://localhost:28601/api/v1/auth/me \
  --cookie "imp_session=<value-from-set-cookie>"
# response: { "kind":"user", "userId":1, "email":"admin@example.com", "role":"admin" }

# 3. Log out
curl -i -X POST http://localhost:28601/api/v1/auth/logout \
  --cookie "imp_session=<value-from-set-cookie>"
# response: 204; the session row's revoked_at_UTC is set
```

`src/seed/client.ts` shows the same flow in TypeScript via the `ImpClient` class used by `scripts/seed-acme.ts`.

[↑ Back to top](#table-of-contents)

## Endpoints by OpenAPI tag

The list below mirrors the tags declared in `src/api/server.ts`. Method + path + brief intent; for request/response shapes see the Swagger UI.

### `auth`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/auth/login` | (public) | Verify password, issue session, set `imp_session` cookie |
| `POST` | `/auth/logout` | any | Revoke the current session |
| `GET` | `/auth/me` | any | Return the current actor |

### `projects`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects` | any | List projects (including archived; UI filters) |
| `GET` | `/projects/:projectId` | any | Get one project |
| `POST` | `/projects` | editor+ | Create project; auto-issues `PROJ-NN`, seeds 4 environments + default `error_handling_policy` |
| `PATCH` | `/projects/:projectId` | editor+ | Update project metadata |
| `POST` | `/projects/:projectId/archive` | admin | Archive |
| `POST` | `/projects/:projectId/restore` | admin | Restore |

### `environments`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/environments` | any | List environments (DEV/TEST/STG/PROD) |
| `POST/PATCH/...` | `/projects/:projectId/environments-crud` | editor+ | Generic CRUD for editing the env list (rename, add a new env code, archive) |

### `people` and `raci`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST` | `/projects/:projectId/people` | viewer / editor+ | Manage people in the project |
| `PATCH/archive/restore` | `/people/:id` | editor+ | Update / lifecycle |
| `GET/POST` | `/projects/:projectId/project-people` | viewer / editor+ | Per-project role labels (sponsor, BA, ...) |
| `GET/POST` | `/projects/:projectId/raci` | viewer / editor+ | RACI assignments (R/A/C/I per work item) |
| `PATCH/archive/restore` | `/raci/:id` | editor+ | Update / lifecycle |

A duplicate Accountable on the same work item triggers `409 Conflict`.

### `systems`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/systems` | any | List systems |
| `GET` | `/systems/:systemId` | any | Get system |
| `POST` | `/projects/:projectId/systems` | editor+ | Create; issues `SYS-A`, `SYS-B`, ... |
| `PATCH` | `/systems/:systemId` | editor+ | Update |
| `POST` | `/systems/:systemId/archive`, `/restore` | editor+ | Lifecycle |
| `GET/POST` | `/systems/:systemId/people` | viewer / editor+ | Per-system role bindings (business owner, SME, ...) |

### `endpoints`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/systems/:systemId/endpoints` | any | List endpoints (ordered by `local_seq`) |
| `GET` | `/endpoints/:id` | any | Get endpoint |
| `POST` | `/systems/:systemId/endpoints` | editor+ | Create; auto-issues local seq → `SYS-X.E<n>` |
| `PATCH` | `/endpoints/:id` | editor+ | Update |
| `POST` | `/endpoints/:id/archive`, `/restore` | editor+ | Lifecycle |
| `GET/POST` | `/endpoints/:id/overlays` | viewer / editor+ | Per-env `base_url` overrides |

### `connections`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/connections` | any | List |
| `GET` | `/connections/:id` | any | Get |
| `POST` | `/projects/:projectId/connections` | editor+ | Create; issues `CONN-NN` |
| `PATCH/archive/restore` | `/connections/:id` | editor+ | Update / lifecycle |
| `GET/POST` | `/connections/:id/overlays` | viewer / editor+ | Per-env overrides (`source_host`, `dest_host`, `ports`) |
| `GET/POST` | `/connections/:id/people` | viewer / editor+ | Attach people (firewall_engineer, security_approver, ...) |

### `mappings` and `field-rules`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/mappings` | any | List |
| `GET` | `/mappings/:id` | any | Get |
| `POST` | `/projects/:projectId/mappings` | editor+ | Create; issues `MAP-NN` |
| `PATCH/archive/restore` | `/mappings/:id` | editor+ | Update / lifecycle |
| `GET/POST` | `/mappings/:id/field-rules` | viewer / editor+ | List / add field rules |
| `PATCH/archive/restore` | `/field-rules/:id` | editor+ | Update / lifecycle |

See [`engine.md`](./engine.md#the-transform-dsl) for the operator reference for a field rule's `transform` + `transform_args`.

### `sor`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST` | `/projects/:projectId/sor-entries` | viewer / editor+ | List / create SoR entries; one active per entity |

A second active SoR row for the same `(project, entity)` triggers `409`.

### `firewall`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST` | `/projects/:projectId/firewall-rules` | viewer / editor+ | List / create rules; issues `FW-NN` |
| `PATCH/archive/restore` | `/firewall-rules/:id` | editor+ | Update / lifecycle |
| `POST` | `/firewall-rules/:id/connections` | editor+ | Link a rule to a connection |
| `POST` | `/firewall-rules/:id/flows` | editor+ | Link a rule to a flow |
| `GET/POST` | `/firewall-rules/:id/overlays` | viewer / editor+ | Per-env `status` / `change_ref` / `notes` |

### `credentials`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST` | `/projects/:projectId/credential-locations` | viewer / editor+ | Manage credential pointers (env var names, vault paths) |
| `PATCH/archive/restore` | `/credential-locations/:id` | editor+ | Update / lifecycle |
| `GET/POST` | `/credential-locations/:id/overlays` | viewer / editor+ | Per-env override |

No endpoint ever returns a secret value. The DB only stores `env:VAR_NAME` (or another store address); the engine reads `process.env` at run time.

### `path`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST` | `/projects/:projectId/path-intermediaries` | viewer / editor+ | Egress proxies, gateways, bastions, etc. |
| `PATCH/archive/restore` | `/path-intermediaries/:id` | editor+ | Update / lifecycle |
| `POST` | `/path-intermediaries/:id/targets` | editor+ | Attach to connection / endpoint / flow |

### `requirements`

Free-text scoping artefacts (FR-NN / NFR-NN / BR-NN) and the per-project `error_handling_policy`. Same CRUD shape as the other entity tabs:

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET/POST/PATCH/...` | `/projects/:projectId/functional-reqs` | viewer / editor+ | FR-NN |
| `GET/POST/PATCH/...` | `/projects/:projectId/non-functional-reqs` | viewer / editor+ | NFR-NN |
| `GET/POST/PATCH/...` | `/projects/:projectId/business-rules` | viewer / editor+ | BR-NN |
| `GET/POST/PATCH/...` | `/projects/:projectId/error-handling` | viewer / editor+ | The single per-project policy row |
| `GET/POST/PATCH/...` | `/projects/:projectId/open-questions` | viewer / editor+ | Open questions log |
| `GET/POST/PATCH/...` | `/projects/:projectId/assumptions` | viewer / editor+ | Assumptions log |
| `GET/POST/PATCH/...` | `/projects/:projectId/risks` | viewer / editor+ | Risks register |
| `GET/POST/PATCH/...` | `/projects/:projectId/glossary` | viewer / editor+ | Project glossary |

### `flows`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/flows` | any | List |
| `GET` | `/flows/:id` | any | Get |
| `POST` | `/projects/:projectId/flows` | editor+ | Create; issues `FLOW-NN` |
| `PATCH/archive/restore` | `/flows/:id` | editor+ | Update / lifecycle |
| `GET` | `/flows/:id/connections` | any | List connections used (with stable_id + name) |
| `POST` | `/flows/:id/connections` | editor+ | Link a connection with optional `ordinal` |
| `GET` | `/flows/:id/mappings` | any | List mappings used (with stable_id + entity) |
| `POST` | `/flows/:id/mappings` | editor+ | Link a mapping with optional `ordinal` |

Body for create:

```json
{
  "name": "Nightly Customer sync",
  "direction": "a_to_b",
  "triggerType": "schedule",
  "triggerCron": "@daily",
  "operationTypes": "upsert",
  "deletePropagation": "none",
  "expectedVolume": 1000,
  "notes": "CRM Customer upsert into Billing."
}
```

For webhook flows, set `triggerType: "webhook"` and `triggerEndpointId: <endpoint id with idempotency_key_jsonpath set>`.

### `validate`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/projects/:projectId/validate` | any | Run the readiness check; returns `ReadinessReport` |

The report shape (`src/validate/readiness.ts`):

```json
{
  "projectId": 7,
  "status": "ready" | "warnings" | "blocked",
  "findings": [
    { "severity": "error" | "warning", "entityType": "system",
      "entityId": 12, "entityRef": "SYS-A",
      "rule": "system.endpoints.min1",
      "message": "system SYS-A has no endpoints" }
  ],
  "counts": { "errors": 1, "warnings": 0 },
  "flows": [
    { "flowId": 4, "flowStableId": "FLOW-01", "ready": true, "reasons": [] }
  ]
}
```

Rules emitted (see `src/validate/readiness.ts`):

| `rule` | Severity | What it means |
|---|---|---|
| `project.systems.min2` | error | Project has fewer than 2 active systems |
| `system.base_url.recommended` | warning | A system has no `base_url` set |
| `system.auth_method.recommended` | warning | A system has no `auth_method` set |
| `system.endpoints.min1` | error | An active system has no active endpoints |
| `connection.source_endpoint.active` | error | A connection points at an archived source endpoint |
| `connection.dest_endpoint.active` | error | A connection points at an archived destination endpoint |
| `mapping.unique_key.source_field.required` | error | Mapping uses `source_field` strategy without `source_unique_field` |
| `sor.entity.required` | error | An entity in a mapping has no SoR entry |
| `flow.ready` | error | A flow has no mappings, no connections, or mismatched trigger config |
| `raci.project.accountable.required` | error | An `approved` project has no Accountable person |

### `preflight`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/flows/:id/preflight?env=DEV` | any | Run preflight; writes `preflight_report`; returns report |
| `GET` | `/flows/:id/preflight-reports` | any | List recent reports |

The returned `PreflightReport` carries source/dest connector check status, per-connection details (firewall rules, path intermediaries, credential presence, people), flow people (RACI), and arrays of warnings + errors.

### `run`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/flows/:id/run?env=DEV&inline=true` | any | Enqueue (and optionally execute synchronously) |
| `GET` | `/flows/:id/runs` | any | List recent runs (default 50, max 500) |
| `GET` | `/flow-runs/:id` | any | Get a run with its `flow_run_step` rows |
| `GET` | `/flow-runs/:id/records` | any | List `record_sync_log` rows (default 1000, max 10000) |

`inline=true` (the default) runs the job synchronously and returns the `flow_run` row in the response — useful for tests and the "Run now" UI button. `inline=false` enqueues only; the worker picks it up.

### `dead-letter`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/dead-letter?archived=false&flowId=<n>` | any | List failed records (default 500, max 5000) |
| `POST` | `/dead-letter/:id/reprocess` | editor+ | Enqueue a reprocess job; runs inline; archives the original DL row with `reprocessed_run_id` |

Reprocessing reuses the original `idempotency_key`, so any partial work that already succeeded on another mapping short-circuits.

### `reconcile`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/reconciliations` | any | List `reconciliation_report` rows |
| `GET` | `/flows/:id/reconciliations` | any | Filter by flow |

### `audit`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/audit?entityType=<type>` | any | List `audit_entry` rows scoped to entities in the project (joined via entity tables) |

The audit feed includes `before_json`, `after_json`, `actor_user_id`, `actor_label`, `action`, `request_id`, `occurred_at_UTC`. The UI lets you filter by entity type and renders a diff view.

### `webhooks`

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/webhooks/:projectId/:endpointId` | (public, secret-gated) | Enqueue + run a webhook-triggered flow |

The contract:

- Endpoint must have `mechanism='webhook'` and `idempotency_key_jsonpath` set.
- A flow with `trigger_type='webhook'` and `trigger_endpoint_id=<this endpoint>` must exist and be active.
- Header `x-imp-webhook-secret: <IMP_WEBHOOK_SHARED_SECRET>` is required when the env var is set.
- Optional header `x-imp-environment: DEV|TEST|STG|PROD` (default DEV).
- Body is JSON. The connector reads the `idempotency_key_jsonpath` value from it to compute the `sourcePk`.
- Response: `{ "jobId": <n>, "runId": <n>, "ok": true }` after inline execution.

This route is mounted **outside** `authPlugin()` because callers are external systems, not user sessions. Authentication is the shared-secret header. In a production deployment you'd swap to per-endpoint secrets stored as `credential_location` rows of type `shared_secret`.

[↑ Back to top](#table-of-contents)

## API examples with `curl`

### List projects

```sh
curl -s http://localhost:28601/api/v1/projects \
  --cookie "imp_session=$IMP_SESSION" \
  | jq '.[] | {id, stable_id, name, status}'
```

### Create a system in an existing project

```sh
curl -s -X POST "http://localhost:28601/api/v1/projects/$PID/systems" \
  -H "content-type: application/json" \
  --cookie "imp_session=$IMP_SESSION" \
  -d '{"name":"My CRM","role":"source","hosting":"saas","authMethod":"api_key","baseUrl":"http://localhost:28602","sorFor":"Customer"}'
```

### Trigger a flow synchronously and read the run

```sh
curl -s -X POST "http://localhost:28601/api/v1/flows/$FID/run?env=DEV&inline=true" \
  --cookie "imp_session=$IMP_SESSION" \
  | jq '.run | {id, status, records_total, records_succeeded, records_failed, records_skipped}'
```

### Send an inbound webhook

```sh
curl -s -X POST "http://localhost:28601/webhooks/$PID/$EID" \
  -H "content-type: application/json" \
  -H "x-imp-webhook-secret: $IMP_WEBHOOK_SHARED_SECRET" \
  -H "x-imp-environment: DEV" \
  -d '{"id":"o-9001","customerId":"c-1001","total":"42.50","currency":"usd","status":"paid"}'
```

### Reprocess a dead-letter row

```sh
curl -s -X POST "http://localhost:28601/api/v1/dead-letter/$DLID/reprocess" \
  --cookie "imp_session=$IMP_SESSION" \
  | jq
```

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
