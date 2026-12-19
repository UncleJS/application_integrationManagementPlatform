# API Reference

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The IMP API is an OpenAPI 3.x contract served by Elysia (`src/api/server.ts`). When `IMP_API_DOCS=1`, the live spec is the most precise reference:

- **Swagger UI**: `http://127.0.0.1:28601/docs`
- **Spec JSON**: `http://127.0.0.1:28601/openapi.json`

Both are served only when `IMP_API_DOCS=1` (default off in every environment, including production; `.env.example` sets it for development) and return `404` otherwise. The same app, UI included, is also served on port 28600. This document covers the conventions, the security model, and the endpoints grouped by OpenAPI tag. For exact payload fields, use the Swagger UI.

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
  - [`admin` users](#admin-users)
  - [`people` and `raci`](#people-and-raci)
  - [`systems`](#systems)
  - [`endpoints`](#endpoints)
  - [`connections`](#connections)
  - [`mappings` and `field-rules`](#mappings-and-field-rules)
  - [`sor`, `credentials`, `path`](#sor-credentials-path)
  - [`firewall`](#firewall)
  - [`requirements`](#requirements)
  - [`flows`](#flows)
  - [`completeness`](#completeness)
  - [`audit`](#audit)
  - [`execution`](#execution)
  - [`git`](#git)
  - [`drift`](#drift)
  - [`deploy`](#deploy)
  - [`ci`](#ci)
- [API-only by design](#api-only-by-design)
- [API examples with `curl`](#api-examples-with-curl)
  - [Log in and keep the cookie](#log-in-and-keep-the-cookie)
  - [List projects](#list-projects)
  - [Export a project's design](#export-a-projects-design)
  - [Create a system in an existing project](#create-a-system-in-an-existing-project)
  - [Preview a mapping](#preview-a-mapping)
  - [Run the completeness check](#run-the-completeness-check)
  - [Link a flow to an n8n workflow](#link-a-flow-to-an-n8n-workflow)
  - [Run the drift check from CI](#run-the-drift-check-from-ci)
  - [Generate and deploy a flow](#generate-and-deploy-a-flow)
- [License](#license)

## Conventions

### Base path

All routes sit under `/api/v1`, except `/health` (returns `{"ok":true}`), and `/docs` and `/openapi.json` (only when `IMP_API_DOCS=1`). A future v2 would be mounted next to it as `/api/v2`; v1 would not change.

[↑ Back to TOC](#table-of-contents)

### Authentication

Sessions are cookie based. A successful `POST /api/v1/auth/login` sets:

```
Set-Cookie: imp_session=<random token>; Path=/; HttpOnly; SameSite=Lax[; Secure]; Expires=<now + 12 h>
```

- `Secure` is set when `IMP_NODE_ENV=production` or the request arrived over HTTPS (directly, or via `X-Forwarded-Proto: https` when `IMP_TRUSTED_PROXY=1`).
- The database never stores the token. `app_session.id` holds `sha256(token)`, along with `expires_at_UTC` (12 hours after login) and a nullable `revoked_at_UTC`.
- Login revokes any session cookie the client presented, so a planted session ID can't be reused (session-fixation protection).
- Logout sets `revoked_at_UTC`. Once an hour the API deletes sessions that expired or were revoked more than 7 days earlier.
- A missing, unknown, expired or revoked cookie gets `401 {"error":"unauthorized"}`.

**Login rate limit.** Failed logins are counted per client IP + email. After `IMP_LOGIN_MAX_ATTEMPTS` failures (default 10) within the window (`IMP_LOGIN_WINDOW_MINUTES`, default 15 minutes), further attempts from that IP for that email get `429` until the window passes; an IP is also refused after `IMP_LOGIN_MAX_ATTEMPTS_PER_IP` failures across all emails. A refused attempt is not counted, so retrying doesn't extend the block. Failures on one account from all IPs together never lock it; past `IMP_LOGIN_MAX_ATTEMPTS` they only slow each further login on that account down (250 ms per extra failure, at most 3 s). A successful login clears the counter. Unknown emails are still checked against a dummy argon2 hash, so the response time doesn't reveal which accounts exist. Body limits: `email` at most 255 characters (email format), `password` 1–256 characters.

Every route after login goes through `authPlugin()` (`src/api/auth.ts`). It loads the actor from the cookie and attaches it to the request. Only the login/logout/me routes and the [`ci`](#ci) routes (API token, no cookie) are mounted before it. A bearer token is never accepted on the cookie routes, and a cookie is never accepted on the `ci` routes.

[↑ Back to TOC](#table-of-contents)

### Roles and project membership
There are two layers of authorization, and a third thing that is not authorization: the People list.

**Global (application) role** (`app_user.role`):

| Global role | Effect |
|---|---|
| `admin` | Sees and edits every project without a grant (treated as integration manager). Only admins can archive or restore a project and manage users. |
| `editor` | Can create projects. The creator becomes the project's integration manager. |
| `viewer` | Can't create projects. Access depends entirely on grants. |
| `none` | "Project access only": no application access; only the client and project grants the user holds. |

A user can also have login off (`login_enabled = false`, the default): `POST /auth/login` then answers the same generic `401` as for a wrong password.

**Grants** (`role_assignment`, managed through `/projects/:projectId/roles` and `/clients/:clientId/roles`) decide what a non-admin can do inside a project:

| Action | Requirement |
|---|---|
| Read anything in a project, including `POST /projects/:projectId/completeness` | Any applying grant (`viewer`, `editor`, `integration_manager`, or a client grant) |
| Create, update, link, unlink, archive or restore a project's entities; manage the People list | Project `editor` |
| Archive or restore the project itself | Global `admin` |

**People list** (`project_member`): the users named on a project. Being on the list grants no access; it only lets a user be linked to the project's roles, RACI, systems and connections. Any user can be appointed integration manager (including a login-off, role-`none` user), and the appointment also adds them to the list.

What a caller sees when access is denied:

- **No grant** (or no such project/row) → `404`. A caller without access can't tell a project exists.
- **A caller whose role isn't enough** → `403`.
- `GET /projects` returns only the projects the caller can see (admins see all).

The bootstrap admin is created on first start by `scripts/bootstrap-admin.ts` from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` in `.env`. Every other user is created by an admin through [`admin` users](#admin-users) (or added on a project's People list).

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
| `400` | Body isn't parseable | `invalid_body`, `bad_request`, specific message |
| `401` | No valid session; wrong credentials | `unauthorized`, `invalid credentials` |
| `403` | Role not enough; unsafe method with a foreign `Origin`, or with the session cookie and no `Origin`/`Referer` | `forbidden`, `project role 'viewer' is not permitted here`, `origin_not_allowed`, `origin_required` |
| `404` | Missing row, unknown route, or a project the caller isn't a member of | `not_found`, `<table> #<id> not found` |
| `409` | Unique-key clash among active rows (e.g. a second Accountable); already archived or not archived; writing into an archived project or parent; a design edit in a locked or approved project; locking a locked project or unlocking an unlocked one; a `PATCH` on an archived row ("is archived; restore it first"); a deploy or generate that is already running; a deploy of a linked workflow IMP did not deploy | `uniqueness_violation`, `project is archived`, `project is locked by an admin`, `deploy_in_progress`, `generate_in_progress`, `linked_workflow_not_deployed`, specific message |
| `413` | Request body over the limit | `payload_too_large` |
| `422` | Schema validation failed (wrong type, missing field, non-numeric path id), or a business rule rejected the value; `limit` or `offset` that is not a whole number; restoring a row whose values or references no longer pass validation | `validation_failed` (with `details: [{path, message}]`), specific message |
| `429` | Too many failed logins | `too many login attempts; try again later` |
| `502` | The optional execution adapter could not reach the engine (n8n), or the engine refused the API key or answered unexpectedly | `engine_unavailable` (with `details.message`) |
| `500` | Unhandled error. Only logged on the server; no internals are returned | `internal_server_error` |

Errors are thrown as `HttpError` subclasses from `src/shared/errors.ts`. Raw SQL or driver messages are never sent to the client.

[↑ Back to TOC](#table-of-contents)

### Pagination

Every list endpoint accepts `?limit=<n>&offset=<n>`.

- `limit` defaults to **100** and is clamped to **1–1000**; `offset` defaults to 0 and is clamped to 0 or more.
- A `limit` or `offset` that is not a whole number (for example `abc`, `1.5`, or a value beyond 2^53-1) returns `422` with `limit must be a whole number` / `offset must be a whole number`. An empty value uses the default.
- The response is a plain JSON array. There is no envelope and no total count. To get the next page, request `offset + limit`; a page shorter than `limit` is the last one.
- Ordering is always stable. Most lists use `ORDER BY <timestamp> DESC, id DESC` (for example `created_at_UTC`, `started_at_UTC`, `occurred_at_UTC`). Ordered children use `ordinal ASC, id ASC`: environments, field rules, and flow connections/mappings.

[↑ Back to TOC](#table-of-contents)

### Create, update, and clearing fields

- Bodies use camelCase (`baseUrl`); responses are the raw rows in snake_case (`base_url`). Boolean columns come back as JSON `true`/`false` (PostgreSQL `boolean`), never `1`/`0`.
- `PATCH` bodies are partial:
  - an **omitted** field stays unchanged;
  - **`null`** clears a nullable field;
  - a field that's required on create (a `NOT NULL` column) only accepts a value.
- On a flow, `null` for `direction`, `operationTypes` or `deletePropagation` resets the column to its default.
- Foreign keys in a body (for example `systemId`, `userId`, `triggerEndpointId`) must point at an **active row in the same project**; otherwise you get `422`. For a `userId` that means a user on the project's People list (`project_member`). A user who is not on the list, or was removed from it, also gives `422`.

[↑ Back to TOC](#table-of-contents)

### Archive vs delete

The API has no `DELETE` verb.

- Remove a row with `POST …/:id/archive` and bring it back with `POST …/:id/restore`. Archiving an already-archived row, or restoring an active one, returns `409`. A `PATCH` on an archived row also returns `409` (`<entity> #<id> is archived; restore it first`). A restore runs the same validation and foreign-key checks as a create: a row that references archived or foreign rows, or whose values no longer pass, returns `422` and stays archived.
- Writes into an archived project or under an archived parent return `409`.
- Lists return active and archived rows together, and clients filter on `archived_at_UTC`. The exception is `members`, which hides archived rows unless you pass `?archived=true`, and the overlay and people lists of endpoints and connections (`/endpoints/:id/overlays`, `/connections/:id/overlays`, `/connections/:id/people`), which return only active rows.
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
- **Still allowed**: access management (members, role grants, appointing the integration manager), the completeness check, the mapping preview, design exports, all reads, and the admin-only project archive and restore.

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

- The server serves the web UI and the API on the same origin, so the browser needs no CORS for it. `IMP_CORS_ORIGINS` (comma-separated, default `http://localhost:28600`) is only for other front ends calling cross-origin: those exact origins get CORS headers, and credentials are allowed for them.
- For `POST`, `PUT`, `PATCH` and `DELETE`, the `Origin` header (or, if `Origin` is missing, the origin of `Referer`) must be listed in `IMP_CORS_ORIGINS` or equal the host the request was sent to (same-origin). Otherwise the request is refused with `403 {"error":"origin_not_allowed"}` before the route runs. A LAN address such as `http://192.168.1.20:28600` is same-origin and needs no entry.
- If there is neither `Origin` nor `Referer`, and the request carries the `imp_session` cookie, it is refused with `403 {"error":"origin_required"}` (also when it carries an `Authorization` header as well). Bearer-token requests without a session cookie (CI and API tokens) are unaffected, as are other requests without a session cookie. The origin of `IMP_PUBLIC_API_BASE_URL` is always allowed, so a reverse proxy that rewrites `Host` keeps working when that variable is set to the public URL. Scripts that use the session cookie must send an allowed `Origin` header.
- A project can only be approved by its integration manager or an admin. Granting a project role that includes the export permission requires the integration manager (or an admin).

[↑ Back to TOC](#table-of-contents)

### Timestamps

Every `*_UTC` column is stored in UTC; the PostgreSQL session runs with `TimeZone=UTC`. The API returns timestamps as ISO 8601 UTC strings (for example `2026-11-21T14:05:09.000Z`) and expects UTC on input. The web UI converts them to the viewer's local time and shows them as `yyyy-MM-dd HH:mm:ss`.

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
| `PATCH` | `/projects/:projectId` | Editor | Update. Moving to `approved` requires the project's integration manager or a global `admin` (`403` otherwise) and an Accountable in RACI (`422`). A new project can't be created as `approved`. `409` while locked; on an approved project only a `status`-only move back to `draft`/`in_review` by the integration manager or an admin is accepted (see [Project locks](#project-locks)) |
| `POST` | `/projects/:projectId/lock` | Integration manager or global `admin` | Body `{ "reason"?: "…" }` (at most 500 characters, optional). Sets an `integration_manager` lock, or an `admin` lock when the caller is an admin. An admin may raise an `integration_manager` lock to `admin`; any other lock on an already locked project returns `409`. `409` on an archived project. Audited as `lock` |
| `POST` | `/projects/:projectId/unlock` | Integration manager or global `admin` | Remove the manual lock. `409` if the project has no manual lock; `403` if it is an `admin` lock and the caller isn't an admin. An approved project stays locked until its status changes. Audited as `unlock` |
| `POST` | `/projects/:projectId/archive`, `/restore` | Global `admin` | Archive or restore |
| `GET` | `/projects/:projectId/environments` | Read | Environments in `ordinal` order |
| `GET` | `/projects/:projectId/relationship-map` | Read | Every active (non-archived) record in the project as nodes, and the links between them as edges. Used by the **Map** tab |
| `GET` | `/projects/:projectId/export.pdf`, `/export.json`, `/export.yaml` | Admin, or Product owner / Project manager / Integration developer | The project's full design as a printable PDF (`application/pdf`), or as a machine-readable JSON or YAML document. Sent as an attachment named `<stable_id>-design-<yyyy-MM-dd>.<ext>`. Used by the **Export** group (PDF, JSON, YAML) in the project bar |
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

The design exports (`export.pdf`, `export.json`, `export.yaml`) are read-only too, but restricted: platform admins may always export, other users only when they are on the project's People list and hold the `product_owner`, `project_manager` or `integration_developer` role in an active project role (`/project-people`). Other members get `403`, non-members `404`, and a request without a session `401`. Project rows (`GET /projects`, `GET /projects/:id`) carry `can_export` (a boolean) for the actor. Each export is built on the server from the current, active (non-archived) records. Credential secrets are never included, only their locations.

- **PDF**: a title page, a contents page with page numbers, one section per area of the design (overview, people and RACI (every person on the People list is listed in the RACI table, also those without a RACI role), systems and endpoints, connections, credentials, mappings, systems of record, flows, firewall rules, requirements and policies, risks, glossary), and a running header and `Page n of m` footer.
- **JSON** (`application/json`): `{ "formatVersion": 1, "exportedAt_UTC": "…", … }` followed by the design. Records are identified by their stable IDs (`SYS-A`, `CONN-01`, …) only; no numeric database ids appear, and cross-references use stable IDs too.
- **YAML** (`application/yaml`): the same model as the JSON export.

[↑ Back to TOC](#table-of-contents)

### `members`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/members[?archived=true]` | Read | Members with `email` and `display_name`; archived ones only with `archived=true` |
| `POST` | `/projects/:projectId/members` | Editor | Body `{ "email": "…", "role": "editor" \| "viewer" }`. Returns `404` if no active user has that email and `409` if they're already a member |
| `PATCH` | `/projects/:projectId/members/:id` | Editor | Body `{ "role": … }` |
| `POST` | `/projects/:projectId/members/:id/archive`, `/restore` | Editor | Remove or restore the membership. Restoring a user who already has an active membership returns `409` |

These legacy routes manage direct user grants at project scope (access), not the project's People list (see [`people` and `raci`](#people-and-raci)). They are kept for API compatibility. The web UI uses the role grants below instead (the **Project roles** tab on the project Overview); see [API-only by design](#api-only-by-design).

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/roles[?includeArchived=true]` | Read | Role grants on the project, plus the grants on its client marked as inherited |
| `POST` | `/projects/:projectId/roles` | Integration manager or higher | Body `{principalType: "user" \| "group", userId?, groupId?, role}`. Only a platform admin or `client_admin` may grant `integration_manager` |
| `GET` / `POST` | `/clients/:clientId/roles` | Client read / global `admin` or `client_admin` | Role grants at client scope |
| `PATCH` | `/roles/:roleId` | Who may manage the grant | Body `{role}` |
| `POST` | `/roles/:roleId/archive`, `/restore` | Who may manage the grant | Revoke or restore a grant |

[↑ Back to TOC](#table-of-contents)

### `admin` users

One table of humans: every user is managed here (Admin › Users). All routes need the global `admin` role.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/admin/users[?q&role&login&includeArchived=true&limit&offset]` | Global `admin` | List users. `q` matches email, name or org; `role` is `admin`, `editor`, `viewer` or `none`; `login` is `on` or `off`. Each row carries `project_count` (active People-list memberships) and `channels` |
| `POST` | `/admin/users` | Global `admin` | Body `{email, displayName, role?, loginEnabled?, password?, phone?, org?, department?, notes?, channels?}`. `role` defaults to `none`, `loginEnabled` to `false`. A given `password` must be 12 to 256 characters; without one a random 50-character password is generated. Returns `{user, tempPassword}`, where `tempPassword` is the generated password (shown once) or `null` when you supplied one. The user must change it at first sign-in. `409` if the email is taken by an active user |
| `GET` / `PATCH` | `/admin/users/:userId` | Global `admin` | Get or update contact fields, `channels`, `role` or `loginEnabled`. Turning login off ends the user's sessions. `409` when it would remove the last active admin, the last admin who can sign in, or your own admin role or login |
| `POST` | `/admin/users/:userId/reset-password` | Global `admin` | Generates a new 50-character password, returns `{tempPassword}` once, forces a change at next sign-in and ends the user's sessions |
| `POST` | `/admin/users/:userId/archive`, `/restore` | Global `admin` | Deactivate (ends sessions) or restore. `409` for yourself or the last active admin; restoring into a taken email returns `409` |
| `GET` | `/admin/users/:userId/access` | Global `admin` | Every grant that applies to the user, with its source |
| `GET` | `/admin/users/:userId/projects` | Global `admin` | The projects the user is on the People list of ("Used on projects") |

A `channels` entry is `{type, handle, primary?}`, where `type` is one of `slack`, `teams`, `google_chat`, `mattermost`, `discord`, `whatsapp`, `signal`, `telegram`, `sms`, `other` (the fixed list the future channel integrations key off), at most one is primary, and at most 20 are accepted. With login off, `POST /auth/login` answers the same generic `401` as for a wrong password.

[↑ Back to TOC](#table-of-contents)

### `people` and `raci`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/people[?includeFormer=true]` | Read | The project's People list: one row per user on it (`id` is the **user id**), with `email`, `display_name`, `role`, `login_enabled`, contact fields, `channels`, the effective `project_access` and `contact_editable` (whether the caller may edit that row's contact details). `includeFormer=true` adds removed members |
| `GET` | `/projects/:projectId/people/candidates?q=&limit=10` | Editor | Type-ahead for **Add user**: active users not yet on the project |
| `GET` | `/projects/:projectId/people/:id` | Read | One current or former member |
| `POST` | `/projects/:projectId/people` | Editor | Body `{userId}`, or `{email, displayName, phone?, org?, department?, notes?, channels?}`. An existing email reuses that user unchanged; otherwise a new user is created with application role `none` and login off. Returns `201` with the member row and `createdUser`. `409` `already_member`; `409` while the project is locked or archived |
| `PATCH` | `/projects/:projectId/people/:id` | Editor, plus integration manager or admin | Edit contact details and channels. Admins may edit anyone; the project's integration manager only users with role `none` and login off (otherwise `403`) |
| `POST` | `/projects/:projectId/people/:id/archive`, `/restore` | Editor | Remove a user from the People list, or add a former member back. Existing role, RACI, system and connection links stay as history |
| `GET` | `/projects/:projectId/people/:id/links` | Read | Everything the user is linked to on the project: project roles, systems, connections, RACI |
| — | `/projects/:projectId/project-people` | Generic CRUD | A user's roles on the project, `{userId, role, notes?}`, one row per role. `role` must be a code in the project's People roles list (see below), or the `POST`/`PATCH` returns `422` `unknown_project_role`. Assigning, changing or removing a role that may export the design (`product_owner`, `project_manager`, `integration_developer`) needs the project's integration manager or a global `admin` (`403` otherwise) Rows whose role was archived later, or legacy values, still read back |
| `GET` | `/clients/:clientId/project-role-options` | Client read | The client's own People roles options, active and archived |
| `POST` | `/clients/:clientId/project-role-options` | Global `admin` or `client_admin` | Body `{code, label, sortOrder?}`. Adds a People roles option for every project of the client |
| `PATCH` | `/clients/:clientId/project-role-options/:optionId` | Global `admin` or `client_admin` | Body `{label?, sortOrder?}`. The `code` can't change |
| `POST` | `/clients/:clientId/project-role-options/:optionId/archive`, `/restore` | Global `admin` or `client_admin` | Remove from or bring back to the picker. Existing assignments keep the role |
| `GET` | `/projects/:projectId/project-role-options` | Read (project viewer) | The project's own People roles options, active and archived |
| `POST` | `/projects/:projectId/project-role-options` | Integration manager | Body `{code, label, sortOrder?}`. `409` while the project is locked or approved |
| `PATCH` | `/projects/:projectId/project-role-options/:optionId` | Integration manager | Body `{label?, sortOrder?}`. `409` while locked or approved |
| `POST` | `/projects/:projectId/project-role-options/:optionId/archive`, `/restore` | Integration manager | Lifecycle. `409` while locked or approved |
| `GET` | `/projects/:projectId/project-role-options/effective` | Read (project viewer) | The combined active list: `[{code, label, source: "builtin" \| "client" \| "project"}]`, built-ins first, then client options, then project options |
| `GET` | `/projects/:projectId/raci[?workItemType&workItemId]` | Read | RACI assignments. Each row also carries the user's `display_name` and `email` (joined from `app_user`) |
| `POST` | `/projects/:projectId/raci` | Editor | `{workItemType, workItemId, role: R\|A\|C\|I, userId}`. An unknown `workItemType` returns `422` |
| `POST` | `/raci/:id/archive`, `/raci/:id/restore` | Editor | Lifecycle |

A second active Accountable on the same work item returns `409`.

**Owning company.** A user created on a project's People list (`POST /projects/:id/people` without `org`) gets the project's client name as `org`. Otherwise (Admin › Users, or a project without a client), while the platform's owning company is set, its name is the default `org`. These are only defaults: they never rewrite existing users.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/settings` | Any signed-in user | Platform settings: `{ownerCompanyName, ownerCompanyCode, executionAdapterEnabled, gitTargetEnabled, updatedAtUTC}` (the strings `null` when unset; the two switches are booleans, `false` by default) |
| `PATCH` | `/settings` | Global `admin` | Body `{ownerCompanyName?, ownerCompanyCode?, executionAdapterEnabled?, gitTargetEnabled?}`; `""` or `null` clears a name or code. `executionAdapterEnabled: true` switches on the optional execution adapter (see [`execution`](#execution)); `gitTargetEnabled: true` switches on design releases to Git (see [`git`](#git)). `422` if the code has characters other than letters, digits, `-` and `_`. Audited as `update` of `platform_setting` #1 |

Adding, removing and restoring a person on a project are audited on that project; user edits in Admin › Users are audited with `project_id` NULL.

**People roles.** The list a `project_user_role.role` must come from is the built-in defaults (`sponsor`, `delivery_manager`, `project_manager`, `business_analyst`, `solution_architect`, `lead_engineer`, `integration_developer`, `system_sme`, `firewall_engineer`, `security_approver`, `tester`, `product_owner`), plus the client's active options, plus the project's own active options. Options can only be added: built-ins and inherited options can't be hidden. Option errors:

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
| `GET` / `POST` | `/systems/:systemId/people` | Read / Editor | Per-system responsibilities of a user on the project; `responsibility` is `manager`, `sme` or `backup_sme`. Body `{userId, responsibility, notes?}`; `userId` must be on the project's People list |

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

On a webhook endpoint, `webhookSecretEnvVar` documents the **name** of the env var that holds that endpoint's signing secret. The name must match `^IMP_(SYS|WEBHOOK)_[A-Z0-9_]+$`, or the request fails with `422`. IMP does not receive webhooks; the field only records where the secret lives.

[↑ Back to TOC](#table-of-contents)

### `connections`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` / `POST` | `/projects/:projectId/connections` | Read / Editor | List or create a connection. Create issues `CONN-NN` |
| `GET` / `PATCH` | `/connections/:id` | Read / Editor | Get or update |
| `POST` | `/connections/:id/archive`, `/restore` | Editor | Lifecycle |
| `GET` / `POST` | `/connections/:id/overlays` | Read / Editor | Per-environment host, IP, CIDR and port overrides. `GET` returns only active overlays. `POST` body `{environmentId, sourceHost?, sourceIp?, sourceCidr?, destHost?, destIp?, destCidr?, ports?, notes?}` upserts the active overlay for `environmentId` |
| `POST` | `/connections/:id/overlays/:overlayId/archive` | Editor | Remove (archive) an overlay; the connection falls back to its own values in that environment |
| `GET` / `POST` | `/connections/:id/people` | Read / Editor | `GET` returns only active links. `POST` body `{userId, responsibility, side, notes?}` attaches a user with a `responsibility` and a `side` (`source`/`destination`/`network`/`both`). `userId` must be on the project's People list |
| `PATCH` | `/connections/:id/people/:linkId` | Editor | Body `{responsibility?, side?, notes?}`. `null` for `responsibility` or `side` is ignored (both are required columns); `null` clears `notes` |
| `POST` | `/connections/:id/people/:linkId/archive` | Editor | Remove (archive) a user from the connection |

The UI offers these `responsibility` values: `source_sme`, `dest_sme`, `firewall_engineer`, `security_approver`, `cert_owner`, `proxy_owner`, `vpn_owner`, `dns_owner`, `oncall`. An `:overlayId` or `:linkId` that doesn't belong to the connection returns `404`.

Network fields in the connection create / update body and in the overlay `POST` body (all optional; an empty string or `null` skips the check):

| Body key | Column | Rule |
|---|---|---|
| `sourceHost`, `destHost` | `source_host`, `dest_host` | RFC 1123 hostname (no scheme, port or path) |
| `sourceIp`, `destIp` | `source_ip`, `dest_ip` | a valid IPv4 or IPv6 address |
| `sourceCidr`, `destCidr` | `source_cidr`, `dest_cidr` | free text |

A host or IP that fails its rule returns `422` with a validation error. The IPs are stored as sent: the API does not copy them from the endpoints' systems (the UI prefills them, see the [user guide](./user-guide.md#44-connections)).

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

For the field-rule `transform` / `transform_args` operators, see [`concepts.md`](./concepts.md#the-transform-dsl).

**Preview.** `POST /mappings/:id/preview` runs a sample source record through the mapping's active field rules and writes nothing. Body `{ "record": { … } }` (a JSON object, at most 64 KiB). Any project member can call it (viewers included), and it works on locked projects.

| Status | Body |
|---|---|
| `200` | `{ "ok": true, "out": { … }, "warnings": [ … ] }` when every rule applied, or `{ "ok": false, "errors": [ … ], "warnings": [ … ] }` when a rule failed |
| `404` | Unknown mapping, or the caller isn't a member of its project |
| `413` | Record over 64 KiB |
| `422` | Body isn't `{ "record": <object> }` |

The **Preview** button in the Field rules window uses this route.

[↑ Back to TOC](#table-of-contents)

### `sor`, `credentials`, `path`

| Path | Access | Purpose |
|---|---|---|
| `/projects/:projectId/sor-entries` | Generic CRUD | System of record per entity. A second active SoR for the same entity returns `409` |
| `/projects/:projectId/credential-locations` | Generic CRUD | Where a secret lives (store, env var name, rotation cadence) |
| `/projects/:projectId/path-intermediaries` | Generic CRUD | Proxies, gateways, bastions on the network path |

**Credential env var names.** `envVarName` must match `^IMP_SYS_[A-Z0-9_]+$`; anything else returns `422`. The pattern keeps a design from naming platform secrets such as `IMP_DB_PASSWORD`. No endpoint ever returns a secret value: the database stores only the variable's name, and IMP never reads the variable's value.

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
| `error-handling` | The project's error-handling policies (a default row is seeded when the project is created). Body `{retryMax?, retryBackoff?: "fixed" \| "linear" \| "exponential", retryBaseMs?, partialFailure?: "continue" \| "halt" \| "rollback", deadLetterEnabled?, alertThreshold?, notificationTarget?, notes?}`. Used by the **Error handling** tab; it documents the agreed behaviour and nothing executes it |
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
- `triggerCron` is documentation: IMP stores it but doesn't schedule anything.
- For a webhook flow, set `triggerType: "webhook"` and `triggerEndpointId` to a webhook endpoint that has `idempotency_key_jsonpath` set (the completeness check expects both).

[↑ Back to TOC](#table-of-contents)

### `completeness`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/projects/:projectId/completeness` | Read | Run the completeness check (read-only) and return a report |

The report shape (`src/validate/completeness.ts`):

```json
{
  "projectId": 7,
  "status": "incomplete",
  "findings": [
    { "severity": "error", "entityType": "system",
      "entityId": 12, "entityRef": "SYS-A",
      "rule": "system.endpoints.min1",
      "message": "system SYS-A has no endpoints" }
  ],
  "counts": { "errors": 1, "warnings": 0 },
  "flows": [
    { "flowId": 4, "flowStableId": "FLOW-01", "complete": true, "reasons": [] }
  ]
}
```

`status` is `incomplete` if there's any error, `warnings` if there are only warnings, and `complete` otherwise. The check never blocks anything: it only reports how complete the documentation is. The rules:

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
| `flow.complete` | error | A flow has no mappings or connections, or its trigger config doesn't match its type |
| `flow.mapping.target.webhook` | error | A mapping of the flow targets a webhook endpoint, which can only be a source |
| `flow.credentials.documented` | error / warning | An endpoint the flow uses has no documented credential location (warning), or the location names an invalid variable (error) |
| `flow.firewall.verified` | warning | A connection of the flow has no verified firewall rule |
| `flow.raci.accountable` | warning | The flow has no Accountable person |
| `raci.project.accountable.required` | error | An `approved` project has no Accountable person |
| `raci.<type>.accountable.required` | error | A risk, assumption or open question has no Accountable person |

[↑ Back to TOC](#table-of-contents)

### `audit`

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/audit[?entityType]` | Read | `audit_entry` rows for the project (filtered on `audit_entry.project_id`), newest first |

Each row has `entity_type`, `entity_id`, `action` (including `lock` and `unlock` on the project), `before_json` and `after_json` (the full row before and after the write, as JSON objects, or `null` when there is no such state), `actor_user_id`, `actor_label`, `request_id` and `occurred_at_UTC`. Login and logout are audited too, but those rows aren't tied to a project.

[↑ Back to TOC](#table-of-contents)

### `execution`

The optional execution adapter (Phase 1 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-1-link-and-observe), `src/api/routes/execution.ts`). IMP runs nothing: it links a flow to the workflow that implements it in an engine (n8n is the only `engineKind`) and caches the runs the engine reports. It is off until a platform admin sends `PATCH /settings` with `executionAdapterEnabled: true`.

While it is off, the project and flow routes below return `409 {"error":"execution_adapter_disabled"}`, except `GET /flows/:id/implementations`, which returns `{ "enabled": false, "items": [] }`. The admin target routes work either way, so targets can be prepared first.

**Execution targets** (engine instances, platform-wide):

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/admin/execution-targets[?includeArchived=true]` | Global `admin` | List targets. Each row carries `api_key_secret_name`, `secret_configured` (whether that variable is set in the app's `.env`; the value is never returned), `client_id`/`client_name`, `link_count` and the last test result (`last_test_at_UTC`, `last_test_ok`, `last_test_message`) |
| `POST` | `/admin/execution-targets` | Global `admin` | Body `{name, baseUrl, apiKeySecretName, engineKind?: "n8n", clientId?, notes?}`. `422` if `baseUrl` isn't an absolute `http`/`https` URL or contains a user name, password, query or fragment (a trailing `/` is dropped), or if `apiKeySecretName` doesn't match `IMP_SECRET_[A-Z0-9_]+`. `clientId` (optional) restricts the target to that client's projects; `null` means every client. Audited |
| `PATCH` | `/admin/execution-targets/:id` | Global `admin` | Same fields, all optional. `409` on an archived target. Audited |
| `POST` | `/admin/execution-targets/:id/archive`, `/restore` | Global `admin` | Lifecycle. Links on an archived target stay but stop syncing. Audited |
| `POST` | `/admin/execution-targets/:id/test` | Global `admin` | Check the URL and API key against the engine. Returns `{ok, message, target}`; the result is stored on the target (not audited) |

**Links and observed runs:**

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/execution-targets` | Integration manager | Active targets this project may use (no client restriction, or the project's own client) |
| `GET` | `/projects/:projectId/execution-targets/:targetId/workflows[?search&cursor]` | Integration manager | Workflows on that target, for picking one: `{items: [{id, name, active, updatedAtUTC, url}], nextCursor}`. `search` matches the exact workflow id or part of the name, reading up to 4 pages of 250 workflows; pass the returned `nextCursor` as `cursor` to search further |
| `GET` | `/flows/:id/implementations` | Read | `{enabled, items}`: the flow's active links, one per environment, each with the workflow state (`workflow_name`, `workflow_active`, `workflow_updated_at_UTC`, `external_url`), the last observed run (`last_execution_*`, `last_execution_url`), `success_count_7d`, `error_count_7d`, the last sync result (`last_sync_at_UTC`, `last_sync_ok`, `last_sync_message`) and `observed_in` (`"n8n"`) |
| `POST` | `/flows/:id/implementations` | Integration manager | Body `{environmentId, executionTargetId, externalWorkflowId}`. Checks the workflow exists in the engine (`422 workflow_not_found` if not), stores the link and syncs it once. Returns the link plus `sync` (see Refresh). `409` if the flow already has an active link in that environment, or the project or flow is archived. Allowed on locked and approved projects. Audited as `create` of `flow_implementation` |
| `GET` | `/flow-implementations/:id/executions[?limit&offset]` | Read | Cached observed runs, newest first: `external_execution_id`, `status` (`success`, `error`, `running`, `waiting`, `canceled`, `unknown`), `mode`, `started_at_UTC`, `finished_at_UTC`, `error_summary`, `observed_at_UTC`, `url` |
| `POST` | `/flow-implementations/:id/refresh` | Editor | Re-read the workflow and its runs from the engine now. Returns the link plus `sync: {ok, message, observed, verifiedWorkingAtUTC}`. A failed sync isn't an HTTP error: it returns `ok: false` and is stored in `last_sync_*`. A call inside the throttle window (`IMP_MANUAL_REFRESH_THROTTLE_MS`) does not call the engine: it returns the stored link with `sync: {ok: false, throttled: true, message}`. `409` on an unlinked (archived) link or when the flow or its project is archived. Allowed on a locked project |
| `POST` | `/flow-implementations/:id/archive` | Integration manager | Unlink. Nothing changes in the engine. Allowed on locked and approved projects. Audited as `archive` of `flow_implementation` |

Engine calls made while serving a request (workflow list, link) return `502 engine_unavailable` with a safe message when n8n can't be reached, refuses the key or answers unexpectedly, or when the target's `IMP_SECRET_…` variable isn't set. Each call times out after `IMP_ADAPTER_TIMEOUT_MS` (default 10000), reads at most 5 MB and follows no redirects.

**What a sync writes.** The workflow's name, active state and last change go onto the link; its new runs (100 per page, at most 5 pages, plus up to 10 cached runs still in progress) are stored in `execution_observation`, with the error message fetched for up to 5 new failed runs; only the newest 500 runs per link are kept. None of this is audited: it is the engine's data. When a newer successful run is observed, `flow.verified_working_at_UTC` is set to its finish time (with `verified_working_by` NULL), audited as an `update` of the flow. A background sync runs every `IMP_EXECUTION_SYNC_MINUTES` (default 15, `0` = off) while the adapter is on.

[↑ Back to TOC](#table-of-contents)

### `git`

The optional Git target (Phase 2 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-2-version-and-snapshot), `src/api/routes/git.ts`, `src/adapters/release.ts`). IMP commits numbered design releases of a project to its client's Git repository and tags each one `<PROJECT>-v<N>` (for example `PROJ-01-v3`). It is off until a platform admin sends `PATCH /settings` with `gitTargetEnabled: true`. While it is off, `GET /projects/:projectId/releases` returns `{ "enabled": false, "target": null, "items": […] }` (earlier releases stay listed), creating or retrying a release returns `409 {"error":"git_target_disabled"}`, and design export still works as a file download (`export.pdf|json|yaml`). The admin target routes work either way.

**Git targets** (one repository per client, plus at most one default with no client for every other project):

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/admin/git-targets[?includeArchived=true]` | Global `admin` | List targets. Each row carries `token_secret_name`, `secret_configured` (whether that variable is set in the app's `.env`, `null` without a token; the value is never returned), `client_id`/`client_name`, `release_count` and the last test result (`last_test_at_UTC`, `last_test_ok`, `last_test_message`) |
| `POST` | `/admin/git-targets` | Global `admin` | Body `{name, remoteUrl, hostKind?: "forgejo"\|"github"\|"gitlab"\|"generic", branch? = "main", username?, tokenSecretName?, clientId?, authorName? = "IMP", authorEmail? = "imp@localhost", releaseOnApprove? = true, releaseOnLock? = true, notes?}`. `422` if `remoteUrl` isn't an `https`/`http` URL with a repository path, or contains a user name, password, query or fragment; if `branch` isn't a plain branch name; or if `tokenSecretName` doesn't match `IMP_SECRET_[A-Z0-9_]+`. `409` if the client (or the default, `clientId: null`) already has an active target. Audited |
| `PATCH` | `/admin/git-targets/:id` | Global `admin` | Same fields, all optional. `409` on an archived target or a client that already has one. Audited |
| `POST` | `/admin/git-targets/:id/archive`, `/restore` | Global `admin` | Lifecycle. Projects of an archived target fall back to the default target (if any); its releases stay listed. Audited |
| `POST` | `/admin/git-targets/:id/test` | Global `admin` | `git ls-remote` with the token: returns `{ok, message, target}` and says whether the branch exists yet. The result is stored on the target (not audited) |

**Releases:**

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/projects/:projectId/releases[?limit&offset]` | Read | `{enabled, target, items}`. `target` is the Git target in use (`{id, name, host_kind, remote_url, branch, is_default, release_on_approve, release_on_lock}`) or `null`. `items`, newest first: `version`, `tag`, `trigger` (`approve`, `lock`, `manual`), `note`, `released_UTC`, `released_by_name`, `path_prefix`, `file_count`, `workflows_json`, `content_sha256`, `push_status` (`pending`, `pushed`, `failed`), `push_attempts`, `last_push_at_UTC`, `push_message`, `commit_sha`, `pushed_at_UTC`, `commit_url`, `tag_url` (web links for `forgejo`, `github` and `gitlab` hosts) |
| `POST` | `/projects/:projectId/releases` | Integration manager | Body `{note?}` (up to 500 characters). Builds release N+1, stores it and pushes it before answering. Returns the release plus `push: {ok, status, message, commitSha}`; a failed push is not an HTTP error (the release stays `failed` and can be retried). `409` when Git publishing is off, no target is configured for the project's client, or the project is archived. Allowed on locked and approved projects. Audited as `create` of `design_release` |
| `POST` | `/design-releases/:id/retry` | Integration manager | Push a `pending` or `failed` release again, with the same files. Returns the release plus `push`. `409` when already pushed or Git publishing is off |

**Automatic releases.** After a project's status changes to `approved` (`PATCH /projects/:id`) or it is locked (`POST /projects/:id/lock`), a release is created in the background when Git publishing is on and the project's target has `release_on_approve` / `release_on_lock`. It runs as the user who approved or locked, and never fails that request. Pending or failed pushes are retried every `IMP_GIT_RETRY_MINUTES` (default 10, `0` = off), up to 10 attempts.

**What is committed.** Under `projects/<PROJECT>/` on the target's branch: `design/design.yaml` and `design/design.json` (the same model as `export.yaml|json`), `docs/design.md` (the documentation as Markdown), `release.json` (version, tag, trigger, note, files with SHA-256, workflows) and, when the execution adapter is on, `workflows/<FLOW>.<ENV>.json` for each linked workflow. Exported workflows keep only the definition (nodes, connections, settings, tags); credential references stay `{id, name}` and parameter values with sensitive names (password, token, API key, Authorization, …), sensitive-looking query parameters in URLs and webhook paths are replaced with `[redacted by IMP]`, and webhook IDs are dropped. Code typed into Code nodes is committed as it is. The project's directory is replaced as a whole, so a removed file disappears in the next release. When an older release is pushed after a newer one (a retried failure), it is tagged on a commit next to the branch and the branch is not moved, so the branch always shows the newest design; the push message says `tagged … (not on <branch>: vN is newer)`. The tag is annotated; an existing tag is never moved or overwritten (a retry recognises its own tag by the `IMP-Release:` line in the tag message). Remote URLs must use https; plain http is accepted only for `127.0.0.1` and `localhost` (the bundled Forgejo). Git runs with a `IMP_GIT_TIMEOUT_MS` timeout (default 60000), gives up on a transfer stalled below 1 KB/s for 30 s, and uses no credential helper, no hooks, no redirects and no work tree (the commit is built in the index, so symlinks in the repository are never followed). Proxy and CA variables (`HTTPS_PROXY`, `NO_PROXY`, `GIT_SSL_CAINFO`, …) are passed through; the token is passed through `GIT_ASKPASS` and never stored in a URL or file.

[↑ Back to TOC](#table-of-contents)

### `drift`

The drift check (Phase 3 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-3-drift-check), `src/api/routes/drift.ts`, `src/drift/`). It compares each linked workflow ([`execution`](#execution)) with the project's **latest design release** ([`git`](#git)): trigger type and schedule, hosts called, n8n credentials referenced and mapping target fields. It is on only while both `executionAdapterEnabled` and `gitTargetEnabled` are on. Otherwise the `GET` routes return `{ "enabled": false, "release": null, "status": null, "counts": null, "items": [] }` and the `POST` routes return `409 {"error":"drift_check_disabled"}`.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/flows/:id/drift` | Read | Stored results for the flow's active links |
| `POST` | `/flows/:id/drift/check` | Editor | Check the flow's links now. `409` on an archived project or flow. Inside the throttle window the stored result comes back with `throttled: true` and `checked: 0` |
| `GET` | `/projects/:projectId/drift` | Read | Project report: every active link of the project |
| `POST` | `/projects/:projectId/drift/check` | Editor | Check every link of the project now (at most 200, one run per project at a time). `409` on an archived project. Inside the throttle window the stored report comes back with `throttled: true` and `checked: 0` |

The answer is `{enabled, release, status, counts, items}`, and the `POST` routes add `checked` (number of links checked):

- `release`: `{id, version, tag, released_UTC}` of the latest release, or `null`.
- `status`: the overall status: `no_release`, `drift` (any link drifts), `error` (a check failed), `unchecked` (a link has no result yet, or one made against an older release), else `in_sync`.
- `counts`: `{error, warning, info}` over all links.
- `truncated`: `true` when the project has more than 200 active links; the rest are not checked or listed, and an otherwise `in_sync` status becomes `unchecked`.
- `items[]`: `implementation_id`, `flow_id`, `flow_stable_id`, `flow_name`, `environment`, `workflow_id`, `workflow_name`, `workflow_url`, `status` (`in_sync`, `drift`, `error`, `no_release`, `unchecked`), `error_count`, `warning_count`, `info_count`, `findings[]` (`{severity, rule, message, entityRef, nodeName}`, errors first), `message`, `release_version`, `stale`, `checked_at_UTC`, `checked_via` (`sync`, `manual`, `ci`, `release`, `deploy`) and `checked_by_name`.

Results are also refreshed after each successful sync of a link (background sync and **Refresh**) and in the background after each release. Rules and severities are listed in [`integration-adapters-design.md`](./integration-adapters-design.md#phase-3-drift-check); a link drifts on any error or warning, notes (`info`) never make it drift. A credential location whose store location is `n8n:<credential name>` (or `n8n:<ID>`) documents an n8n credential.

**API tokens** for CI (platform admin; scope `deploy:write` is for the [`deploy`](#deploy) route in [`ci`](#ci)):

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/admin/api-tokens[?includeRevoked=true]` | Global `admin` | List tokens: `name`, `token_prefix`, `scopes`, `client_id`/`client_name`, `notes`, `created_by_name`, `created_at_UTC`, `expires_at_UTC`, `last_used_at_UTC`, `revoked_at_UTC`. Never the token or its hash |
| `POST` | `/admin/api-tokens` | Global `admin` | Body `{name, scopes: ("drift:read"\|"drift:check"\|"deploy:write")[], clientId?, expiresAtUTC?, notes?}`. `expiresAtUTC` is full ISO 8601 in the future (`2027-01-31T00:00:00Z`), `null` = never. Returns the row plus `token` (`imp_…`), **the only time it is shown**. `409` for a duplicate active name or an archived client. Audited (the hash is left out of the snapshot) |
| `POST` | `/admin/api-tokens/:id/revoke` | Global `admin` | Revoke; the token stops working at once. `409` when already revoked. Audited as `archive` |

[↑ Back to TOC](#table-of-contents)

### `deploy`

Generate and deploy (Phase 4 of [`integration-adapters-design.md`](./integration-adapters-design.md#phase-4-generate-and-deploy), `src/api/routes/generate.ts`, `src/api/routes/deploy.ts`, `src/generate/`, `src/deploy/`). IMP generates an inactive n8n workflow skeleton for a flow, delivers it as a pull request on the client's Git target ([`git`](#git)), and deploys the merged workflow to the n8n target of an environment ([`execution`](#execution)). It is on only while both `executionAdapterEnabled` and `gitTargetEnabled` are on (like [`drift`](#drift)). Otherwise the `GET` routes return `{ "enabled": false, "items": [] }` and the `POST` routes return `409 {"error":"deploy_disabled"}`.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/flows/:id/generate` | Integration manager | Generate a skeleton and open its pull request. No body. Returns `{id, status, message, branch, prUrl, warnings[]}` (`warnings[]`: `{code, message}`). A failed push or pull request is not an HTTP error: the row stays `pushed` or `failed` and can be retried |
| `GET` | `/flows/:id/generations` | Read | `{enabled, items}`, newest first (at most 50): `id`, `design_release_id`, `release_tag`, `branch`, `base_branch`, `path`, `commit_sha`, `pr_number`, `pr_url`, `status` (`pending`, `pushed`, `pr_open`, `failed`), `message`, `warnings_json`, `generated_at_UTC`, `updated_at_UTC`, `generated_by_name` |
| `POST` | `/workflow-generations/:id/retry` | Integration manager | Push the branch and open the pull request again, from the same release and with the same files |
| `POST` | `/flows/:id/deploy` | Integration manager | Body `{environment, commitSha?, activate?}`. `environment` is an environment code (`DEV`); `commitSha` is a full hex commit ID on the Git target's branch (default: its head); `activate` (default `false`) activates the workflow. Returns `{id, status: "ok", environment, commitSha, workflowId, errorWorkflowId, workflowUrl, activated, activationError, flowImplementationId, created, sync}`. When n8n refuses to activate the workflow (for example a credential still to pick), the deploy still succeeds and links it: `activated` is `false` and `activationError` says why |
| `GET` | `/flows/:id/deployments` | Read | `{enabled, items}`: deployments of the flow, newest first |
| `GET` | `/projects/:projectId/deployments` | Read | `{enabled, items}`: deployments of every flow of the project (at most 200) |

**Generate.** Gates: the project is approved or locked (`409 generate_requires_approval`), the flow has no error-level completeness finding (`409 flow_incomplete`), the flow and project are active and a Git target exists for the project's client. The design comes from the latest release when it still equals the current design; otherwise a release is created first. IMP pushes the branch `imp/<PROJECT>-<FLOW>-g<id>` from the target branch with `projects/<PROJECT>/src/<FLOW>.json`, `<FLOW>.error.json` and `<FLOW>.md`, then opens a pull request on `forgejo`, `github` and `gitlab` hosts (a `generic` host gets the branch only). The API of the host is derived from the https remote URL, or taken from the target's `apiBaseUrl`. Node IDs are stable and keys sorted. Creating a generation is audited as `create` of `workflow_generation`; push and pull request state is technical state. Retries stop at n8n's limits (5 tries, 5000 ms) and add a warning when the error-handling policy asks for more. Generating or retrying while another generate of the same project is running (also in another app instance) returns `409 generate_in_progress`; try again shortly.

**Deploy.** IMP reads the workflow files from the Git target's branch at a commit that is on that branch, so only merged files deploy and the body never carries workflow JSON. Placeholders `__IMP_BASE_URL__[<endpoint>]__` are replaced by the environment's base URL from the latest release. The error workflow is deployed first and set as the main workflow's error workflow; the main workflow is updated (`PUT`) when the flow is linked in that environment, otherwise created (`POST`) and linked. A sync and a drift check (`checked_via` `deploy`) follow. Every attempt, also a refused one, is a `workflow_deployment` row (`status` `ok`, `failed` or `refused`) and is audited as `create`.

Deployment rows carry `id`, `flow_id`, flow and environment names, `commit_sha`, `source_path`, `workflow_id`, `error_workflow_id`, `activated`, `status`, `message`, `deployed_via` (`ui`, `ci`), `deployed_by_name` (the token name for `ci`) and `deployed_at_UTC`.

Errors: `409 deploy_disabled`; `409 deploy_requires_approval` (any environment but DEV needs an approved or locked project); `409 no_deploy_target` (no active link for that environment and no execution target with that **Deploy environment**); `422 source_unavailable` (the commit is not on the branch, or the files are missing); `409 linked_workflow_missing` (the linked workflow was deleted in n8n: unlink it on the Implementation tab, then deploy again); `409 linked_workflow_not_deployed` (the flow is linked to a workflow in that environment, but IMP does not own that workflow: the link was made by hand and no earlier `ok` deployment of this flow recorded that workflow for this environment and target, so a hand-made workflow is never overwritten: unlink it on the Implementation tab to deploy a new one next to it); `409 deploy_in_progress` (another deploy of this flow is running, also in another app instance; try again shortly); `422 source_rejected` (a secret-looking value in the workflow, including a quoted literal inside an expression in a sensitive field); `502` when n8n is unreachable or refuses the call. Every attempt that reached n8n is recorded with the workflow ids it created, and the main workflow is linked before it is activated, so a retry after a failure reuses those workflows instead of creating copies. A CI deploy that is refused (`4xx`) can be retried at once; after a `502` the 30 s throttle applies. The n8n API key of the target needs the scopes `workflow:create`, `workflow:update`, `workflow:activate` and `workflow:deactivate` ([`operations.md`](./operations.md#switching-it-on-and-the-n8n-key)).

[↑ Back to TOC](#table-of-contents)

### `ci`

Routes for CI pipelines (`src/api/routes/ci.ts`), authenticated **only** by an API token: `Authorization: Bearer imp_…`. Projects are addressed by stable ID (for example `PROJ-01`).

| Method | Path | Scope | Purpose |
|---|---|---|---|
| `GET` | `/ci/projects/:stableId/drift[?failOn=drift\|error]` | `drift:read` | The stored project report |
| `POST` | `/ci/projects/:stableId/flows/:flowStableId/deploy` | `deploy:write` | Deploy the merged workflow of a flow. Body as `POST /flows/:id/deploy` (`{environment, commitSha?, activate?}`). One deploy per flow and environment every 30 seconds (`429 deploy_throttled`, with `retryAfterSeconds`). Recorded as `deployed_via` `ci`, `deployed_by_name` `ci:<token name>`. Returns `{project, flow, ok: true, …}` plus the [`deploy`](#deploy) result |
| `POST` | `/ci/projects/:stableId/drift/check[?failOn=drift\|error]` | `drift:check` | Check every link now, then the report. At most one fresh check per project every 30 seconds; inside that window the call waits for a check still running and then returns the stored report with `throttled: true` |

The answer is the project report above (without `checked_by_name`) plus `project`, `projectName`, `failOn` and `ok` (and `checked`, `throttled` on `POST`). With `failOn=drift` (default), `ok` is true only when `status` is `in_sync`. With `failOn=error`, warnings pass and `ok` is false when there is no release, the report is `truncated`, or any link has an error finding or is `error`, `no_release`, `unchecked` or stale.

Errors: `401` for a missing, unknown, revoked or expired token (or a session cookie instead of a token); `403` for a missing scope; `404` for a project that does not exist, is archived or belongs to another client than the token's; `409 drift_check_disabled` while the drift check is off (`409 deploy_disabled` on the deploy route). A client-restricted token sees only its client's projects; a project or flow of another client answers `404`. Deploy errors are those of the [`deploy`](#deploy) route. `last_used_at_UTC` is updated at most once a minute.

[↑ Back to TOC](#table-of-contents)

## API-only by design

Almost every route has a screen in the web UI. These routes intentionally have none:

| Routes | Why there is no UI |
|---|---|
| `GET` / `POST` / `PATCH /projects/:projectId/members`, `POST …/members/:id/archive`, `…/restore` | Legacy. Superseded by `/projects/:projectId/roles` and the **Project roles** tab on the project Overview; kept for API compatibility |
| `GET` / `POST /ci/projects/:stableId/drift…` | For CI pipelines with an API token; the same report is on Project › **Drift** |
| `POST /ci/projects/:stableId/flows/:flowStableId/deploy` | For CI pipelines with a `deploy:write` token; the same deploy is on Flow › **Deploy** |
| `GET /health`, `GET /openapi.json` (only with `IMP_API_DOCS=1`) | Machine use: health checks and the OpenAPI spec for tools |

[↑ Back to TOC](#table-of-contents)

## API examples with `curl`

These run against the published API port on the host. `curl` sends no `Origin` header, which is fine for Bearer-token requests; with the session cookie, add an allowed header such as `-H 'Origin: http://127.0.0.1:28601'` on unsafe methods (the login request has no cookie yet, so it works without one). `jq` is optional.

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

### Export a project's design

```sh
# -OJ saves the file under the server's name, e.g. PROJ-03-design-2026-11-22.pdf
curl -s -b cookies.txt -OJ "http://127.0.0.1:28601/api/v1/projects/$PID/export.pdf"

# The same design as JSON or YAML
curl -s -b cookies.txt -OJ "http://127.0.0.1:28601/api/v1/projects/$PID/export.json"
curl -s -b cookies.txt -OJ "http://127.0.0.1:28601/api/v1/projects/$PID/export.yaml"
```

[↑ Back to TOC](#table-of-contents)

### Create a system in an existing project

```sh
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/projects/$PID/systems" \
  -H "content-type: application/json" \
  -d '{"name":"My CRM","role":"source","hosting":"saas","authMethod":"api_key","baseUrl":"http://localhost:28602"}'
```

[↑ Back to TOC](#table-of-contents)

### Preview a mapping

```sh
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/mappings/$MID/preview" \
  -H "content-type: application/json" \
  -d '{"record":{"id":"c-1001","email":"  ann@example.com ","status":"A"}}' | jq
# 200 {"ok":true,"out":{…},"warnings":[]}
```

[↑ Back to TOC](#table-of-contents)

### Run the completeness check

```sh
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/projects/$PID/completeness" \
  | jq '{status, counts, findings: [.findings[] | {rule, severity, entityRef}]}'
```

[↑ Back to TOC](#table-of-contents)

### Link a flow to an n8n workflow

Needs the execution adapter on, a target set up by an admin, and the integration manager role on the project.

```sh
# Targets this project may use
curl -s -b cookies.txt "http://127.0.0.1:28601/api/v1/projects/$PID/execution-targets" | jq '.[] | {id, name}'

# Find the workflow on target 1
curl -s -b cookies.txt "http://127.0.0.1:28601/api/v1/projects/$PID/execution-targets/1/workflows?search=customer" \
  | jq '.items[] | {id, name, active}'

# Link it for environment 3 of flow 4
curl -s -b cookies.txt -H 'Content-Type: application/json' \
  -X POST "http://127.0.0.1:28601/api/v1/flows/4/implementations" \
  -d '{"environmentId":3,"executionTargetId":1,"externalWorkflowId":"aB3dE5fG7hI9"}' \
  | jq '{id, workflow_name, last_execution_status, sync}'
```

[↑ Back to TOC](#table-of-contents)

### Run the drift check from CI

Needs both adapters on, a design release and an API token with scope `drift:check` (Admin › **API tokens**). The token is read from a variable, never typed into the command line.

```sh
curl -s -X POST -H "Authorization: Bearer $IMP_TOKEN" \
  "http://127.0.0.1:28601/api/v1/ci/projects/PROJ-01/drift/check?failOn=drift" \
  | jq '{ok, status, release: .release.tag, counts}'
```

A pipeline step fails when `ok` is false, for example with `jq -e '.ok'`. See [`operations.md`](./operations.md#drift-check-in-ci) for a Forgejo Actions workflow.

[↑ Back to TOC](#table-of-contents)

### Generate and deploy a flow

Needs both adapters on, an approved or locked project, a Git target and a signed-in integration manager (cookie in `cookies.txt`, see [Log in and keep the cookie](#log-in-and-keep-the-cookie)). Generate a skeleton, review and merge the pull request it opens, then deploy to DEV:

```sh
# Branch and pull request
curl -s -b cookies.txt -X POST "http://127.0.0.1:28601/api/v1/flows/4/generate" \
  | jq '{id, status, branch, prUrl, warnings}'

# After the merge: deploy and activate on DEV
curl -s -b cookies.txt -H "Content-Type: application/json" \
  -X POST "http://127.0.0.1:28601/api/v1/flows/4/deploy" \
  -d '{"environment":"DEV","activate":true}' \
  | jq '{status, workflowId, workflowUrl, activated, created}'
```

From CI the same deploy uses a `deploy:write` token and stable IDs: `POST /api/v1/ci/projects/PROJ-01/flows/FLOW-01/deploy` with the same body. See [`operations.md`](./operations.md#deploy-from-ci) for a Forgejo Actions workflow.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
