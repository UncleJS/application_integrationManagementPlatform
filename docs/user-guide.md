# User Guide

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

This guide walks through the IMP web UI screen-by-screen using the seeded **ACME Sync** project as the worked example. Whatever your role — project manager, integration designer, platform operator, or webhook sender — there is a section for you. If you want the conceptual model behind the screens first, read [`concepts.md`](./concepts.md); if you want the API surface for any of the actions described here, read [`api-reference.md`](./api-reference.md).

Throughout: tab names use **bold**; field names use *italics*; UI buttons and pill labels use ` `, e.g. `Run now (DEV)` or `ready`. Stable IDs (`PROJ-NN`, `SYS-A`, `FLOW-01`, ...) appear verbatim.

## Table of Contents

- [0. Before you start](#0-before-you-start)
- [1. Sign in and the project list](#1-sign-in-and-the-project-list)
- [2. Creating a new project](#2-creating-a-new-project)
- [3. Tour of the project shell](#3-tour-of-the-project-shell)
- [4. Filling in the model, tab by tab](#4-filling-in-the-model-tab-by-tab)
- [5. Validate — the readiness check](#5-validate-the-readiness-check)
- [6. Flows — creating and configuring](#6-flows-creating-and-configuring)
- [7. Preflight on DEV](#7-preflight-on-dev)
- [8. Run now (DEV)](#8-run-now-dev)
- [9. Triggering flows](#9-triggering-flows)
- [10. Dead-letter](#10-dead-letter)
- [11. Audit](#11-audit)
- [12. Archiving and restoring entities](#12-archiving-and-restoring-entities)
- [13. Project-manager checklist (sign-off)](#13-project-manager-checklist-sign-off)
- [What's not in this guide](#whats-not-in-this-guide)
- [License](#license)

## 0. Before you start

```sh
git clone <your-fork>
cd application_integrationManagementPlatform
cp .env.example .env
./dev.sh up        # build image, install Quadlet, start pod
./dev.sh seed      # POST the ACME sample project through the public REST API
```

Then open <http://localhost:28600>. The login defaults from `.env.example` are `admin@example.com` / `admin`. Change them in `.env` for anything beyond a throwaway demo.

After `./dev.sh seed` completes, you'll have one project named **ACME Sync \<timestamp\>** with 3 systems, 5 endpoints, 3 connections, 3 mappings (one of them deliberately broken), 3 flows, 1 firewall rule, RACI assignments, and credential locations. Re-running `./dev.sh seed` creates a *new* project — the original one stays.

If something doesn't look like the screenshots in your head, run `./dev.sh logs` in another terminal to see what the API + worker are doing.

[↑ Back to top](#table-of-contents)

## 1. Sign in and the project list

After login you land on **Projects** (`/projects`).

- The list shows every project, including archived ones. The `Show archived` toggle at the top right hides or reveals them. The badge next to it counts archived rows.
- Each row carries `ID` (the stable ID, `PROJ-NN`), `Name`, `Status` (`draft` / `in_review` / `approved`), `Created`, and per-row actions (Edit, Archive, Restore).
- Clicking a project row navigates into it.
- The **New project** button opens an inline form: *Name*, *Status*, *Problem statement*, *Desired outcome*, *Scope*, *Out of scope*. On submit, IMP assigns the next `PROJ-NN`, creates 4 environments (DEV, TEST, STG, PROD) and a default `error_handling_policy`, then navigates into the project.

Project managers usually start here: a project = one integration program. Treat the *Problem statement* / *Desired outcome* / *Scope* / *Out of scope* fields as your single source of truth for that program's scope.

[↑ Back to top](#table-of-contents)

## 2. Creating a new project

From the **New project** form:

- *Name* must be unique among **active** projects. (You can have an archived `PROJ-01: ACME Sync` and create a new active one with the same name.)
- *Status* defaults to `draft`. Move to `in_review` when scope is signed off internally; to `approved` when ready to validate. (When `approved`, the readiness check enforces an Accountable person on the project itself; see §13.)
- *Problem statement*, *Desired outcome*, *Scope*, *Out of scope* — free text. Use them as your scoping doc.

On submit, the URL becomes `/projects/<id>` and you're inside the project shell.

[↑ Back to top](#table-of-contents)

## 3. Tour of the project shell

Inside any project you see 16 tabs in this order:

1. **Overview** — counts of systems, flows, recent runs.
2. **Systems** — the participating applications.
3. **Mappings** — entity-to-entity flows.
4. **Flows** — pipelines that run.
5. **Connections** — network paths between endpoints.
6. **Firewall** — tracked ACL entries.
7. **Credentials** — env var pointers to secrets.
8. **SoR** — system-of-record entries.
9. **Path** — egress proxies, gateways, bastions.
10. **People** — humans involved.
11. **Functional reqs** — `FR-NN`.
12. **Non-functional** — `NFR-NN`.
13. **Business rules** — `BR-NN`.
14. **Validate** — readiness check.
15. **Dead-letter** — failed records.
16. **Audit** — change log.

The order reflects the "natural fill" order: define systems → describe how they map data → connect them into flows → describe the supporting infrastructure → document context → operate.

Every tab follows the same shape: a list with `Show archived` toggle and a "New \<entity\>" button; clicking a row opens an inline edit card; archive/restore are per-row actions. The mental model is the same everywhere; you only need to learn the *fields*.

[↑ Back to top](#table-of-contents)

## 4. Filling in the model, tab by tab

The walkthrough below uses ACME values — what `./dev.sh seed` already populated. Open ACME in one window and follow along.

### 4.1 People

The ACME seed populates 6 people:

| Name | Role | Org |
|---|---|---|
| Ada Sponsor | sponsor | ACME |
| Bob Lead | lead_engineer | ACME |
| Cara CRM SME | system_sme | ACME |
| Dan Billing SME | system_sme | ACME |
| Eve Net Eng | firewall_engineer | ACME |
| Frank Sec | security_approver | ACME |

Required field is *Full name*. Optional: *Email*, *Phone*, *Channel* (Slack/Teams handle), *Org*, *Department*, *Notes*. Use *Notes* for "their area of knowledge" — e.g. "Owns the CRM side" — so SMEs are searchable later.

PII redaction is in-place via the `redacted_at_UTC` column (set with SQL — see [`operations.md`](./operations.md#pii-redaction)). Archive vs redact: archive hides the row; redact also overwrites the personal fields. Either way the row stays so RACI and audit history don't break.

### 4.2 Systems

Three ACME systems:

- **ACME CRM** (`SYS-A`) — source, SaaS, API key auth, base URL `http://localhost:28602`, SoR for `Customer`
- **ACME Billing** (`SYS-B`) — target, SaaS, API key auth, base URL `http://localhost:28603`, SoR for `Invoice`
- **ACME Notifier** (`SYS-C`) — target, base URL `http://nonexistent.acme.test` (deliberately unreachable, to demonstrate dead-letter)

The form fields are:

- *Name* (required)
- *Role*: `source`, `target`, or `both`
- *Vendor*, *Product*, *Version* (free text)
- *Hosting*: `saas` / `on_prem` / `private_cloud` / `hybrid`
- *Auth method*: `api_key` / `oauth2` / `basic` / `mtls` / `saml` / `token` / `none`
- *Base URL*, *API doc URL*
- *Rate limit notes* (free text)
- *Sandbox available* (checkbox)
- *SoR for* (free text, comma list) — documentary; the formal SoR entries live in the **SoR** tab
- *Notes*

The system's stable ID is auto-issued (`SYS-A`, then `SYS-B`, ..., wrapping `SYS-Z` → `SYS-AA`). You can't change it after creation.

The readiness check requires **≥2 active systems** before any flow can run. With only one system there's no integration to do.

Expanding a system row reveals an endpoint panel — see §4.3.

### 4.3 Endpoints (nested under Systems)

Endpoints aren't a top-level tab; they're managed inside their parent system's expanded row. The dotted stable ID format is `<system>.E<local seq>`, e.g. `SYS-A.E1`.

ACME's endpoints:

- `SYS-A.E1` — *List customers* — `rest GET /customers`, no pagination, no delta
- `SYS-A.E2` — *Order webhook in* — `webhook SUBSCRIBE /webhooks/orders`, `idempotency_key_jsonpath = $.id`
- `SYS-B.E1` — *Upsert customer* — `rest POST /customers`
- `SYS-B.E2` — *Upsert order* — `rest POST /orders`
- `SYS-C.E1` — *Notify order* — `rest POST /orders` (broken)
- `SYS-A.E3` — *Upsert order* (the order webhook flow's target endpoint on CRM)

The form fields are:

- *Name* (required)
- *Mechanism* — see [Connectors](./engine.md#built-in-connectors). For v1, `rest` and `webhook` are functional; the others are NotImplemented stubs.
- *Operation* — `GET`/`POST`/`PUT`/`DELETE`/`SUBSCRIBE`/`PUBLISH`/`QUERY`
- *Path or resource* — e.g. `/customers`
- *Auth method override* — leave blank to inherit from the system
- *Pagination model* — `none` / `offset` / `cursor` / `token` / `link_header`
- *Delta supported*, *Delta field* — for incremental extracts
- *Idempotency key JSONPath* — **required for webhook endpoints**. The webhook connector reads this path from the inbound payload to compute the source PK. ACME uses `$.id`.
- *Notes*

Per-environment overrides: each endpoint can have a `base_url` overlay per environment, set via the "Overlays" action on the row. So `SYS-A.E1` might use `http://crm.dev.acme.test` in DEV and `https://crm.acme.test` in PROD with the rest of the config unchanged.

### 4.4 Connections

Three ACME connections:

- `CONN-01` — **CRM → Billing customers** — outbound, port 28603, HTTPS. Source endpoint `SYS-A.E1`, dest endpoint `SYS-B.E1`.
- `CONN-02` — **Billing → CRM order webhook** — inbound, port 28601, HTTPS (demonstrates inbound direction).
- `CONN-03` — **CRM → Notifier orders** — outbound to `nonexistent.acme.test:443` (intentionally broken).

The form fields are:

- *Name* (required)
- *Source endpoint*, *Dest endpoint* — FK dropdowns that list endpoints across all systems in the project. The dropdown shows `SYS-X.E<n> — name`.
- *Source host*, *Source CIDR*, *Dest host*, *Dest CIDR* — network details
- *Ports* — CSV (`"443"` or `"443,8443"`)
- *Protocol* — `tcp`/`udp`/`http`/`https`/`grpc`/`amqp`/`sftp`/`custom`
- *Direction* — `outbound` or `inbound`
- *Notes*

The connection's stable ID is `CONN-NN`. People can be attached via the "People" sub-action (per-connection responsibilities like `firewall_engineer`, `security_approver`, `source_sme`, `destination_sme`, `cert_owner`, ...) with `side` set to `source` / `destination` / `network` / `both`.

Env overlays: per-environment override of `source_host`, `dest_host`, `ports`. So `CONN-01` might be `crm.dev → billing.dev` in DEV and `crm → billing` in PROD.

The readiness check requires both endpoints to be **active** (not archived). An archived endpoint with a still-active connection pointing at it is an error.

### 4.5 Mappings and field rules

Three ACME mappings:

- `MAP-01` — **Customer**: `SYS-A.E1` → `SYS-B.E1`, one-way, source unique field `id`, enum lookups `{ status: { A: "active", I: "inactive" } }`. Field rules: `id → externalId (copy, required)`, `email → email (trim)`, `fullName → fullName (trim)`, `status → status (enum_lookup, default "active")`.
- `MAP-02` — **Order**: `SYS-A.E2` (webhook) → `SYS-A.E3` (upsert order), source unique field `id`. Field rules: `id → id (copy, required)`, `customerId → customerId (copy)`, `total → total (coerce number)`, `currency → currency (upper)`, `status → status (copy)`.
- `MAP-03` — **Customer (notify)**: `SYS-A.E1` → `SYS-C.E1` (broken endpoint), source unique field `id`. Single rule `id → id (copy, required)`. Used by FLOW-03 to demonstrate dead-letter.

The mapping form fields are:

- *Entity* — free text (`Customer`, `Order`, `Invoice`). Use the same name in your SoR entry.
- *Source endpoint*, *Target endpoint* — FK dropdowns.
- *Direction* — `one_way` / `two_way`
- *Unique key strategy* — `source_field` / `target_field` / `xref_table` / `composite`
- *Source unique field*, *Target unique field*
- *Unmapped field policy* — `ignore` (drop), `store` (pass through), `error` (refuse)
- *Enum lookups JSON* — a JSON object of translation tables. e.g. `{ "status": { "A": "active", "I": "inactive" } }`
- *Notes*

Field rules are managed in the mapping's sub-panel. Each rule has:

- *Ordinal* — execution order
- *Source field*, *Target field*
- *Source type*, *Target type* — informational + used by `coerce` default
- *Transform* — one of `copy`, `trim`, `upper`, `lower`, `constant`, `concat`, `coerce`, `enum_lookup`, `json_path`. See [`engine.md`](./engine.md#the-transform-dsl) for shapes.
- *Transform args* — JSON object, shape depends on the operator
- *Required* — empty result raises an error → dead-letter
- *Default if empty* — substitute literal when source value is null / undefined / empty string
- *Notes*

A rule with *Required* set and an empty result causes the record to go to the dead-letter with `retryable=false` (the data is malformed; retry won't help). A transient connector failure during load causes a dead-letter with `retryable=true`.

### 4.6 System of record (SoR)

For every entity that appears in a mapping, exactly one system must own the truth. ACME's SoR entries:

- `Customer` → `SYS-A` (CRM), conflict policy `source_wins`
- `Order` → `SYS-B` (Billing), conflict policy `source_wins`

Form fields:

- *Entity* — must match the entity name on the mapping
- *System* — FK to a system in the project
- *Conflict policy* — `source_wins` / `target_wins` / `last_write_wins` / `field_merge` / `manual_queue`
- *Notes*

The readiness check requires every entity used by a mapping to have an SoR entry. If you map `Customer` but no system claims it, the project is blocked until you decide.

### 4.7 Firewall rules

ACME's single firewall rule:

- `FW-01` — allow CRM (source) → Billing (dest), port 28603, TCP, device `edge-fw-01`, status `verified`. Linked to `CONN-01` and `FLOW-01`.

Form fields:

- *Source host*, *Source CIDR*, *Dest host*, *Dest CIDR*, *Ports*
- *Protocol* — `tcp` / `udp` / `any`
- *Device* — which firewall? (free text)
- *Change ref* — ticket reference
- *Status* — `requested` / `open` / `verified`
- *Notes*

After creating the rule, link it to one or more connections (via "Connections" sub-action) and optionally to specific flows. Preflight will then show this rule under each connection that uses it, with its env-specific status.

Per-env overlays let you have a rule that's `requested` in DEV and `verified` in PROD without duplicating the row.

### 4.8 Credentials

ACME's credential locations:

- Connection-level on `CONN-01`: `env:IMP_SYS_A_API_KEY` (CRM), `env:IMP_SYS_B_API_KEY` (Billing)
- Connection-level on `CONN-02`: `env:IMP_WEBHOOK_SHARED_SECRET`
- Per-endpoint: `SYS-A.E1` → `IMP_SYS_A_API_KEY`, `SYS-B.E1` → `IMP_SYS_B_API_KEY`, `SYS-B.E2` → `IMP_SYS_B_API_KEY`, `SYS-A.E2` → `IMP_WEBHOOK_SHARED_SECRET`, `SYS-C.E1` → `IMP_SYS_C_API_KEY`

Form fields:

- *Connection* and/or *Endpoint* — at least one. Per-endpoint credentials are how the REST connector finds its `x-api-key` value.
- *Secret type* — `api_key` / `oauth2_client` / `basic` / `mtls_cert` / `mtls_key` / `shared_secret` / ...
- *Store location* — `env:IMP_SYS_A_API_KEY`, `vault:/imp/sys-a/key`, etc.
- *Env var name* — for `env:*` stores, denormalised for convenience
- *Rotation cadence* — e.g. "90 days"
- *Notes*

The DB never stores the secret value. To rotate: edit `.env`, `./dev.sh restart`. See [`operations.md`](./operations.md#secrets) for the rotation procedure.

Per-env overlays let DEV read `IMP_SYS_A_API_KEY_DEV` while PROD reads `IMP_SYS_A_API_KEY_PROD`.

Preflight reports for each connection whether the env var is **present** in `process.env` (without reading the value).

### 4.9 Path intermediaries

If your traffic goes through an egress proxy, an API gateway, a load balancer, a VPN concentrator, an ingress controller, a NAT, a bastion, or a service mesh, declare them here. ACME doesn't seed any (the stubs are pod-internal), but for a real integration these would all be first-class.

Form fields:

- *Component* — `egress_proxy` / `api_gateway` / `load_balancer` / `vpn` / `ingress` / `nat` / `bastion` / `mesh`
- *Role* — free text
- *Host* — where it lives
- *Notes*

After creation, attach the intermediary to specific connections / endpoints / flows via "Targets". Preflight will list them as "via \<component\> \<host\>" under each connection.

### 4.10 Requirements and business rules

These tabs are documentary — IMP doesn't enforce them at run time. They're there so a project doc is the project's runtime state, with stable IDs you can reference in commits and tickets.

- **Functional reqs** (`FR-NN`): *Statement*, *Priority* (`must` / `should` / `could` / `wont`), *Acceptance*, *Notes*.
- **Non-functional** (`NFR-NN`): *Category* (e.g. "Latency", "Throughput", "Compliance"), *Target* (e.g. "p95 < 5s"), *Notes*.
- **Business rules** (`BR-NN`): *Rule*, *Applies to* (entity name), *Conflict policy* (when rules contradict), *Notes*.

The Overview tab links to counts of each so they're visible at a glance.

There's also a single per-project **error handling policy** (no tab; managed via API or the Overview): *Retry max* (default 5), *Retry backoff* (`fixed` / `linear` / `exponential`), *Retry base ms* (default 1000), *Partial failure* (`continue` / `halt` / `rollback`), *Dead letter enabled*, *Alert threshold*, *Notification target*.

### 4.11 RACI assignments

RACI is the only matrix-style data in IMP. Every work item (`project`, `system`, `connection`, `flow`, `mapping`, ...) can have multiple R / C / I rows and **exactly one A row**, enforced at the DB level.

ACME seed:

- Project: Ada Sponsor = `A` (Accountable on the program).
- FLOW-01:
  - Bob Lead = `A`
  - Cara CRM SME = `R`
  - Frank Sec = `C`

To add a RACI assignment, you typically use the Overview's RACI panel (or the API directly):

- *Work item type* — `project` / `system` / `connection` / `flow` / `mapping` / `requirement`
- *Work item ID* — the entity ID
- *Role* — `R` / `A` / `C` / `I`
- *Person* — FK to a person
- *Notes*

A second active `A` row for the same `(work_item_type, work_item_id)` triggers a `409 Conflict` — the UI surfaces this as a red error box. The fix is either archiving the existing A or assigning to someone else.

[↑ Back to top](#table-of-contents)

## 5. Validate — the readiness check

The **Validate** tab runs the readiness check (`POST /api/v1/projects/:projectId/validate`). The result is a `ReadinessReport`:

- Top-level pill: `ready` (green), `warnings` (yellow), or `blocked` (red).
- Counts: errors and warnings.
- Findings list: each row has a `severity` pill, a `rule` code, and a human-readable message. Each rule code is stable and corresponds to one of the rules in `src/validate/readiness.ts`.
- Per-flow readiness: each flow gets a `ready` / `blocked` pill and (if blocked) a list of reasons.

Rules you'll see and how to clear them:

| `rule` | Fix |
|---|---|
| `project.systems.min2` | Add another active system. |
| `system.base_url.recommended` | Fill in the system's *Base URL*. |
| `system.auth_method.recommended` | Pick an *Auth method* for the system. |
| `system.endpoints.min1` | Add at least one endpoint to the system. |
| `connection.source_endpoint.active` | Either restore the source endpoint or repoint the connection. |
| `connection.dest_endpoint.active` | Same for the destination endpoint. |
| `mapping.unique_key.source_field.required` | Fill in *Source unique field* on the mapping, or switch strategy. |
| `sor.entity.required` | Add an SoR entry for the entity. |
| `flow.ready` | The reason text says which of {no mappings, no connections, schedule trigger needs trigger_cron, webhook trigger needs trigger_endpoint_id, webhook flow requires idempotency_key_jsonpath on its trigger endpoint} applies. |
| `raci.project.accountable.required` | Assign Accountable to a person on the project work item (only checked when status = `approved`). |

Project managers: a project is sign-off-ready when **errors = 0** and the per-flow readiness shows `ready` for every flow you intend to run. Warnings are advisory.

[↑ Back to top](#table-of-contents)

## 6. Flows — creating and configuring

The **Flows** tab lists flows in the project. Each row shows `ID`, `Name`, `Trigger`, `Cron`, `Dir`, `Vol`, `Created`. Clicking a row opens the **FlowDetail** screen (§7).

The "New flow" form fields:

- *Name* (required)
- *Direction* — `a_to_b` / `b_to_a` / `bidirectional`
- *Trigger* — `schedule` / `webhook` / `poll` / `on_demand` (required)
- *Cron (when schedule/poll)* — `@minutely` / `@hourly` / `@daily` / `*/N * * * *`
- *Trigger endpoint (when webhook)* — FK dropdown of endpoints with mechanism `webhook`. Required for webhook flows.
- *Operations* — CSV: `upsert` (default), `create`, `update`, `delete`, `read`. The engine doesn't enforce this; it's documentary.
- *Expected volume / run* — for sizing
- *Notes*

After creating the flow, you link mappings and connections. The flow's behaviour depends on those links:

- **Mappings**: each linked mapping is one extract-transform-load pipeline. Ordinal controls execution order.
- **Connections**: each linked connection represents one network hop the flow uses. Connections show up in preflight reports.

Linking is a sub-action: click into the flow → "Connections" / "Mappings" subsection → add. Or use the REST endpoints `POST /flows/:id/mappings` / `POST /flows/:id/connections`.

ACME's flows:

- `FLOW-01` *Nightly Customer sync* — `schedule @daily`, `a_to_b`, `upsert`, uses MAP-01 + CONN-01, FW-01 linked.
- `FLOW-02` *Order webhook* — `webhook` (trigger endpoint `SYS-A.E2`), `b_to_a`, uses MAP-02 + CONN-02.
- `FLOW-03` *Notify customers (intentionally failing)* — `on_demand`, `a_to_b`, uses MAP-03 + CONN-03 (broken).

[↑ Back to top](#table-of-contents)

## 7. Preflight on DEV

Inside any flow detail screen, the top right has an environment selector (DEV / TEST / STG / PROD) and two buttons: `Preflight` and `Run now`.

`Preflight` runs `POST /flows/:id/preflight?env=DEV` and renders the report below the flow header:

- A top-level pill: `ok` / `warning` / `failed`.
- Source and Dest endpoint stable IDs, with the connector's name and the result of its `preflight()` call (for REST: `GET {baseUrl}/health`).
- A per-connection breakdown:
  - The connection's stable ID and direction
  - Source host → dest host : ports
  - All firewall rules joined to this connection (with their env-specific `status`)
  - All path intermediaries on this connection (`via <component> <host>`)
  - The credential's env var name and whether it's `present` or `MISSING` in `process.env`
  - All people on this connection with their `responsibility/side` and notes
- A flat list of `warnings` and `errors`.

Reading a failed preflight:

- `Source connector: rest FAIL` → the source `/health` didn't return 2xx. Check the system's base URL and that the system is reachable from inside the dev pod.
- `credential: IMP_SYS_X_API_KEY — MISSING` → the env var isn't set. Add it to `.env` and `./dev.sh restart`.
- `FW <FW-NN> — requested` (yellow) → the firewall ticket hasn't been verified. Doesn't block the run; surfaces as a warning.

Preflight is read-only. Running it many times has no side effects beyond writing a `preflight_report` history row.

[↑ Back to top](#table-of-contents)

## 8. Run now (DEV)

`Run now` calls `POST /flows/:id/run?env=DEV&inline=true`. The flow runs synchronously, and the resulting `flow_run` row is prepended to the **Recent runs** card on the same page.

Each run row carries:

- `Run` — the flow_run id
- `Status` — `succeeded` (green) / `partial` (yellow) / `failed` (red) / `running` / `queued`
- `Trigger` — `schedule` / `webhook` / `manual` / `reprocess` / `dependency`
- `Total / OK / Fail / Skip` — record counts
- `Started`, `Finished` — datetimes in your local time

If you want to see the per-step breakdown (preflight, per-mapping extract-transform-load, reconcile), call `GET /flow-runs/:id` from the API — the UI doesn't currently render a step-level drill-down.

To trigger a flow without waiting for the worker (asynchronous): use the API with `?inline=false`, and watch the worker's job loop pick it up via `./dev.sh logs`.

[↑ Back to top](#table-of-contents)

## 9. Triggering flows

Three ways:

### 9.1 From the UI

The "Run now" button on the flow detail screen, covered above.

### 9.2 From a scheduled cron

For flows with `trigger_type='schedule'` or `'poll'` and a `trigger_cron` value, the worker's scheduler loop evaluates the cron every minute and enqueues to the DEV environment. Supported cron expressions:

- `@minutely`
- `@hourly`
- `@daily`
- `*/N * * * *` (any minute multiple of N)

Anything more elaborate (day-of-week, hour ranges) is **not** supported in this scope — see [`engine.md`](./engine.md#worker-loops). The worker enqueues to DEV regardless of the project's environment count; this is a deliberate dev-loop choice.

To verify a scheduled flow is firing, watch `./dev.sh logs` for `scheduler enqueued {"flowId":...}`.

### 9.3 From an inbound webhook

For flows with `trigger_type='webhook'`, the receiver is:

```
POST http://127.0.0.1:28601/webhooks/<projectId>/<endpointId>
Headers:
  content-type: application/json
  x-imp-webhook-secret: <IMP_WEBHOOK_SHARED_SECRET>      # when env var is set
  x-imp-environment: DEV | TEST | STG | PROD              # optional, default DEV
Body: { ... arbitrary JSON ... }
```

The receiver:

1. Verifies the shared secret if `IMP_WEBHOOK_SHARED_SECRET` is set.
2. Finds the endpoint by `(projectId, endpointId)`.
3. Finds the flow whose `trigger_endpoint_id` is this endpoint.
4. Resolves the environment from the `x-imp-environment` header (default DEV).
5. Enqueues a job with `triggerSource='webhook'` and the body as `payload_json`.
6. Runs the job inline (synchronous) so the response carries the result.

The webhook connector extracts the source PK from the payload via the endpoint's `idempotency_key_jsonpath` (e.g. `$.id`). The readiness check refuses a webhook flow whose trigger endpoint has no `idempotency_key_jsonpath` set.

A `curl` example using ACME's seeded SYS-A.E2:

```sh
curl -i -X POST "http://127.0.0.1:28601/webhooks/$PROJID/$EPID" \
  -H "content-type: application/json" \
  -H "x-imp-webhook-secret: $IMP_WEBHOOK_SHARED_SECRET" \
  -H "x-imp-environment: DEV" \
  -d '{"id":"o-9001","customerId":"c-1001","total":"42.50","currency":"usd","status":"paid"}'
```

You'll get back `{ "jobId": <n>, "runId": <n>, "ok": true }` and see a new run on the flow detail page.

[↑ Back to top](#table-of-contents)

## 10. Dead-letter

The **Dead-letter** tab lists records that failed in the last (or any) run. Columns:

- `DL #` — dead_letter row id
- `Flow` — the flow id
- `Source PK` — the stable source primary key (often `id` from the source payload)
- `Error` — what went wrong
- `Retryable` — yellow pill `yes` for transient (network) errors, red pill `no` for permanent (malformed data) errors
- `When` — when the failure was recorded
- per-row `Reprocess` button (greyed out + `Done` if already reprocessed)

ACME's seeded FLOW-03 deliberately fails (target endpoint is unreachable). After running FLOW-03 once, the **Dead-letter** tab populates with `retryable=yes` rows.

Two ways to recover:

- **Per-row Reprocess** — re-enqueues the record with `triggerSource='reprocess'`. The engine recomputes the idempotency key (same flow + source system + source PK + source version → same key), so if other records in the same payload already succeeded on a later mapping, they short-circuit on `record_sync_log`'s UNIQUE index. The original DL row is archived with `reprocessed_run_id` pointing at the new run.
- **Reprocess all** — bulk-reprocesses every active row. Failures are summarised at the top.

If the cause was a transient network failure, fix it (start the target service, restore the firewall rule), then **Reprocess**. If the cause was bad data, edit the source record upstream and either reprocess (which will re-extract on the next run) or just rerun the flow.

[↑ Back to top](#table-of-contents)

## 11. Audit

The **Audit** tab shows every mutation that touched any entity in this project: who, what, when, before, after.

Filter by entity type to narrow the feed. Clicking a row expands the before/after JSON diff. Each entry carries the actor's label (`admin@example.com`, `system:webhook`, `system:worker`), the action (`create` / `update` / `archive` / `restore` / `redact` / `run` / `reprocess` / `login` / `logout`), and the `request_id` so multiple writes from one API call group together.

This is the source of truth for "who changed this thing". Compliance / governance use it; project managers can use it to reconstruct "who last edited this mapping".

[↑ Back to top](#table-of-contents)

## 12. Archiving and restoring entities

Every entity supports the archive-only lifecycle:

- **Archive** sets `archived_at_UTC = UTC_TIMESTAMP(6)`. The row stops appearing in default lists, but stays in the DB. Any foreign-key references (RACI, audit, links) keep working.
- **Restore** sets `archived_at_UTC = NULL`. The row reappears as active.

Buttons live on each row in each tab. Use the `Show archived` toggle to see archived rows and the **Restore** button to bring them back. There's no `Delete` button anywhere; that's deliberate.

A common pattern: archive `SYS-A`, create a new `SYS-A` with the same stable ID (the active-uniqueness index allows it), and now the new system carries the same identity while the old one's history is preserved.

[↑ Back to top](#table-of-contents)

## 13. Project-manager checklist (sign-off)

Before marking a project `approved` and handing it off to operate:

1. **Scoping fields filled** — Problem statement, Desired outcome, Scope, Out of scope all have content the team agrees on.
2. **People declared** — every named role on the project plan has a `person` row, with at least an email. SMEs have non-empty *Notes* describing what they own.
3. **Systems complete** — every system has a *Base URL* and an *Auth method* set (clears the `system.base_url.recommended` / `system.auth_method.recommended` warnings).
4. **Endpoints declared** — every system has at least one endpoint. Webhook endpoints have `idempotency_key_jsonpath` set.
5. **Connections declared** — every flow has a connection covering every hop on the wire.
6. **Firewall rules tracked** — every connection that crosses a firewall has at least one `FW-NN` linked, status set per env.
7. **Credentials declared** — every connection / endpoint that needs auth has a `credential_location` row pointing at the right env var name. Preflight in PROD shows `credential: ... — present`.
8. **SoR entries** — every entity in any mapping has a single SoR entry with a chosen conflict policy.
9. **Mappings complete** — every field rule is defined, required fields are marked, enum lookups are filled in for any translated field.
10. **Flows linked** — every flow has at least one mapping and one connection, with the right ordinal.
11. **Error-handling policy reviewed** — the per-project policy reflects the team's intent (retry strategy, dead-letter on/off, notification target).
12. **RACI complete** — the project has an Accountable, and every critical flow has an Accountable.
13. **Validate is `ready`** — `errors=0`. Warnings reviewed and consciously accepted.
14. **Preflight passes in DEV** — every flow's preflight returns `ok` (or `warning` only). Run "Run now (DEV)" on each flow that has data and confirm a `succeeded` run.
15. **Audit reviewed** — the recent audit trail matches the team's expectations (no unexpected changes).
16. **Status → `approved`** — set the project's *Status*. The readiness check now additionally enforces an Accountable on the project work item.

At this point the configuration is ready to be promoted to TEST / STG / PROD. Promotion is a matter of setting env overlays (base URLs, hosts, ports, credentials, firewall statuses) for the higher environments — the CONFIG layer doesn't change.

[↑ Back to top](#table-of-contents)

## What's not in this guide

- **Splitting api / worker / web into separate prod containers** — see [`operations.md`](./operations.md#production-split).
- **Schema or connector changes** — see [`development.md`](./development.md).
- **The on-disk schema** — see [`data-model.md`](./data-model.md).
- **The flow lifecycle internals** — see [`engine.md`](./engine.md).
- **Every API endpoint shape** — see [`api-reference.md`](./api-reference.md) and the live Swagger at `/docs`.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
