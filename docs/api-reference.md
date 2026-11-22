# API Reference

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The IMP API is an OpenAPI 3.x contract served by Elysia (`src/api/server.ts`). Outside production, the live spec is the most precise reference:

- **Swagger UI**: `http://127.0.0.1:28601/docs`
- **Spec JSON**: `http://127.0.0.1:28601/openapi.json`

Both return `404` when `IMP_NODE_ENV=production`. This document covers the conventions, the security model, and the endpoints grouped by OpenAPI tag. For exact payload fields, use the Swagger UI.

## Table of Contents

- [Conventions](#conventions)
  - [Base path](#base-path)
  - [Authentication](#authentication)
  - [Roles and project membership](#roles-and-project-membership)
  - [Request ID](#request-id)
  - [Error model](#error-model)
  - [Pagination](#pagination)
  - [Create, update, and clearing fields](#create-update-and-clearing-fields)
  - [Archive vs delete](#archive-vs-delete)
  - [Project locks](#project-locks)
  - [Stable IDs](#stable-ids)
  - [CORS and Origin checks](#cors-and-origin-checks)
  - [Timestamps](#timestamps)
- [The auth flow in three calls](#the-auth-flow-in-three-calls)
- [Endpoints by OpenAPI tag](#endpoints-by-openapi-tag)
  - [`auth`](#auth)
  - [`projects` and `environments`](#projects-and-environments)
  - [`members`](#members)
  - [`people` and `raci`](#people-and-raci)
  - [`systems`](#systems)
  - [`endpoints`](#endpoints)
  - [`connections`](#connections)
  - [`mappings` and `field-rules`](#mappings-and-field-rules)
  - [`sor`, `credentials`, `path`](#sor-credentials-path)
  - [`firewall`](#firewall)
  - [`requirements`](#requirements)
  - [`flows`](#flows)
  - [`validate`](#validate)
  - [`preflight`](#preflight)
  - [`run`](#run)
  - [`dead-letter`](#dead-letter)
  - [`reconcile`](#reconcile)
  - [`audit`](#audit)
  - [`webhooks`](#webhooks)
- [API-only by design](#api-only-by-design)
- [API examples with `curl`](#api-examples-with-curl)
  - [Log in and keep the cookie](#log-in-and-keep-the-cookie)
  - [List projects](#list-projects)
  - [Export a project's design as PDF](#export-a-projects-design-as-pdf)
  - [Create a system in an existing project](#create-a-system-in-an-existing-project)
  - [Queue a run, then read it](#queue-a-run-then-read-it)
  - [Send a signed inbound webhook](#send-a-signed-inbound-webhook)
  - [Reprocess a dead-letter row](#reprocess-a-dead-letter-row)
- [License](#license)

## Conventions

### Base path

All routes sit under `/api/v1`, except `/health` (returns `{"ok":true}`), `/docs` and `/openapi.json`. A future v2 would be mounted next to it as `/api/v2`; v1 would not change.

[↑ Back to TOC](#table-of-contents)

### Authentication

Sessions are cookie based. A successful `POST /api/v1/auth/login` sets:

```
Set-Cookie: imp_session=<random token>; Path=/; HttpOnly; SameSite=Lax[; Secure]; Expires=<now + 12 h>
```

- `Secure` is set when `IMP_NODE_ENV=production` or the request arrived over HTTPS (directly or via `X-Forwarded-Proto: https`).
- The database never stores the token. `app_session.id` holds `sha256(token)`, along with `expires_at_UTC` (12 hours after login) and a nullable `revoked_at_UTC`.
- Login revokes any session cookie the client presented, so a planted session ID can't be reused (session-fixation protection).
- Logout sets `revoked_at_UTC`. Once an hour the API deletes sessions that expired or were revoked more than 7 days earlier.
- A missing, unknown, expired or revoked cookie gets `401 {"error":"unauthorized"}`.

**Login rate limit.** Failed logins are counted per client IP + email. After `IMP_LOGIN_MAX_ATTEMPTS` failures (default 10) within 15 minutes, further attempts get `429` until the window passes. A successful login clears the counter. Unknown emails are still checked against a dummy argon2 hash, so the response time doesn't reveal which accounts exist. Body limits: `email` at most 255 characters (email format), `password` 1–256 characters.

Every route after login goes through `authPlugin()` (`src/api/auth.ts`). It loads the actor from the cookie and attaches it to the request. Only the login/logout/me routes and the webhook receiver are mounted before it.

[↑ Back to TOC](#table-of-contents)

### Roles and project membership

There are two layers of authorization.

**Global role** (`app_user.role`):

| Global role | Effect |
|---|---|
| `admin` | Sees and edits every project without a membership (treated as project editor). Only admins can archive or restore a project. |
| `editor` | Can create projects. The creator automatically becomes a project `editor` member. |
| `viewer` | Can't create projects. Access depends entirely on project membership. |

**Project membership** (`project_member.role`, `editor` or `viewer`) decides what a non-admin can do inside a project:

| Action | Requirement |
|---|---|
| Read anything in a project, including `POST /projects/:projectId/validate` | Active membership (`viewer` or `editor`) |
| Create, update, link, unlink, archive or restore a project's entities; manage members | Project `editor` |
| Preflight, run, or reprocess a dead letter | Project `editor` |
| Preflight, run, or reprocess against the `PROD` environment | Project `editor` **and** global `admin` or `editor` |
| Archive or restore the project itself | Global `admin` |

What a caller sees when access is denied:

- **No membership** (or no such project/row) → `404`. A non-member can't tell a project exists.
- **A member whose role isn't enough** → `403`.
- `GET /projects` returns only the projects the caller can see (admins see all).

The bootstrap admin is created on first start by `scripts/bootstrap-admin.ts` from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` in `.env`. The API has no user-management routes; users other than the bootstrap admin have to be created in the database.

[↑ Back to TOC](#table-of-contents)

### Request ID

Send an `X-Request-Id` header (1–36 characters from `A–Z a–z 0–9 . _ : -`) to group the audit entries one request writes. Values outside that character set are dropped.

[↑ Back to TOC](#table-of-contents)

### Error model

Every error is JSON with this shape:

```json
{ "error": "message or code", "details": "optional; omitted when not needed" }
```

| Status | When | Typical `error` |
|---|---|---|
| `400` | Body isn't parseable; bad webhook header or JSON | `invalid_body`, `bad_request`, specific message |
| `401` | No valid session; wrong credentials; bad webhook signature | `unauthorized`, `invalid credentials`, `invalid webhook signature` |
| `403` | Role not enough; unsafe method with a foreign `Origin`; webhook into PROD signed with the shared fallback secret | `forbidden`, `project role 'viewer' is not permitted here`, `origin_not_allowed`, `webhook_prod_requires_endpoint_secret` |
| `404` | Missing row, unknown route, or a project the caller isn't a member of | `not_found`, `<table> #<id> not found` |
| `409` | Unique-key clash among active rows (e.g. a second Accountable); already archived or not archived; writing into an archived project or parent; a design edit in a locked or approved project; locking a locked project or unlocking an unlocked one; run conflicts | `uniqueness_violation`, `project is archived`, `project is locked by an admin`, specific message |
| `413` | Request body over the limit | `payload_too_large` |
| `422` | Schema validation failed (wrong type, missing field, non-numeric path id), or a business rule rejected the value | `validation_failed` (with `details: [{path, message}]`), specific message |
| `429` | Too many failed logins | `too many login attempts; try again later` |
| `500` | Unhandled error. Only logged on the server; no internals are returned | `internal_server_error` |
| `503` | Webhook has no secret configured | `webhook_not_configured` |

Errors are thrown as `HttpError` subclasses from `src/shared/errors.ts`. Raw SQL or driver messages are never sent to the client.

[↑ Back to TOC](#table-of-contents)

### Pagination

Every list endpoint accepts `?limit=<n>&offset=<n>`.

- `limit` defaults to **100** and is clamped to **1–1000**; `offset` defaults to 0.
- The response is a plain JSON array. There is no envelope and no total count. To get the next page, request `offset + limit`; a page shorter than `limit` is the last one.
- Ordering is always stable. Most lists use `ORDER BY <timestamp> DESC, id DESC` (for example `created_at_UTC`, `started_at_UTC`, `occurred_at_UTC`). Ordered children use `ordinal ASC, id ASC`: environments, field rules, and flow connections/mappings.

[↑ Back to TOC](#table-of-contents)

### Create, update, and clearing fields

- Bodies use camelCase (`baseUrl`); responses are the raw rows in snake_case (`base_url`).
- `PATCH` bodies are partial:
  - an **omitted** field stays unchanged;
  - **`null`** clears a nullable field;
  - a field that's required on create (a `NOT NULL` column) only accepts a value.
- On a flow, `null` for `direction`, `operationTypes` or `deletePropagation` resets the column to its default.
- Foreign keys in a body (for example `systemId`, `personId`, `triggerEndpointId`) must point at an **active row in the same project**; otherwise you get `422`. For a `personId` that means one of the project's people: an own project person, or a central (client or global) person with an active membership on the project. An archived person or membership also gives `422`.

[↑ Back to TOC](#table-of-contents)

### Archive vs delete

The API has no `DELETE` verb.

- Remove a row with `POST …/:id/archive` and bring it back with `POST …/:id/restore`. Archiving an already-archived row, or restoring an active one, returns `409`.
- Writes into an archived project or under an archived parent return `409`.
- Lists return active and archived rows together, and clients filter on `archived_at_UTC`. The exceptions are `members` and `dead-letter`, which hide archived rows unless you pass `?archived=true`, and the overlay and people lists of endpoints and connections (`/endpoints/:id/overlays`, `/connections/:id/overlays`, `/connections/:id/people`), which return only active rows.
- Link rows (flow↔connection, flow↔mapping, firewall rule↔connection/flow) are unlinked through `…/archive` routes. Archived links stay as history; linking the same pair again creates a new link row.

[↑ Back to TOC](#table-of-contents)

### Project locks

A project can be **locked** against design edits. There are three lock states, returned as the computed `lock_state` on every project row:

| `lock_state` | Set by | Removed by |
|---|---|---|
| `admin` | A platform admin, with `POST /projects/:projectId/lock` | A platform admin, with `POST /projects/:projectId/unlock` |
| `integration_manager` | The project's integration manager (or a client admin of its client, who inherits the role), with `POST …/lock` | The integration manager or a platform admin, with `POST …/unlock` |
| `approved` | Moving `status` to `approved` | Moving `status` back to `draft` or `in_review` |
| `null` | — | Not locked |

A manual lock (`admin` or `integration_manager`) wins over `approved` when both apply. Rows also carry `lock_level`, `locked_UTC`, `locked_by_user_id`, `lock_reason` and the computed `locked_by_name` (see `project` in the data model).

While a project is locked:

- **Blocked with `409`**: design edits, that is creating, updating, linking, unlinking, archiving or restoring the project's entities (systems, endpoints, connections, mappings and field rules, SoR entries, credentials, path intermediaries, flows, firewall rules, people, project roles and the project's own People roles options, RACI, requirements, environments, and so on) and `PATCH /projects/:projectId`. The body is `{ "error": "<message>", "details": { "lockState": "admin" | "integration_manager" | "approved" } }`, with one of these messages:
  - `project is locked by an admin`
  - `project is locked by an integration manager`
  - `project is approved and locked; move it back to draft or in_review to edit`
- **Still allowed**: flow runs, preflight, dead-letter reprocessing, inbound webhooks, reconciliation, access management (members, role grants, appointing the integration manager), validation, all reads, and the admin-only project archive and restore.

An approved project accepts exactly one write: a `PATCH` whose body contains only `status`, set to `draft` or `in_review`, sent by the integration manager or a platform admin. Any other field, or `status: "approved"`, returns `409`; the same move by a plain editor returns `403`. A manual lock blocks even that move until it is removed.

[↑ Back to TOC](#table-of-contents)

### Stable IDs

The server issues every stable ID inside the create transaction (`src/repo/ids.ts`, which locks a counter row in `id_sequence`). Clients never send them.

| Entity | Format | Scope |
|---|---|---|
| Project | `PROJ-01`, `PROJ-02`, … | Global |
| System | `SYS-A` … `SYS-Z`, `SYS-AA`, … | Per project |
| Connection / mapping / flow / firewall rule | `CONN-01`, `MAP-01`, `FLOW-01`, `FW-01` | Per project |
| Functional req / non-functional req / business rule | `FR-01`, `NFR-01`, `BR-01` | Per project |
| Endpoint | per-system `local_seq`, displayed as `SYS-A.E1` | Per system |

Numbers are zero-padded to at least two digits and grow past 99 (`FR-100`).

[↑ Back to TOC](#table-of-contents)

### CORS and Origin checks

- CORS is an allow-list. Only the exact origins in `IMP_CORS_ORIGINS` (comma-separated, default `http://localhost:28600`) get CORS headers, and credentials are allowed for them.
- `POST`, `PUT`, `PATCH` and `DELETE` requests that carry an `Origin` header not on that list are refused with `403 {"error":"origin_not_allowed"}` before the route runs. Requests without an `Origin` header, such as `curl` or server-to-server calls, aren't affected.
- `/api/v1/webhooks/…` is exempt from the Origin check, because webhooks are authenticated by HMAC instead.

[↑ Back to TOC](#table-of-contents)

### Timestamps

Every `*_UTC` column is stored in UTC; the database session runs with `time_zone = '+00:00'`. The API returns timestamps as ISO 8601 UTC strings (for example `2026-11-21T14:05:09.000Z`) and expects UTC on input. The web UI converts them to the viewer's local time and shows them as `yyyy-MM-dd HH:mm:ss`.

[↑ Back to TOC](#table-of-contents)

## The auth flow in three calls

```sh
# 1. Log in (password = IMP_BOOTSTRAP_ADMIN_PASSWORD from .env)
curl -i -c cookies.txt -X POST http://127.0.0.1:28601/api/v1/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"admin@example.com","password":"<your bootstrap password>"}'
# 200 {"id":1,"email":"admin@example.com","displayName":"…","role":"admin"} + Set-Cookie: imp_session=…

# 2. Use the cookie
curl -b cookies.txt http://127.0.0.1:28601/api/v1/auth/me
# 200 {"kind":"user","userId":1,"email":"admin@example.com","role":"admin"}

# 3. Log out
curl -i -b cookies.txt -X POST http://127.0.0.1:28601/api/v1/auth/logout
# 204; the session row's revoked_at_UTC is set and the cookie is cleared
```

`src/seed/client.ts` does the same flow in TypeScript (the `ImpClient` class that `./scripts/seed.sh` uses).

[↑ Back to TOC](#table-of-contents)

## Endpoints by OpenAPI tag

Paths are relative to `/api/v1`. "Read" means any active project member; "editor" means project editor (global admins always qualify). Several tags use the shared generic CRUD in `src/api/crud.ts`. For a resource `<res>` it provides:

| Method | Path | Access |
|---|---|---|
| `GET` | `/projects/:projectId/<res>` | Read |
| `POST` | `/projects/:projectId/<res>` | Editor |
| `GET` | `/projects/:projectId/<res>/:id` | Read |
| `PATCH` | `/projects/:projectId/<res>/:id` | Editor |
| `POST` | `/projects/:projectId/<res>/:id/archive`, `…/restore` | Editor |

The tables below write that as "generic CRUD".

### `auth`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/auth/login` | Public (rate-limited) | Verify the password, issue a session, set the `imp_session` cookie |
| `POST` | `/auth/logout` | Any cookie | Revoke the current session; `204` |
| `GET` | `/auth/me` | Session | Return the current actor |

[↑ Back to TOC](#table-of-contents)

### `projects` and `environments`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects` | Session | Projects visible to the caller, archived ones included. Each row carries `lock_state` and `locked_by_name` (see [Project locks](#project-locks)) |
| `GET` | `/projects/:projectId` | Read | One project |
| `POST` | `/projects` | Global `admin`/`editor` | Create the project. Issues `PROJ-NN`, seeds DEV/TEST/STG/PROD plus a default `error_handling_policy`, and makes the creator a project editor |
| `PATCH` | `/projects/:projectId` | Editor | Update. Moving to `approved` requires an Accountable in RACI (`422`). A new project can't be created as `approved`. `409` while locked; on an approved project only a `status`-only move back to `draft`/`in_review` by the integration manager or an admin is accepted (see [Project locks](#project-locks)) |
| `POST` | `/projects/:projectId/lock` | Integration manager or global `admin` | Body `{ "reason"?: "…" }` (at most 500 characters, optional). Sets an `integration_manager` lock, or an `admin` lock when the caller is an admin. An admin may raise an `integration_manager` lock to `admin`; any other lock on an already locked project returns `409`. `409` on an archived project. Audited as `lock` |
| `POST` | `/projects/:projectId/unlock` | Integration manager or global `admin` | Remove the manual lock. `409` if the project has no manual lock; `403` if it is an `admin` lock and the caller isn't an admin. An approved project stays locked until its status changes. Audited as `unlock` |
| `POST` | `/projects/:projectId/archive`, `/restore` | Global `admin` | Archive or restore |
| `GET` | `/projects/:projectId/environments` | Read | Environments in `ordinal` order |
| `GET` | `/projects/:projectId/relationship-map` | Read | Every active (non-archived) record in the project as nodes, and the links between them as edges. Used by the **Map** tab |
| `GET` | `/projects/:projectId/export.pdf` | Admin, or Product owner / Project manager / Integration developer | The project's full design as a printable PDF (`application/pdf`, sent as an attachment named `<stable_id>-design-<yyyy-MM-dd>.pdf`). Used by **Export PDF** in the project bar |
| — | `/projects/:projectId/environments-crud` | Generic CRUD | Add, rename or archive environments. Body `{code, name, ordinal?, notes?}` (`code` at most 16 characters, `name` at most 64). Used by the **Environments** tab |

The relationship map is read-only and open to any project member (viewer or editor); non-members get `404`. Its shape:

```json
{
  "nodes": [
    { "key": "system:12", "type": "system", "id": 12, "stableId": "SYS-A", "label": "ACME CRM", "tab": "systems/12" }
  ],
  "edges": [
    { "from": "system:12", "to": "endpoint:30", "label": "exposes" }
  ]
}
```

`key` is unique within the response and is what `from` and `to` refer to. `tab` is the path under `/projects/:projectId/` that opens that specific record: the record's own page (for example `connections/12`), an endpoint inside its system's **Manage endpoints** window (`systems?system=3&endpoint=7`), or a flow's detail page (`flows/4`). Edge labels are `exposes`, `source`, `destination`, `target`, `step N`, `uses`, `depends on`, `triggers`, `owned by`, `secret for`, `allows`, `on path`, a person's system role (Manager, SME, Backup SME) or their connection responsibility. Requirements and business rules appear as nodes without edges.

The design export (`export.pdf`) is read-only too, but restricted: platform admins may always export, other users only when a person linked to their login (`person.user_id`: the project's own person, or a central person with an active membership on the project) holds the `product_owner`, `project_manager` or `integration_developer` role in an active project role (`/project-people`). Other members get `403`, non-members `404`, and a request without a session `401`. Project rows (`GET /projects`, `GET /projects/:id`) carry `can_export_pdf` (`1`/`0`) for the actor. The PDF is built on the server from the current, active (non-archived) records each time: a title page, a contents page with page numbers, one section per area of the design (overview, people and RACI (every project person is listed in the RACI table, also those without a RACI role), systems and endpoints, connections, credentials, mappings, systems of record, flows, firewall rules, requirements and policies, risks, glossary), and a running header and `Page n of m` footer. Credential secrets are never included, only their locations.

[↑ Back to TOC](#table-of-contents)

### `members`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/members[?archived=true]` | Read | Members with `email` and `display_name`; archived ones only with `archived=true` |
| `POST` | `/projects/:projectId/members` | Editor | Body `{ "email": "…", "role": "editor" \| "viewer" }`. Returns `404` if no active user has that email and `409` if they're already a member |
| `PATCH` | `/projects/:projectId/members/:id` | Editor | Body `{ "role": … }` |
| `POST` | `/projects/:projectId/members/:id/archive`, `/restore` | Editor | Remove or restore the membership. Restoring a user who already has an active membership returns `409` |

These legacy routes are kept for API compatibility. The web UI uses the role grants below instead (the **Project roles** tab on the project Overview); see [API-only by design](#api-only-by-design).

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/roles[?includeArchived=true]` | Read | Role grants on the project, plus the grants on its client marked as inherited |
| `POST` | `/projects/:projectId/roles` | Integration manager or higher | Body `{principalType: "user" \| "group", userId?, groupId?, role}`. Only a platform admin or `client_admin` may grant `integration_manager` |
| `GET` / `POST` | `/clients/:clientId/roles` | Client read / global `admin` or `client_admin` | Role grants at client scope |
| `PATCH` | `/roles/:roleId` | Who may manage the grant | Body `{role}` |
| `POST` | `/roles/:roleId/archive`, `/restore` | Who may manage the grant | Revoke or restore a grant |

[↑ Back to TOC](#table-of-contents)

### `people` and `raci`

| Method | Path | Access | Purpose |
|---|---|---|---|
| — | `/projects/:projectId/people` | Generic CRUD | People (contacts) in the project. These aren't login users. The list returns the project's own people plus its active central members; each row carries `scope_type` (`project`, `client`, `global`), `client_id` and `membership_id` (NULL for own people). `PATCH`, archive or restore of a central row through this route returns `409` `central_person`: edit it in its directory |
| `GET` | `/projects/:projectId/people/directory?q=&limit=10` | Editor | Type-ahead for **Add from directory**: candidates not yet on the project, either `{kind: "person", personId, scope_type, full_name, email, org}` (global people and the client's people) or `{kind: "user", userId, display_name, email, personId}` (platform users; `personId` is the user's global person, or `null`) |
| `POST` | `/projects/:projectId/people/members` | Editor | Body `{personId}` or `{userId}`. Adds a central person to the project and returns `201 {membershipId, personId}`. With `userId`, the user's global person is found or created. `409` `already_member`; `422` if the person isn't eligible (a project person, or a client person of another client); `409` while the project is locked or archived |
| `POST` | `/projects/:projectId/people/members/:membershipId/archive` | Editor | Remove a central person from the project. Existing role, RACI, system and connection links stay as history |
| `POST` | `/projects/:projectId/people/:id/promote` | Editor, plus `client_admin` (scope `client`) or global `admin` (scope `global`) | Body `{scope: "client" \| "global"}`. Turns an own project person into a central person and adds it to the project as a member, keeping its links. `409` `duplicate_user_person` if the linked user already has a global person |
| — | `/projects/:projectId/project-people` | Generic CRUD | A person's roles on the project, `{personId, role, notes?}`, one row per role. `role` must be a code in the project's People roles list (see below), or the `POST`/`PATCH` returns `422` `unknown_person_role`. Rows whose role was archived later, or legacy values, still read back |
| `GET` | `/clients/:clientId/person-role-options` | Client read | The client's own People roles options, active and archived |
| `POST` | `/clients/:clientId/person-role-options` | Global `admin` or `client_admin` | Body `{code, label, sortOrder?}`. Adds a People roles option for every project of the client |
| `PATCH` | `/clients/:clientId/person-role-options/:optionId` | Global `admin` or `client_admin` | Body `{label?, sortOrder?}`. The `code` can't change |
| `POST` | `/clients/:clientId/person-role-options/:optionId/archive`, `/restore` | Global `admin` or `client_admin` | Remove from or bring back to the picker. Existing assignments keep the role |
| `GET` | `/projects/:projectId/person-role-options` | Read (project viewer) | The project's own People roles options, active and archived |
| `POST` | `/projects/:projectId/person-role-options` | Integration manager | Body `{code, label, sortOrder?}`. `409` while the project is locked or approved |
| `PATCH` | `/projects/:projectId/person-role-options/:optionId` | Integration manager | Body `{label?, sortOrder?}`. `409` while locked or approved |
| `POST` | `/projects/:projectId/person-role-options/:optionId/archive`, `/restore` | Integration manager | Lifecycle. `409` while locked or approved |
| `GET` | `/projects/:projectId/person-role-options/effective` | Read (project viewer) | The combined active list: `[{code, label, source: "builtin" \| "client" \| "project"}]`, built-ins first, then client options, then project options |
| `GET` | `/projects/:projectId/raci[?workItemType&workItemId]` | Read | RACI assignments. Each row also carries the person's `full_name` and `email` (joined from `person`) |
| `POST` | `/projects/:projectId/raci` | Editor | `{workItemType, workItemId, role: R\|A\|C\|I, personId}`. An unknown `workItemType` returns `422` |
| `POST` | `/raci/:id/archive`, `/raci/:id/restore` | Editor | Lifecycle |

A second active Accountable on the same work item returns `409`.

**People directories.** Central people live in a global directory and in one directory per client. Both have the same routes; the client versions sit under `/clients/:clientId/people`.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/people[?q&includeArchived=true]` | Any signed-in user | Global people |
| `POST` | `/people` | Global `admin` | Body as for a project person (`{fullName, email?, phone?, channel?, org?, department?, notes?}`). Creates a global person |
| `GET` / `PATCH` | `/people/:id` | Read: any signed-in user; write: global `admin` | One global person |
| `POST` | `/people/:id/archive`, `/restore` | Global `admin` | Lifecycle |
| `GET` | `/people/:id/projects` | Any signed-in user | The projects the person is a member of ("Used on projects") |
| `GET` | `/clients/:clientId/people[?q&includeArchived=true]`, `/clients/:clientId/people/:id`, `/clients/:clientId/people/:id/projects` | Client read | The client's people |
| `POST` / `PATCH` | `/clients/:clientId/people`, `/clients/:clientId/people/:id`, `…/:id/archive`, `…/:id/restore` | Global `admin` or `client_admin` | Write the client's people. An archived client is rejected |

**Owning company.** While the platform's owning company is set (see below), every global person's `org` is that company: `POST /people`, `PATCH /people/:id` (when `org` is sent), promotion with `scope: "global"`, and the global person created for a user all store the owner's name, whatever `org` the body carries.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/settings` | Any signed-in user | Platform settings: `{ownerCompanyName, ownerCompanyCode, updatedAtUTC}` (each `null` when unset) |
| `PATCH` | `/settings` | Global `admin` | Body `{ownerCompanyName?, ownerCompanyCode?}`; `""` or `null` clears a value. Setting a name also sets `org` on every global person (archived ones too). `422` if the code has characters other than letters, digits, `-` and `_`. Audited as `update` of `platform_setting` #1 |

A change to a central person shows on every project it is on. Directory edits are audited with `project_id` NULL; adding, removing and promoting on a project are audited on that project.

**People roles.** The list a `project_person.role` must come from is the built-in defaults (`sponsor`, `delivery_manager`, `project_manager`, `business_analyst`, `solution_architect`, `lead_engineer`, `integration_developer`, `system_sme`, `firewall_engineer`, `security_approver`, `tester`, `product_owner`), plus the client's active options, plus the project's own active options. Options can only be added: built-ins and inherited options can't be hidden. Option errors:

- `422` if `code` isn't snake_case (`^[a-z][a-z0-9_]{0,63}$`) or `label` is empty.
- `422` `role_code_inherited` if a project option reuses a code that is already a built-in or an active client option (and a client option that reuses a built-in code).
- `409` if the code already exists among the active options of the same client or project.

[↑ Back to TOC](#table-of-contents)

### `systems`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/systems` | Read / Editor | List or create a system. Create issues `SYS-A`, `SYS-B`, … |
| `GET` / `PATCH` | `/systems/:systemId` | Read / Editor | Get or update |
| `POST` | `/systems/:systemId/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/systems/:systemId/people` | Read / Editor | Per-system responsibilities (business owner, SME, …). `personId` must be one of the project's people (own or member) |

Network address fields in the create / update body (both optional; an empty string or `null` skips the check):

| Body key | Column | Rule |
|---|---|---|
| `hostname` | `hostname` | RFC 1123 hostname, for example `crm.acme.internal`. No scheme, port or path |
| `ipAddress` | `ip_address` | a valid IPv4 or IPv6 address |

A value that fails the rule returns `422` with a validation error.

[↑ Back to TOC](#table-of-contents)

### `endpoints`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/systems/:systemId/endpoints` | Read / Editor | List or create an endpoint. Create issues the system-local sequence (`SYS-A.E1`) |
| `GET` / `PATCH` | `/endpoints/:id` | Read / Editor | Get or update |
| `POST` | `/endpoints/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/endpoints/:id/overlays` | Read / Editor | Per-environment `baseUrl` override. `GET` returns only active overlays. `POST` body `{environmentId, baseUrl?, notes?}` upserts the active overlay for `environmentId` |
| `POST` | `/endpoints/:id/overlays/:overlayId/archive` | Editor | Remove (archive) an overlay; the endpoint falls back to the system's base URL in that environment |

On a webhook endpoint, `webhookSecretEnvVar` holds the **name** of the env var with that endpoint's HMAC secret. The name must match `^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$`, or the request fails with `422`.

[↑ Back to TOC](#table-of-contents)

### `connections`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/connections` | Read / Editor | List or create a connection. Create issues `CONN-NN` |
| `GET` / `PATCH` | `/connections/:id` | Read / Editor | Get or update |
| `POST` | `/connections/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/connections/:id/overlays` | Read / Editor | Per-environment host, IP, CIDR and port overrides. `GET` returns only active overlays. `POST` body `{environmentId, sourceHost?, sourceIp?, sourceCidr?, destHost?, destIp?, destCidr?, ports?, notes?}` upserts the active overlay for `environmentId` |
| `POST` | `/connections/:id/overlays/:overlayId/archive` | Editor | Remove (archive) an overlay; the connection falls back to its own values in that environment |
| `GET` / `POST` | `/connections/:id/people` | Read / Editor | `GET` returns only active links. `POST` body `{personId, responsibility, side, notes?}` attaches a person with a `responsibility` and a `side` (`source`/`destination`/`network`/`both`). `personId` must be one of the project's people (own or member) |
| `PATCH` | `/connections/:id/people/:linkId` | Editor | Body `{responsibility?, side?, notes?}`. `null` for `responsibility` or `side` is ignored (both are required columns); `null` clears `notes` |
| `POST` | `/connections/:id/people/:linkId/archive` | Editor | Remove (archive) a person from the connection |

The UI offers these `responsibility` values: `source_sme`, `dest_sme`, `firewall_engineer`, `security_approver`, `cert_owner`, `proxy_owner`, `vpn_owner`, `dns_owner`, `oncall`. An `:overlayId` or `:linkId` that doesn't belong to the connection returns `404`.

Network fields in the connection create / update body and in the overlay `POST` body (all optional; an empty string or `null` skips the check):

| Body key | Column | Rule |
|---|---|---|
| `sourceHost`, `destHost` | `source_host`, `dest_host` | RFC 1123 hostname (no scheme, port or path) |
| `sourceIp`, `destIp` | `source_ip`, `dest_ip` | a valid IPv4 or IPv6 address |
| `sourceCidr`, `destCidr` | `source_cidr`, `dest_cidr` | free text |

A host or IP that fails its rule returns `422` with a validation error. The IPs are stored as sent: the API does not copy them from the endpoints' systems (the UI prefills them, see the [user guide](./user-guide.md#44-connections)). The preflight report lists `sourceHost`, `sourceIp`, `destHost`, `destIp` and `ports` per connection, with the environment's overlay value winning over the connection's own.

[↑ Back to TOC](#table-of-contents)

### `mappings` and `field-rules`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/mappings` | Read / Editor | List or create a mapping. Create issues `MAP-NN` |
| `GET` / `PATCH` | `/mappings/:id` | Read / Editor | Get or update |
| `POST` | `/mappings/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/mappings/:id/field-rules` | Read / Editor | List field rules (in `ordinal` order) or add one |
| `PATCH` | `/field-rules/:id` | Editor | Update |
| `POST` | `/field-rules/:id/archive`, `/restore` | Editor | Lifecycle |

Field-rule body: `{ordinal?, sourceField, sourceType?, targetField, targetType?, transform?, transformArgs?, required?, defaultIfEmpty?, notes?}`. `sourceField` and `targetField` are required on create; `transform` defaults to `copy`; `transformArgs` is any JSON value. Rules apply in `ordinal` order. The **Field rules** panel on the Mappings tab uses these routes.

For the field-rule `transform` / `transform_args` operators, see [`engine.md`](./engine.md#the-transform-dsl).

[↑ Back to TOC](#table-of-contents)

### `sor`, `credentials`, `path`

| Path | Access | Purpose |
|---|---|---|
| `/projects/:projectId/sor-entries` | Generic CRUD | System of record per entity. A second active SoR for the same entity returns `409` |
| `/projects/:projectId/credential-locations` | Generic CRUD | Where a secret lives (store, env var name, rotation cadence) |
| `/projects/:projectId/path-intermediaries` | Generic CRUD | Proxies, gateways, bastions on the network path |

**Credential env var names.** `envVarName` must match `^IMP_SYS_[A-Z0-9_]+$`; anything else returns `422`. The engine enforces the same pattern again at run time, so a credential row can't make an outbound request read `IMP_DB_PASSWORD` or any other platform secret. No endpoint ever returns a secret value: the database stores only the variable's name, and the engine reads `process.env` while a run is executing.

[↑ Back to TOC](#table-of-contents)

### `firewall`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/firewall-rules` | Read / Editor | List or create a rule. Create issues `FW-NN` |
| `GET` / `PATCH` | `/firewall-rules/:id` | Read / Editor | Get or update |
| `POST` | `/firewall-rules/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/firewall-rules/:id/connections` | Read / Editor | List linked connections, or link one with `{ "connectionId": n }` |
| `POST` | `/firewall-rules/:id/connections/:connectionId/archive` | Editor | Unlink a connection |
| `GET` / `POST` | `/firewall-rules/:id/flows` | Read / Editor | List linked flows, or link one with `{ "flowId": n }` |
| `POST` | `/firewall-rules/:id/flows/:flowId/archive` | Editor | Unlink a flow |

Unlinking a pair that has no active link returns `404`.

[↑ Back to TOC](#table-of-contents)

### `requirements`

These are all generic CRUD under `/projects/:projectId/…`:

| Resource | Notes |
|---|---|
| `functional-reqs` | Server-issued `FR-NN` |
| `non-functional-reqs` | Server-issued `NFR-NN` |
| `business-rules` | Server-issued `BR-NN` |
| `error-handling` | The project's error-handling policies (a default row is seeded when the project is created). Body `{retryMax?, retryBackoff?: "fixed" \| "linear" \| "exponential", retryBaseMs?, partialFailure?: "continue" \| "halt" \| "rollback", deadLetterEnabled?, alertThreshold?, notificationTarget?, notes?}`. Used by the **Error handling** tab; the built-in engine doesn't read it yet |
| `open-questions`, `assumptions`, `risks`, `glossary` | Scoping logs |

[↑ Back to TOC](#table-of-contents)

### `flows`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/flows` | Read / Editor | List or create a flow. Create issues `FLOW-NN` |
| `GET` / `PATCH` | `/flows/:id` | Read / Editor | Get or update |
| `POST` | `/flows/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/flows/:id/connections` | Read / Editor | List linked connections, or link one with `{ "id": connectionId, "ordinal"?: n }`. Linking an already-linked pair updates its `ordinal` |
| `POST` | `/flows/:id/connections/:connectionId/archive` | Editor | Unlink a connection |
| `GET` / `POST` | `/flows/:id/mappings` | Read / Editor | List linked mappings, or link one with `{ "id": mappingId, "ordinal"?: n }` |
| `POST` | `/flows/:id/mappings/:mappingId/archive` | Editor | Unlink a mapping |

Create body:

```json
{
  "name": "Nightly Customer sync",
  "endpointAId": 11,
  "endpointBId": 14,
  "direction": "a_to_b",
  "triggerType": "schedule",
  "triggerCron": "@daily",
  "operationTypes": "upsert",
  "deletePropagation": "none",
  "expectedVolume": 1000,
  "notes": "CRM Customer upsert into Billing."
}
```

- `endpointAId` and `endpointBId` (optional) name the two sides that `direction` (`a_to_b`, `b_to_a`, `bidirectional`) refers to. Both must be endpoints in the project and must differ, or the request fails with `422`. `null` clears one.
- `triggerType` is one of `schedule`, `webhook`, `poll`, `on_demand`.
- The scheduler understands `@minutely`, `@hourly`, `@daily` and `*/N * * * *` (UTC), and schedules only in the project's **DEV** environment.
- For a webhook flow, set `triggerType: "webhook"` and `triggerEndpointId` to a webhook endpoint that has `idempotency_key_jsonpath` set.

[↑ Back to TOC](#table-of-contents)

### `validate`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/projects/:projectId/validate` | Read | Run the readiness check (read-only) and return a `ReadinessReport` |

The report shape (`src/validate/readiness.ts`):

```json
{
  "projectId": 7,
  "status": "blocked",
  "findings": [
    { "severity": "error", "entityType": "system",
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

`status` is `blocked` if there's any error, `warnings` if there are only warnings, and `ready` otherwise. The rules:

| `rule` | Severity | What it means |
|---|---|---|
| `project.systems.min2` | error | The project has fewer than 2 active systems |
| `system.base_url.recommended` | warning | A system has no `base_url` |
| `system.auth_method.recommended` | warning | A system has no `auth_method` |
| `system.endpoints.min1` | error | An active system has no active endpoints |
| `connection.source_endpoint.active` | error | A connection points at an archived source endpoint |
| `connection.dest_endpoint.active` | error | A connection points at an archived destination endpoint |
| `mapping.unique_key.source_field.required` | error | A mapping uses the `source_field` strategy but has no `source_unique_field` |
| `sor.entity.required` | error | An entity used in a mapping has no SoR entry |
| `flow.ready` | error | A flow has no mappings or connections, or its trigger config doesn't match its type |
| `raci.project.accountable.required` | error | An `approved` project has no Accountable person |

[↑ Back to TOC](#table-of-contents)

### `preflight`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/flows/:id/preflight?env=DEV` | Editor (plus the PROD rule) | Probe the live systems, store a `preflight_report` row, and return the report with its `id` |
| `GET` | `/flows/:id/preflight-reports` | Read | Stored reports, newest first |

Preflight needs editor access because it makes outbound calls. The report covers connector checks for the source and destination, details per connection (`sourceHost`, `sourceIp`, `destHost`, `destIp` and `ports`, with the environment overlay winning over the connection's own values; firewall rules, path intermediaries, whether credentials resolve, people), flow people (RACI), and lists of warnings and errors. Preflight resolves credentials the same way a run does.

[↑ Back to TOC](#table-of-contents)

### `run`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/flows/:id/run?env=DEV&inline=false` | Editor (plus the PROD rule) | Enqueue a run |
| `GET` | `/flows/:id/runs` | Read | Recent `flow_run` rows |
| `GET` | `/flow-runs/:id` | Read | One run plus `steps` (its `flow_run_step` rows) |
| `GET` | `/flow-runs/:id/records` | Read | The run's `record_sync_log` rows |

`inline` defaults to **`false`**:

- `inline=false` (default) inserts a `ready` job for the worker to pick up and returns `202 { "jobId": n, "queued": true }`. Poll `GET /flows/:id/runs` or `GET /flow-runs/:id` to follow it.
- `inline=true` runs the job synchronously inside the API process and returns `{ "jobId": n, "run": { …flow_run row… } }`. Inline jobs are never retried automatically.

Error cases:

- `404` if `env` doesn't exist in the project.
- `409` if the flow or project is archived. A locked or approved project can still be run.
- `403` if `env=PROD` and the caller's global role is `viewer`.

[↑ Back to TOC](#table-of-contents)

### `dead-letter`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/dead-letter[?flowId&archived=true]` | Read | Failed records. By default only open (unarchived) ones |
| `POST` | `/dead-letter/:id/reprocess[?inline=true]` | Editor (plus the PROD rule) | Enqueue a reprocess job. Response has the same shapes as `run` |

Reprocessing replays the single stored payload through that dead letter's mapping only; it doesn't extract again. The original idempotency key is reused, so a record that already succeeded is skipped.

- On `succeeded` or `skipped`, the dead letter is archived.
- Otherwise it stays open, `reprocessed_run_id` points at the new run, and `attempt_count` goes up.
- Enqueueing returns `409` if the dead letter is archived, isn't retryable, or already has an active job. A project lock doesn't block reprocessing.

[↑ Back to TOC](#table-of-contents)

### `reconcile`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/reconciliations[?flowId]` | Read | `reconciliation_report` rows (one per run) |

[↑ Back to TOC](#table-of-contents)

### `audit`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/audit[?entityType]` | Read | `audit_entry` rows for the project (filtered on `audit_entry.project_id`), newest first |

Each row has `entity_type`, `entity_id`, `action` (including `lock` and `unlock` on the project), `before_json` and `after_json` (the full row before and after the write, as JSON objects, or `null` when there is no such state), `actor_user_id`, `actor_label`, `request_id` and `occurred_at_UTC`. Login and logout are audited too, but those rows aren't tied to a project.

[↑ Back to TOC](#table-of-contents)

### `webhooks`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/webhooks/:projectId/:endpointId` | Public, HMAC-signed | Enqueue the flow bound to this webhook endpoint; `202` |

This route sits **before** `authPlugin()` because the callers are external systems, not user sessions. The contract:

- **Signature.** Send `x-imp-signature: sha256=<hex>`, where `<hex>` is `HMAC_SHA256(secret, envCode + "." + rawBody)`. The server computes it over the exact raw bytes it received and compares in constant time.
- **Environment.** `x-imp-environment` names the environment code and defaults to `DEV`. The signature covers it.
- **Secret.** The server reads the env var named in the endpoint's `webhook_secret_env_var` (pattern `^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$`). If that isn't set, it falls back to `IMP_WEBHOOK_SHARED_SECRET`. The shared fallback is accepted only for non-PROD environments: a correctly signed request with `x-imp-environment: PROD` that was verified with the shared secret gets `403 webhook_prod_requires_endpoint_secret`. Endpoints that receive PROD traffic need their own `webhook_secret_env_var` (an endpoint that names `IMP_WEBHOOK_SHARED_SECRET` itself counts as using the shared secret).
- **Body.** A non-empty JSON object, at most **1 MiB**. The webhook connector uses the endpoint's `idempotency_key_jsonpath` to read the record key from it, and `version_jsonpath` (optional) to read the record version: a redelivery with the same key and a changed version is processed again.

Responses:

| Status | When |
|---|---|
| `202` | `{ "jobId": n, "queued": true }`. The worker runs it |
| `400` | Invalid `x-imp-environment` value, or a body that isn't valid JSON |
| `401` | Signature missing or wrong |
| `403` | `webhook_prod_requires_endpoint_secret`: PROD targeted with the shared fallback secret |
| `404` | Endpoint missing or not `mechanism='webhook'`; no active webhook flow bound to it; unknown environment |
| `409` | Project archived, or more than one active webhook flow bound to the endpoint |
| `413` | Body over 1 MiB |
| `422` | Empty body, or JSON that isn't a non-empty object (array, string, number, `null`, `{}`) |
| `503` | `webhook_not_configured`: no secret available |

[↑ Back to TOC](#table-of-contents)

## API-only by design

Almost every route has a screen in the web UI. These routes intentionally have none:

| Routes | Why there is no UI |
|---|---|
| `GET /flow-runs/:id`, `GET /flow-runs/:id/records`, `GET /flows/:id/preflight-reports`, `GET /projects/:projectId/reconciliations`, `POST /webhooks/:projectId/:endpointId` | Runtime and engine routes. IMP is a design and documentation platform and does not own execution: execution engines are optional adapters (see [`integration-adapters-design.md`](./integration-adapters-design.md)). These routes serve the built-in engine, external systems and tooling, not people designing a project |
| `GET` / `POST` / `PATCH /projects/:projectId/members`, `POST …/members/:id/archive`, `…/restore` | Legacy. Superseded by `/projects/:projectId/roles` and the **Project roles** tab on the project Overview; kept for API compatibility |
| `GET /health`, `GET /openapi.json` | Machine use: health checks and the OpenAPI spec for tools |

[↑ Back to TOC](#table-of-contents)

## API examples with `curl`

These run against the published API port on the host. `curl` sends no `Origin` header, so the Origin check doesn't apply. `jq` is optional.

### Log in and keep the cookie

```sh
curl -s -c cookies.txt -X POST http://127.0.0.1:28601/api/v1/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"admin@example.com","password":"<your bootstrap password>"}'
```

[↑ Back to TOC](#table-of-contents)

### List projects

```sh
curl -s -b cookies.txt "http://127.0.0.1:28601/api/v1/projects?limit=100&offset=0" \
  | jq '.[] | {id, stable_id, name, status, archived_at_UTC}'
```

[↑ Back to TOC](#table-of-contents)

### Export a project's design as PDF

```sh
# -OJ saves the file under the server's name, e.g. PROJ-03-design-2026-11-22.pdf
curl -s -b cookies.txt -OJ "http://127.0.0.1:28601/api/v1/projects/$PID/export.pdf"
```

[↑ Back to TOC](#table-of-contents)

### Create a system in an existing project

```sh
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/projects/$PID/systems" \
  -H "content-type: application/json" \
  -d '{"name":"My CRM","role":"source","hosting":"saas","authMethod":"api_key","baseUrl":"http://localhost:28602"}'
```

[↑ Back to TOC](#table-of-contents)

### Queue a run, then read it

```sh
# Queue (default): returns {"jobId":…,"queued":true}
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/flows/$FID/run?env=DEV"

# Latest run for the flow
curl -s -b cookies.txt "http://127.0.0.1:28601/api/v1/flows/$FID/runs?limit=1" \
  | jq '.[0] | {id, status, records_total, records_succeeded, records_failed, records_skipped}'

# Or run synchronously and get the flow_run row back
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/flows/$FID/run?env=DEV&inline=true" | jq '.run.status'
```

[↑ Back to TOC](#table-of-contents)

### Send a signed inbound webhook

```sh
SECRET=$(grep '^IMP_WEBHOOK_SHARED_SECRET=' .env | cut -d= -f2-)
ENV_CODE=DEV
BODY='{"id":"o-9001","customerId":"c-1001","total":"42.50","currency":"usd","status":"paid"}'
SIG=$(printf '%s' "$ENV_CODE.$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')

curl -s -X POST "http://127.0.0.1:28601/api/v1/webhooks/$PID/$EID" \
  -H "content-type: application/json" \
  -H "x-imp-environment: $ENV_CODE" \
  -H "x-imp-signature: sha256=$SIG" \
  --data-raw "$BODY"
# 202 {"jobId":…,"queued":true}
```

The body you sign must be byte-for-byte the body you send.

[↑ Back to TOC](#table-of-contents)

### Reprocess a dead-letter row

```sh
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/dead-letter/$DLID/reprocess" | jq
```

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)**: Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International. Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
