# IMP user guide

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This guide walks a project manager or integration lead through the IMP web UI, from signing in to signing off a project, using the sample **ACME Sync** project as the running example. It describes what the UI does today. A few parts of the model (path intermediary links, the webhook secret variable, PII redaction) can only be changed through the API for now; each section says so where it matters, and [What's not in this guide](#whats-not-in-this-guide) lists them in one place.

For the model behind the screens, read [concepts.md](./concepts.md) first. To install and start IMP and load the sample project, see [operations.md → First start and sample data](./operations.md#first-start-and-sample-data).

Every date and time in the UI is shown in your local time zone as `yyyy-MM-dd HH:mm:ss` (for example `2026-11-21 14:05:09`). The database stores UTC.

## Table of Contents

- [1. Sign in, Home and the project list](#1-sign-in-home-and-the-project-list)
- [2. Creating a new project](#2-creating-a-new-project)
- [3. Tour of the project shell](#3-tour-of-the-project-shell)
  - [3.1 Export the design as a PDF](#31-export-the-design-as-a-pdf)
- [4. Filling in the model, tab by tab](#4-filling-in-the-model-tab-by-tab)
  - [4.1 People](#41-people)
  - [4.2 Systems](#42-systems)
  - [4.3 Endpoints (nested under Systems)](#43-endpoints-nested-under-systems)
  - [4.4 Connections](#44-connections)
  - [4.5 Mappings and field rules](#45-mappings-and-field-rules)
  - [4.6 System of record (SoR)](#46-system-of-record-sor)
  - [4.7 Firewall rules](#47-firewall-rules)
  - [4.8 Credentials](#48-credentials)
  - [4.9 Path intermediaries](#49-path-intermediaries)
  - [4.10 Requirements and business rules](#410-requirements-and-business-rules)
  - [4.11 Error handling](#411-error-handling)
  - [4.12 Environments](#412-environments)
  - [4.13 RACI assignments](#413-raci-assignments)
  - [4.14 Project roles and People roles](#414-project-roles-and-people-roles)
  - [4.15 Risks, assumptions, open questions and glossary](#415-risks-assumptions-open-questions-and-glossary)
- [5. Validate — the readiness check](#5-validate--the-readiness-check)
- [6. Map — the relationship map](#6-map--the-relationship-map)
  - [6.1 What the map shows](#61-what-the-map-shows)
  - [6.2 Using the map](#62-using-the-map)
- [7. Flows — creating and configuring](#7-flows--creating-and-configuring)
- [8. Preflight on DEV](#8-preflight-on-dev)
- [9. Run now (DEV)](#9-run-now-dev)
- [10. Triggering flows](#10-triggering-flows)
  - [10.1 From the UI](#101-from-the-ui)
  - [10.2 From a scheduled cron](#102-from-a-scheduled-cron)
  - [10.3 From an inbound webhook](#103-from-an-inbound-webhook)
- [11. Dead-letter](#11-dead-letter)
- [12. Audit](#12-audit)
- [13. Archiving and restoring entities](#13-archiving-and-restoring-entities)
- [14. Project-manager checklist (sign-off)](#14-project-manager-checklist-sign-off)
- [15. Roles and permissions](#15-roles-and-permissions)
- [16. Clients](#16-clients)
- [17. The integration manager](#17-the-integration-manager)
  - [17.1 Locking a project](#171-locking-a-project)
- [18. Platform admin: users and groups](#18-platform-admin-users-and-groups)
  - [18.1 Users](#181-users)
  - [18.2 Groups](#182-groups)
  - [18.3 People directory](#183-people-directory)
  - [18.4 Settings: the owning company](#184-settings-the-owning-company)
- [What's not in this guide](#whats-not-in-this-guide)
- [License](#license)

## 1. Sign in, Home and the project list

Open the web UI. You land on **Sign in to IMP**. Enter the email and password and press **Sign in**. The page reminds you that the first admin comes from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `_PASSWORD`. If your session expires, any page sends you back here and returns you to where you were after signing in. Otherwise you land on **Home**.

If an admin created your account or reset your password, you signed in with a **temporary password**. IMP then opens **Change password** and nothing else works until you choose a new one: enter the temporary password, a new password of at least 12 characters, and the new password again, and press **Change password**. Your other sessions are signed out. You can change your password at any time by clicking your name in the header.

The header, on every page, shows:

- **IMP — Integration Management Platform** (links to Home);
- **Projects** and **Clients**, and **Admin** for platform admins (see [section 18](#18-platform-admin-users-and-groups));
- **Documents**, which opens this user guide inside the app (at `/documents/user-guide`). The table-of-contents links jump to each section, and links to other files in the repository open on GitHub;
- **API docs**, which opens the interactive API reference;
- your name (or email) and your global role (`admin`, `editor` or `viewer`); click it to change your password;
- the theme toggle (dark by default; the button shows **Light** or **Dark** for the theme it switches to, and your choice is remembered in this browser);
- **Logout**.

If the UI cannot reach the API you see "Could not reach the IMP API: …" with a **Retry** button.

Pages with several blocks of content (a client, a project's **Overview**, a flow, **Validate** and **Map**) show one block at a time behind **in-page tabs**. The selected tab is kept in the address as `?tab=<key>`, so a reload, the browser's Back button or a shared link opens the same tab (for example `?tab=raci` on Overview).

**Home** is a full-width dashboard with three cards. **Welcome** briefly explains what IMP is for. On a wide screen, **Recent projects** and **Getting started** sit side by side below it; on a narrow screen they stack. **Recent projects** shows your 10 most recently updated active projects (ID, name, client, systems, status, a lock pill when the project is locked, and last-updated time, in your local time); click one to open it. **Getting started** lists the practical fill-in order described in [section 4](#4-filling-in-the-model-tab-by-tab). When you have a project, each step links to that tab in your most recent project. The **All projects** button opens the project list, and **API docs** opens the API reference.

The **Projects** page lists the projects you can see: all projects for an admin, otherwise the projects you hold a role on, directly, through a group, or through their client (see [section 15](#15-roles-and-permissions)). Projects are grouped by client, with **Unassigned** last; the client name links to its client page. The **Client** select at the top shows one client only, or only the unassigned projects. Columns are ID, Name, Status, My role, Integration manager and Created. The Status column also shows a lock pill when the project is locked: **Locked by admin**, **Locked by integration manager**, or **locked** for an approved project (see [17.1](#171-locking-a-project)). Archived projects are hidden; tick **Show archived** to include them (a small badge shows how many there are). Click a row to open the project. Archived projects cannot be opened until they are restored. When there are more rows than fit on one page, **Prev** / **Next** buttons appear below the table.

If you are an editor or integration manager of a project, its row has **Edit** (opens the project's **Overview** on the **Description** tab, ready to edit; see [section 3](#3-tour-of-the-project-shell)) and **Archive** / **Restore**. **Edit** is hidden while the project is locked or approved. Archiving and restoring a project is for admins only. Moving a project to another client (the **Client / System** field) needs a platform admin, or a client admin of both clients.

[↑ Back to TOC](#table-of-contents)

## 2. Creating a new project

You need the global role `admin` or `editor`, and (unless you are an admin) the role client admin or editor on the client the project goes into. Without the global role the **New project** button is hidden.

1. On **Projects**, press **New project**. The **New project** page opens (`/projects/new`); **Cancel** takes you back to the list.
2. Fill in:
   - **Name** (required; must be unique among active projects);
   - **Client / System**: the client the project belongs to. The list shows the clients you may create projects in; admins may leave it empty (**Unassigned**). When you start from **New project in this client** on a client page (`/projects/new?clientId=<id>`), the client is already set and shown;
   - **Status**: Draft or In review. Approved is listed, but a project cannot be created as approved (the API refuses it); approve it later, once it has an Accountable (see [4.13](#413-raci-assignments));
   - **Problem statement**, **Desired outcome**, **Scope**, **Out of scope**.
3. Press **Create**. IMP issues the next `PROJ-NN` ID, creates the DEV, TEST, STG and PROD environments and a default error-handling policy, makes you the project's **integration manager** (see [section 17](#17-the-integration-manager)), and opens it.

[↑ Back to TOC](#table-of-contents)

## 3. Tour of the project shell

Inside a project the top bar shows **← Projects**, the project's client (a link to the client page), its stable ID, its name, an **archived** tag if it is archived, your role on the project, and a lock pill when the project is locked (**Locked by admin**, **Locked by integration manager** or **Approved — locked**; hover it to see when, by whom and why). Integration managers and admins also see **Lock**, **Unlock**, **Admin lock** or **Back to draft** there; see [17.1 Locking a project](#171-locking-a-project). Platform admins, and anyone who is the project's **Product owner**, **Project manager** or **Integration developer**, also see **Export PDF** at the right of the bar; see [3.1](#31-export-the-design-as-a-pdf). If you open a project you have no role on (or one that does not exist), you see "Project not found, or you are not a member of it."

The project has 21 tabs:

| Tab | What it holds |
|---|---|
| Overview | Description, integration manager, RACI, roles, risks, assumptions and open questions |
| Systems | Systems, each with its endpoints and people |
| Connections | Network connections between endpoints |
| SoR | System-of-record entries |
| Mappings | Data mappings |
| Credentials | Credential locations (env var names, never values) |
| Firewall | Firewall rules |
| Path | Path intermediaries |
| Functional reqs | Functional requirements (FR-NN) |
| Non-functional | Non-functional requirements (NFR-NN) |
| Business rules | Business rules (BR-NN) |
| Error handling | Error-handling policies: retries, partial failure, dead-letter, alerts |
| Environments | The project's environments (DEV, TEST, STG, PROD, …) |
| Glossary | Project terms and their definitions |
| Flows | Flows, and per flow: preflight, run, recent runs |
| Validate | The readiness check |
| Dead-letter | Failed records and reprocessing |
| RACI | A read-only RACI matrix of work items and people |
| People | People involved in the project |
| Map | A relationship map of every active record in the project |
| Audit | Every write to the project |

**Overview** shows the project name, ID and status, and eight in-page tabs:

- **Description**: client, problem, desired outcome, scope, out of scope, created and updated. Editors and integration managers of an unlocked project see **Edit**, which turns the tab into the project form with **Save changes**. At the bottom the tab shows the active counts: systems, connections, mappings, flows, firewall rules, people, credential locations and SoR entries. Counts are taken from at most 1000 rows; beyond that it says "(first 1000 rows)";
- **Integration manager** (see [section 17](#17-the-integration-manager));
- **RACI** for the project (see [4.13](#413-raci-assignments));
- **Project roles**: who can see and change the project (`?tab=access`);
- **People roles**: the roles you can give to people on the People tab (`?tab=people-roles`). Both are described in [4.14](#414-project-roles-and-people-roles);
- **Risks**, **Assumptions** and **Open questions**: the project's open items, each with RACI (see [4.15](#415-risks-assumptions-open-questions-and-glossary)).

Most data tabs share one layout:

- a header with the tab title and its API path;
- **Show archived** (off by default; a badge counts archived rows on the current page);
- **New**, which opens the create form on its own page;
- a table; click a row (or **Edit**) to open that record on its own page;
- **Archive** / **Restore** on each row. Nothing is ever deleted;
- **Prev** / **Next** when there are more than 100 rows.

A list and a record never share a page. The list page shows only the list, plus the related-record lines under rows (endpoints and people under systems, RACI under connections, and so on). A record opens at `<list>/<id>`, for example `/projects/2/mappings/14`. That page shows the stable ID pill and `#id`, the edit form with **Save changes**, and **Close**. **Close** and **Save changes** take you back to the list exactly as you left it: the same page and the same **Show archived** setting (kept in the list address as `?offset=N` and `?archived=1`). **New** opens `<list>/new`, for example `/projects/2/mappings/new`; **Create** takes you to the new record's page, and **Cancel** back to the list. Archived records cannot be opened; restore them from the list first. **Flows**, **Projects**, **Clients** and **Admin > Groups** split lists and records the same way (see their sections).

Fields marked `*` are required. Viewers can open every tab, but see it read-only: **New**, **Edit** and **Archive** are hidden, and opening a record shows a read-only notice instead of the edit form. The same happens for everyone while the project is locked or approved (see [17.1](#171-locking-a-project)). The server checks every change again, so a stale page still answers with a permission error.

[↑ Back to TOC](#table-of-contents)

### 3.1 Export the design as a PDF

**Export PDF** in the project's top bar downloads the whole design as one printable PDF, for review meetings, sign-off or handing the design to someone without an IMP account. Only platform admins and people with the **Product owner**, **Project manager** or **Integration developer** role on the project (under **People → Project roles**) can export. The role counts for you when the person who holds it is linked to your login, for example because you were added to the project's people as a user; your access role (viewer, editor, integration manager) alone is not enough. Everyone else does not see the button. The button shows **Exporting…** while the server builds the file, and an error next to it if the export fails.

The PDF is built on the server from the current database state each time you click, so it always matches what the tabs show. Archived records are left out. It contains:

- a **title page** with the project's stable ID and name, its client, its status and lock state, and the export time (`yyyy-MM-dd HH:mm:ss UTC`);
- a **contents** page listing every section and sub-section with its page number (in a PDF viewer the entries are also clickable, and the sections appear as bookmarks);
- the sections: Overview; People & RACI; Systems & endpoints; Connections & network; Credentials (locations and env var names, never secret values); Data mappings; Systems of record; Flows; Firewall rules; Requirements, rules & policies; Risks, assumptions & open questions; and Glossary;
- a running header with the project's ID and name, and a footer with `Page n of m` and the license line, on every page except the title page.

A flow lists its **Endpoint A** and **Endpoint B**, and its **Direction** names them, for example `A → B (SYS-A.E1 – Customers → SYS-B.E1 – Invoices)`. Each record is printed as a two-column field list, and lists of records as tables whose header row repeats on every page the table continues on. Empty values are shown as `—`. People are listed alphabetically by name, and a person with more than one project role gets one row in **Project roles** with all their roles together (each role's notes are prefixed with the role). The file is named `<stable ID>-design-<yyyy-MM-dd>.pdf`, for example `PROJ-03-design-2026-11-22.pdf` (the date is the export date in UTC).

The same file is available from the API as `GET /api/v1/projects/:projectId/export.pdf`; members without one of these roles get `403`, non-members `404`. See [api-reference.md](./api-reference.md).

[↑ Back to TOC](#table-of-contents)

## 4. Filling in the model, tab by tab

A practical order is: Systems and their Endpoints, Connections, SoR, Mappings, then Credentials, Firewall, Path, the requirements tabs, Error handling and Environments. Flows come last (section 7). The project tabs follow this order. The Validate tab tells you what is still missing at any point.

Add people on the **People** tab whenever you know them (it sits near the end of the tab bar). You need them before you can link them to a system in [4.2 Systems](#42-systems) or give them a RACI role in [4.13](#413-raci-assignments).

[↑ Back to TOC](#table-of-contents)

### 4.1 People

The **People** tab lists the people involved in the project: sponsors, SMEs, engineers, approvers, vendor contacts. People are contacts; they do not sign in (for sign-in access, see [4.14 Project roles and People roles](#414-project-roles-and-people-roles)). The integration manager's contact is linked to their login user (see [section 17](#17-the-integration-manager)).

Columns: #, Name, Scope, Email, Org, Notes. Form fields: **Full name** (required), Email, Phone, Channel (slack/teams/…), Organisation, Department, Notes / area of ownership.

**Project, client and global people.** The **Scope** pill shows where a person is kept:

- **Project**: belongs to this project only. **New** on the People tab always creates a project person.
- **Client**: kept in the client's directory (the client page's **People** tab, see [section 16](#16-clients)) and usable on every project of that client.
- **Global**: kept in the platform-wide directory (**Admin**, **People**, see [18.3](#183-people-directory)) and usable on every project.

Client and global people are *central*: one record, added to as many projects as needed, so you do not re-type the same person on each project.

- **Add from directory**: start typing a name or email and pick a match. The list offers global contacts, the client's contacts and platform users who are not on the project yet. Picking a user adds that user's global contact, created from their name and email if they have none. Needs editor access on an unlocked project.
- A central row is **read-only** on the project. It has a link to its directory record (edit it there; changes show on every project) and **Remove from project**. Removing takes the person off the project's list and pickers, but their existing roles, RACI assignments and system and connection links stay as history.
- **Make central** on an own project person moves it into the client directory (needs client admin) or the global directory (needs platform admin) and keeps it on this project with all its links. It is refused when the linked user already has a global contact.
- Redacting a central person's personal data affects every project it is on.

Roles, RACI and system links can use any person on the list, own or central.

In ACME Sync the seed creates Ada Sponsor, Bob Lead, Cara CRM SME, Dan Billing SME, Eve Net Eng and Frank Sec. Each person can have a **Phone** (contact number), which is shown next to them wherever they are linked to a system. To put a person on a system, use **Manage people** on the Systems tab (see [4.2 Systems](#42-systems)). To make a person responsible for a connection, use the connection's **People** panel (see [4.4 Connections](#44-connections)).

**Roles on the project.** Each person row has a **Manage roles** button (editors, while the project is not locked) or **View roles** (everyone else, or when the project is locked). It opens a dialog that lists the person's roles on the project:

- **Add**: pick a role from the list, type optional notes, and press **Add**. A person can hold several roles, but each role only once;
- **Remove** takes a role off the person.

The roles come from the project's **People roles** list:

- the built-in roles, always available: Sponsor, Delivery manager, Project manager, Business analyst, Solution architect, Lead engineer, Integration developer, System SME, Firewall engineer, Security approver, Tester and Product owner;
- the roles added on the project's client (see [section 16](#16-clients));
- the roles added on this project (see [4.14 Project roles and People roles](#414-project-roles-and-people-roles)).

You cannot type a role that is not in the list; ask a client admin or the integration manager to add it. When a role is archived it disappears from the list, but people who already have it keep it and still show it. Project roles describe what someone does on the project; RACI ([4.13](#413-raci-assignments)) says who answers for a piece of work.

[↑ Back to TOC](#table-of-contents)

### 4.2 Systems

The **Systems** tab lists the applications taking part. Columns: ID (`SYS-A`, `SYS-B`, …), Name, Role, Vendor, Auth, Base URL, Hostname, Created.

Form fields: **Name** (required), Role (source / target / both), Vendor, Product, Version, Hosting, Auth method, Base URL, Hostname, IP address, API doc URL, Sandbox available, **System-of-record for**, Notes.

**Hostname** is a plain RFC 1123 hostname such as `crm.acme.internal` (no `https://`, port or path), and **IP address** is an IPv4 or IPv6 address. Both are optional; an invalid value is refused with a validation error. They are used to prefill connection hosts and IPs (see [4.4 Connections](#44-connections)).

**System-of-record for** is read-only. It lists the [SoR entries](#46-system-of-record-sor) that point at this system ("Derived from SoR entries that point at this system."). On a new system it says "Save the system first to link SoR entries."

Under each active system row a line lists its people, for example "People (3): Bob Lead (Manager), Cara CRM SME (SME), Dan Billing SME (Backup SME)", with a **Manage people** button. Each name is a link that opens that person on the **People** tab. The button opens a dialog:

- each linked person is shown with their contact number (or "no contact number"; set it on the People tab), email, a **role** dropdown and **Remove**;
- roles are **Manager**, **SME** and **Backup SME**. A system can have any number of each, so you can add several backup SMEs. One person can also hold more than one role on the same system;
- to add someone, pick a person and a role and press **Add**. The same person with the same role cannot be added twice ("Already has that role.");
- changing the dropdown saves the new role straight away. **Remove** archives the link, and the person can be added again later.

Below the people line, a "└─ RACI: …" line and a **Manage RACI** button handle the system's RACI assignments (see [4.13](#413-raci-assignments)).

Every change is written to the Audit tab. The API is `GET`/`POST /systems/:id/people`, `PATCH /systems/:id/people/:linkId` and `POST /systems/:id/people/:linkId/archive`.

The readiness check warns when a system has no Base URL or no Auth method, and blocks a project with fewer than two active systems. ACME Sync has ACME CRM (source), ACME Billing (target) and ACME Notifier (target; its base URL is deliberately unreachable), with the hostnames `crm.acme.internal` (10.20.1.10), `billing.acme.internal` (10.20.2.10) and `notifier.acme.internal` (10.20.3.10). Bob Lead is Manager of CRM and Billing. Cara is SME on CRM and Backup SME on Billing; Dan is the reverse.

[↑ Back to TOC](#table-of-contents)

### 4.3 Endpoints (nested under Systems)

Endpoints belong to a system. On the Systems tab, press **Manage endpoints** on a system's row. A dialog **Endpoints for &lt;system&gt;** opens with the usual list, **New endpoint**, Edit and Archive / Restore. The endpoints listed under a system row are links too: clicking one opens this dialog with that endpoint ready to edit.

Columns: ID (`SYS-A.E1`, `SYS-A.E2`, …), Name, Mechanism, Path / resource, Created.

Form fields: **Name** (required), Purpose, **Mechanism** (required: rest, soap, graphql, webhook, file_sftp, message_queue, db), Operation (GET, POST, …), Path / resource, Auth method override, Rate-limit notes, Pagination model, Delta supported, Delta field, Idempotency key (JSONPath), Version (JSONPath), Notes.

Things to know:

- Only `rest` and `webhook` endpoints can run today; the other mechanisms are accepted as documentation but fail at preflight (see [engine.md](./engine.md#built-in-connectors)).
- A `webhook` endpoint can be a mapping source, never a target.
- A webhook trigger endpoint needs **Idempotency key (JSONPath)**, for example `$.id`, or its flow is not ready.
- **Version (JSONPath)** (optional, webhook endpoints), for example `$.updatedAt`: a redelivered record with the same key but a changed version is processed again instead of skipped.
- The webhook signing-secret variable (`webhookSecretEnvVar`) is set through the API only; without it the shared `IMP_WEBHOOK_SHARED_SECRET` is used, which is accepted for non-PROD environments only.
- Every active system needs at least one active endpoint.

**Environment overrides.** Each active endpoint row has an **Environment overrides** panel. It lists the project's environments (see [4.12 Environments](#412-environments)), each with the **Base URL** that endpoint uses there. Type a base URL for an environment and save it to override the system's base URL in that environment; environments without an override use the default. **Clear** removes the override, and the endpoint falls back to the default base URL again. Preflight and runs in that environment use the override.

[↑ Back to TOC](#table-of-contents)

### 4.4 Connections

A connection records the network path from a source endpoint to a destination endpoint. Columns include ID (`CONN-NN`), Name, Source host, Dest host, Ports, Proto and Direction.

Form fields: **Name** (required), **Source endpoint** and **Dest endpoint** (required, picked from the project's endpoints), Ports, Protocol, **Direction** (required: outbound / inbound), Source host, Source IP, Source CIDR, Dest host, Dest IP, Dest CIDR, Notes.

When you pick a source or dest endpoint, any empty host and IP fields on that side are filled from the endpoint's system (its **Hostname** and **IP address**). Fields you already typed are left alone. The values are saved on the connection itself: changing the system later does not change existing connections. Hosts must be RFC 1123 hostnames and IPs valid IPv4 or IPv6 addresses.

Each active connection row has a "└─ RACI: …" line with a **Manage RACI** button (see [4.13](#413-raci-assignments)).

The flow's preflight shows each connection as `host (ip) → host (ip) : ports`, using the environment's overlay values where they exist.

**Environment overrides.** Each active connection row has an **Environment overrides** panel. Per environment (see [4.12 Environments](#412-environments)) you can override the source host, source IP, source CIDR, dest host, dest IP, dest CIDR and ports. A field left empty uses the connection's own value. **Clear** removes the override for that environment, so the connection falls back to its default values there. The same host and IP rules apply as on the connection form.

**People.** Each active connection row also has a **People** panel: the people responsible for that network path.

- **Add**: pick a project person, a **responsibility** (source SME, dest SME, firewall engineer, security approver, cert owner, proxy owner, VPN owner, DNS owner or on-call), a **side** (source, destination, network or both) and optional notes.
- **Edit** changes the responsibility, side or notes of a link.
- **Remove** archives the link; the person can be added again later.

These people are listed in the flow's preflight, drawn on the [relationship map](#6-map--the-relationship-map) and printed in the PDF export.

Both endpoints must stay active: archiving an endpoint that an active connection uses blocks the project in Validate.

[↑ Back to TOC](#table-of-contents)

### 4.5 Mappings and field rules

A mapping says how one entity moves from a source endpoint to a target endpoint. Columns include ID (`MAP-NN`), Entity, Dir and Match by.

Form fields: **Entity** (required, e.g. `Customer`), **Source endpoint** and **Target endpoint** (required), Direction, Match strategy, Source unique field, Target unique field, Unmapped policy, Enum lookups (JSON), Notes.

- With Match strategy `source_field`, **Source unique field** is required (Validate blocks otherwise).
- **Enum lookups (JSON)** holds named translation tables, for example `{"status":{"A":"active","I":"inactive"}}`.
- Every entity you map needs an [SoR entry](#46-system-of-record-sor).

**Field rules** say which source field goes to which target field, through which operator. Each mapping row has a **Field rules** panel that lists its rules in ordinal order. Editors of an unlocked project can:

- **Add** a rule: **Ordinal** (the order the rules apply in, lowest first), **Source field** (required) and Source type, **Target field** (required) and Target type, **Transform** (the operator, `copy` by default) and **Args (JSON)** for the operator, **Required**, **Default if empty** and Notes;
- **Edit** a rule to change any of these fields;
- **Archive** a rule to stop it applying, and **Restore** it again (tick **Show archived** in the panel to see archived rules).

Rules apply in ordinal order, so a later rule can build on an earlier one. The operators and their arguments are described in [engine.md](./engine.md#the-transform-dsl). An invalid **Args (JSON)** value is refused. In ACME Sync the Customer mapping copies `id` to `externalId`, trims `email` and `fullName`, and translates `status` through the enum table above.

[↑ Back to TOC](#table-of-contents)

### 4.6 System of record (SoR)

The **SoR** tab says which system owns the truth for each entity. Columns: #, Entity, System, Conflict policy, Created. Form fields: **Entity** (required), **System (SoR)** (required), Conflict policy (source_wins / target_wins / last_write_wins / field_merge / manual_queue), Notes.

Only one active entry per entity is allowed; a second one is refused with a uniqueness error. ACME Sync has Customer owned by ACME CRM and Order owned by ACME Billing. The entry also shows up, read-only, on the system's form.

[↑ Back to TOC](#table-of-contents)

### 4.7 Firewall rules

The **Firewall** tab tracks firewall changes; IMP does not change any firewall. Columns: Source, Dest, Ports, Proto, Status.

Form fields: Source host, Source CIDR, Dest host, Dest CIDR, Ports, Protocol, Device / firewall / SG, Change ticket ref, Status (requested / open / verified), Notes.

A rule only shows up in a flow's preflight once it is linked to a connection the flow uses. Each rule row has a **Links** panel that lists the connections and flows the rule is linked to. Pick a connection or a flow and press **Link** to add one; **Unlink** removes it (the link is archived and can be made again). Linked connections and flows are drawn on the [relationship map](#6-map--the-relationship-map) (label `allows`) and listed with the rule in the PDF export. Preflight warns for any linked rule that is not `verified`. In ACME Sync, FW-01 (CRM to Billing, port 28603, verified) is linked to the CRM to Billing connection and to FLOW-01.

[↑ Back to TOC](#table-of-contents)

### 4.8 Credentials

The **Credentials** tab records where each secret lives, never its value. Columns: #, Type, Location, Env var, Created.

Form fields: Connection (optional), Endpoint (optional), **Secret type** (required, e.g. `api_key`), **Store location** (required, e.g. `env:IMP_SYS_A_API_KEY`), Env var name, Rotation cadence, Notes.

- **Env var name** is what the engine reads. It must match `IMP_SYS_` followed by capitals, digits or underscores, for example `IMP_SYS_A_API_KEY`; anything else is refused. Store location is descriptive.
- Attach the credential to an endpoint, a connection, or both. For an endpoint on a flow's connection, the engine uses the most specific match: connection and endpoint, then endpoint only, then connection only.
- The value goes in `.env`; run `./scripts/restart.sh` after changing it. Preflight reports any variable that is not set.

[↑ Back to TOC](#table-of-contents)

### 4.9 Path intermediaries

The **Path** tab lists infrastructure the traffic passes through (proxies, gateways, load balancers, bastions). Form fields: **Component** (required), Role, Host / address, Notes (timeouts, IP allow-list, TLS termination…).

Linking an intermediary to the connections, flows or endpoints it sits in front of is done through the API; once linked, it appears in the preflight report.

[↑ Back to TOC](#table-of-contents)

### 4.10 Requirements and business rules

Three tabs capture requirements:

- **Functional reqs**: Statement (required), Priority (must / should / could / wont), Acceptance criteria.
- **Non-functional**: Category (required), Target (required).
- **Business rules**: Rule (required), Applies to entity, Conflict policy.

IMP issues the IDs (`FR-01`, `NFR-01`, `BR-01`, …) itself. The create form has no ID field; the edit form shows the **Stable ID** read-only.

[↑ Back to TOC](#table-of-contents)

### 4.11 Error handling

The **Error handling** tab holds the project's error-handling policies: how failures should be treated. IMP creates a default policy with every new project. Columns include Retry max, Backoff, Partial failure and Dead-letter.

Form fields:

- **Retry max**: how many times a failed call is retried (0 or more);
- **Backoff**: `fixed`, `linear` or `exponential`, with **Base (ms)**, the first wait in milliseconds;
- **Partial failure**: `continue` (carry on with the other records), `halt` (stop the run) or `rollback` (undo the run's changes);
- **Dead-letter enabled**: whether failed records are kept for reprocessing;
- **Alert threshold**: the number of failures that should raise an alert;
- **Notification target**: who or where to alert, for example a channel or mailbox;
- Notes.

The policy documents the agreed behaviour and is printed in the PDF export under Requirements, rules & policies. The built-in engine does not read it yet. **Archive** / **Restore** work as on the other tabs.

[↑ Back to TOC](#table-of-contents)

### 4.12 Environments

The **Environments** tab lists the project's environments. Every new project starts with DEV, TEST, STG and PROD. Columns: Code, Name, Ordinal.

Form fields: **Code** (required, for example `DEV` or `UAT`), **Name** (required), Ordinal (the sort order; lists and selects show environments in this order), Notes.

- The environments appear in the flow page's **Environment** select and in the **Environment overrides** panels of endpoints and connections (see [4.3](#43-endpoints-nested-under-systems) and [4.4](#44-connections)).
- An archived environment cannot be used for preflight or runs.
- Runs, preflights and reprocessing in **PROD** need the global role admin or editor.

[↑ Back to TOC](#table-of-contents)

### 4.13 RACI assignments

RACI (Responsible, Accountable, Consulted, Informed) ties a person to a work item, such as the project, a system, a connection or a flow, with one role. Add the people on the **People** tab first; a RACI assignment always points at an existing person.

**The RACI panel.** The project **Overview** has a **RACI** tab for the project itself, and each flow's page has one for that flow. It lists the assignments grouped by role (R, A, C, I); each name is a link to that person on the **People** tab. A **No Accountable** warning pill is shown while the work item has no Accountable. Editors of an unlocked project also see:

- an add row: pick a **person**, a **role** and, optionally, **notes**, then press **Add**. The **A** option is disabled while an Accountable exists ("Remove the current Accountable first");
- **Remove** on each assignment. It archives the assignment, so it stays in the Audit tab and can be added again later.

A role cannot be changed in place: remove the assignment and add it again with the new role. Viewers, and everyone while the project is locked or approved, see the panel read-only.

**Systems and connections.** On the **Systems** and **Connections** tabs, each active row has a line such as "└─ RACI: Bob Lead (Accountable), Cara CRM SME (Responsible)" with a **Manage RACI** button that opens a dialog with the same controls as the panel. Viewers and locked projects see **View RACI** instead, with no edit controls.

**The RACI tab.** The **RACI** tab (just before **People**) is a read-only matrix of every work item with assignments against the people in the project: work items are the rows (Project, Systems, Connections, Flows, then any others), people are the columns, and each cell shows the role letter. A legend explains R, A, C and I. The project and flow rows are flagged **No Accountable** when they have none. Each work item is a link to its record. Narrow the matrix with the **work item type** filter, or tick **Missing Accountable only** to see just the rows that still need one. Every active person on the project's People list (its own people and the central people added to it) appears as a column, even with no RACI assignments yet; an archived person still appears while they hold an assignment, and the filters only narrow the work-item rows, not the people columns. Use it as the RACI check before sign-off.

Rules that affect you:

- At most one active Accountable per work item. To change it, remove the current Accountable first, then add the new one.
- A project can only be set to **Approved** (Overview, Description, **Edit**) once it has an active Accountable on the project itself. Validate reports `raci.project.accountable.required` for an approved project without one.
- Preflight warns when a flow has no Accountable.

ACME Sync has Ada Sponsor Accountable on the project, and on FLOW-01 Bob Lead (Accountable), Cara CRM SME (Responsible) and Frank Sec (Consulted).

The same data is available through the API: `GET`/`POST /api/v1/projects/:projectId/raci` (with a work item type, work item ID, role `R`, `A`, `C` or `I`, and person) and `POST /api/v1/raci/:id/archive`. See [api-reference.md](./api-reference.md#people-and-raci).

[↑ Back to TOC](#table-of-contents)

### 4.14 Project roles and People roles

Who can see and change the project, and which roles people can be given, are managed on two in-page tabs of the project **Overview**: **Project roles** (`?tab=access`) and **People roles** (`?tab=people-roles`). They used to be a separate **Access** tab (called Members before that); old `/projects/<id>/access` and `/projects/<id>/members` links now open these Overview tabs. Everyone without a project role does not see the project at all. The roles are explained in [section 15](#15-roles-and-permissions).

- The **Project roles** tab lists every grant on this project: who (a user or a group) and the role.
- **Grant to**: pick **User** or **Group**, type in **Search** to narrow the list, choose one, pick a **Role** (editor or viewer) and press **Grant**. A user or group can hold one role per project; granting a second answers "already has a role here (409)".
- Change a role with the select in the Role column; it saves straight away. **Remove** archives the grant; tick **Show removed** to see removed grants and **Restore** them.
- The integration manager is shown here as read-only ("set on Overview"); appoint or replace them on Overview's **Integration manager** tab.
- **Inherited from the client (read-only)** lists the roles given on the project's client. They apply to this project too and are changed on the client page (see [section 16](#16-clients)).

Only the integration manager, a client admin of the project's client, or a platform admin can change this list; everyone else sees it read-only.

The second tab, **People roles**, holds the roles you can give to people on the People tab (see [4.1 People](#41-people)). It is not about sign-in access; the name keeps it apart from the **Project roles** grants above.

- The built-in roles and the roles added on the client are shown read-only, marked as inherited.
- The integration manager can add the project's own roles: a **Code** (lowercase snake_case such as `data_steward`, which cannot be changed later), a **Label** and an optional sort order. The label and sort order can be edited later. A code that is already a built-in or client role is refused ("role_code_inherited"), and one already used on this project answers 409.
- **Archive** takes a role out of the picker without removing it from people who have it; tick **Show archived** to **Restore** it. Built-in and client roles cannot be hidden here.
- While the project is locked or approved the tab is read-only.

Runs, preflights and reprocessing in **PROD** also need the global role admin or editor, whatever the project role.

[↑ Back to TOC](#table-of-contents)

### 4.15 Risks, assumptions, open questions and glossary

The project's open items are three in-page tabs on the project **Overview**, next to Description, Integration manager, RACI, Project roles and People roles:

- **Risks**: Description (required), Likelihood and Impact (low / medium / high), Mitigation.
- **Assumptions**: Statement (required).
- **Open questions**: Question (required), Status (open / answered / closed), Answer.

They work like the other data tabs: a list with **Show archived**, **New**, a record page to edit, and **Archive** / **Restore**. **Close** on a record returns you to that Overview tab. Old links such as `/projects/<id>/risks`, `/projects/<id>/assumptions` and `/projects/<id>/open-questions` redirect to the matching Overview tab.

**Glossary** stays a top-level project tab: Term (required), Definition (required).

Each risk, assumption and open question has a **RACI** panel under its row. Every active one needs an Accountable person: without one, **Validate readiness** reports an error and the project is **blocked** (see [5. Validate](#5-validate--the-readiness-check)). Archive an item that no longer applies to drop it from the check. All four appear in the PDF export.

[↑ Back to TOC](#table-of-contents)

## 5. Validate — the readiness check

Open **Validate readiness** and press **Run check**. The result has two in-page tabs: **Status** shows the status (**ready**, **warnings** or **blocked**), error and warning counts and the findings, and **Per-flow readiness** lists each flow.

| Rule | Severity | Meaning |
|---|---|---|
| `project.systems.min2` | error | fewer than 2 active systems |
| `system.endpoints.min1` | error | a system has no active endpoint |
| `system.base_url.recommended` | warning | a system has no Base URL |
| `system.auth_method.recommended` | warning | a system has no Auth method |
| `connection.source_endpoint.active` / `connection.dest_endpoint.active` | error | a connection points at an archived endpoint |
| `mapping.unique_key.source_field.required` | error | strategy `source_field` without a Source unique field |
| `sor.entity.required` | error | a mapped entity has no SoR entry |
| `flow.ready` | error | a flow is not ready (reasons below) |
| `raci.project.accountable.required` | error | an approved project has no Accountable |
| `raci.open_question.accountable.required` / `raci.assumption.accountable.required` / `raci.risk.accountable.required` | error | an active open question, assumption or risk has no Accountable (any project status; does not block flow runs) |

A flow is not ready when it has no mappings, no connections, a `schedule` trigger without a cron, a `webhook` trigger without a trigger endpoint, or a webhook trigger endpoint without an idempotency key JSONPath. Each reason is listed next to the flow. The same flow check runs before every run, so a blocked flow cannot run.

[↑ Back to TOC](#table-of-contents)

## 6. Map — the relationship map

The **Map** tab (between **People** and **Audit**) draws one diagram of the whole project: every active record and how it links to the others. It is read straight from the database each time you open the tab, so it always shows the current state. Archived records are left out. Any project member, viewer or editor, can open it.

Use it to check the model at a glance before you sign off: a system with no endpoint, a connection nobody is responsible for, or a mapping that no flow uses stands out quickly.

[↑ Back to TOC](#table-of-contents)

### 6.1 What the map shows

Records are drawn in six groups:

| Group | Records |
|---|---|
| People | People in the project |
| Systems & endpoints | Systems, their endpoints, and SoR entries |
| Connections | Connections between endpoints |
| Infrastructure | Credential locations, firewall rules and path intermediaries |
| Mappings | Mappings |
| Flows | Flows |

The lines between records are labelled:

| From | To | Label |
|---|---|---|
| System | Endpoint | exposes |
| Source endpoint | Connection | source |
| Connection | Destination endpoint | destination |
| Source endpoint | Mapping | source |
| Mapping | Target endpoint | target |
| Flow | Mapping | step N (the mapping's run order) |
| Flow | Connection | uses |
| Flow | Flow | depends on |
| Trigger endpoint | Flow | triggers |
| SoR entry | System | owned by |
| Credential location | Connection or endpoint | secret for |
| Firewall rule | Connection or flow | allows |
| Path intermediary | Connection, endpoint or flow | on path |
| Person | System | Manager, SME or Backup SME |
| Person | Connection | their responsibility on that connection |

A small part of the ACME Sync map looks like this (simplified):

```mermaid
flowchart LR
  P[Cara CRM SME] -- SME --> S[ACME CRM]
  S -- exposes --> E1[List customers]
  E1 -- source --> M[MAP-01 Customer]
  M -- target --> E2[Upsert customer]
  F[FLOW-01 Nightly Customer sync] -- step 1 --> M
```

Requirements (functional and non-functional) and business rules have no links to other records, so they are not drawn on the map. They are listed as chips on the **Unlinked** tab instead (the Map tab has two in-page tabs, **Map** and **Unlinked**); clicking a chip opens that requirement or rule on its own record page.

[↑ Back to TOC](#table-of-contents)

### 6.2 Using the map

- Each record shows its stable ID (where it has one) and its name. Each record type has its own shape; the legend above the map, under the group checkboxes, names each shape.
- The checkboxes above the map hide or show a group. Hiding a group also hides its lines. **Select all** and **Deselect all**, next to the checkboxes, show or hide every group at once. With all groups hidden, the map shows a hint instead of a diagram.
- **Click** a record (or move to it with **Tab** and press **Enter**) to highlight it, its direct links and the records directly linked to it (one hop). Everything else fades. The highlight stays while you scroll, so you can follow the lines across the map. Click the same record again, click an empty part of the map, or press **Esc** to clear it. Clicking another record moves the highlight there.
- While nothing is highlighted, hovering over a record (or moving to it with **Tab**) previews its highlight.
- The map scrolls inside its own box: use the mouse wheel, **Shift** + wheel to scroll sideways, or the scroll bars.
- **Ctrl+click** a record (**⌘+click** on a Mac, or **Ctrl+Enter** from the keyboard) to open that record itself, not just its list:
  - systems, connections, mappings, people, SoR entries, credentials, firewall rules, path intermediaries, requirements and business rules open on their own record page in their tab;
  - an endpoint opens its system's **Manage endpoints** window with that endpoint open for editing;
  - a flow opens the flow's own page.
- These links can be shared, so you can send someone a link to one record. They look like `/projects/<id>/<tab>/<recordId>`, for example `/projects/<id>/connections/<connectionId>`, or, for an endpoint, `/projects/<id>/systems?system=<systemId>&endpoint=<endpointId>`. Older links of the form `?open=<id>` still work and redirect to the record page.
- The map follows the dark or light theme you picked in the header.

The same data is available from the API: `GET /api/v1/projects/:projectId/relationship-map` returns `{ nodes: [{ key, type, id, stableId, label, tab }], edges: [{ from, to, label }] }`. Each node's `tab` is the path of that record under `/projects/:projectId/`, for example `connections/12`, `systems?system=3&endpoint=7` or `flows/4`. Non-members get `404`. See [api-reference.md](./api-reference.md).

[↑ Back to TOC](#table-of-contents)

## 7. Flows — creating and configuring

The **Flows** tab lists flows: ID (`FLOW-NN`), Name, Trigger, Cron, Endpoint A, Dir (`A → B`, `B → A` or `A ↔ B (both ways)`), Endpoint B, Vol, Created. Under each active flow, two lines list its linked **Mappings** (in run order) and **Connections**, the first three of each with a count, the same way the Systems tab lists endpoints and people. A flow with none of either is marked "none yet — flow not ready". Each listed mapping or connection is a link that opens that record on the **Mappings** or **Connections** tab. **Manage mappings** and **Manage connections** open a window to link, unlink and reorder them, just like the **Mappings & connections** tab on the flow's own page. Viewers and locked projects see **View mappings** / **View connections** with no edit controls. **New flow** opens the create page (`/projects/<id>/flows/new`); **Create** opens the new flow's page:

- **Name** (required);
- Direction: `A → B`, `B → A` or `A ↔ B (both ways)`;
- Endpoint A and Endpoint B, side by side (A on the left, B on the right): the two endpoints the flow moves data between. They name the "A" and "B" in Direction, must belong to the project and must be different. Both are optional;
- **Trigger** (required): `schedule`, `poll`, `webhook` or `on_demand`;
- Cron (when schedule/poll): `@minutely`, `@hourly`, `@daily` or `*/N * * * *`;
- Trigger endpoint (when webhook);
- Operations (e.g. `upsert`), Expected volume / run, Notes.

A flow also needs its **mappings** and **connections** linked, in order. Open the flow and use its **Mappings & connections** tab: pick an item and click **Link**, reorder with **↑**/**↓** (mappings run in that order), and **Unlink** to remove one (the link is archived; linking it again reactivates it). Click a linked item's name to open that mapping or connection. Until both lists have at least one item, Validate lists the flow as blocked.

Click a flow's row to open it. The flow page shows its ID, name and trigger, an **Environment** select (DEV, TEST, STG, PROD), **Preflight** and **Run now** buttons, and in-page tabs: **Details** (the flow's edit form with **Save changes**; read-only for viewers), **Mappings & connections**, **RACI** for the flow (see [4.13](#413-raci-assignments)), **Preflight** (once you have run it) and **Recent runs**. **Close** in the header returns to the Flows list. **Edit** on the Flows list opens the flow page on the **Details** tab (`flows/<id>?tab=details`).

ACME Sync has three flows: FLOW-01 Nightly Customer sync (schedule, `@daily`), FLOW-02 Order webhook (webhook), and FLOW-03 Notify customers (on demand, aimed at the unreachable Notifier to show a failure).

[↑ Back to TOC](#table-of-contents)

## 8. Preflight on DEV

Preflight is a read-only check that the chosen environment can run the flow. On the flow page, choose **DEV** and press **Preflight**. A **Preflight** tab appears and is selected; it shows a status (**ok**, **warning** or **failed**) and:

- the source and destination endpoint and whether each connector check passed (for REST, a `GET {base URL}/health` that gets any answer below 500);
- per connection: direction, hosts and ports, linked firewall rules with their status, path intermediaries, the credential env var and whether it is **present** or **MISSING**, and the responsible people;
- the warnings and errors.

Errors (failed) include an unreachable endpoint, a missing credential variable for an endpoint, a webhook endpoint used as a target, and an archived flow or environment. Warnings include a firewall rule that is not verified, a connection credential that is not set, and a flow without an Accountable. Each press stores a preflight report you can list through `GET /api/v1/flows/:id/preflight-reports`.

Preflight in PROD needs the global role admin or editor. Every run also starts with the same preflight, and a failed preflight fails the run.

[↑ Back to TOC](#table-of-contents)

## 9. Run now (DEV)

Choose the environment (start with **DEV**) and press **Run now**. The run is queued; the page shows "Queued job #n; waiting for the worker to pick it up…" and checks every 2 seconds, updating the notice and **Recent runs**, until the run finishes ("Run #r (job #n) finished: succeeded.") or 60 seconds pass. A run that takes longer keeps going; refresh later.

**Recent runs** shows Run, Status (succeeded, partial, failed, running, queued, cancelled), Trigger, Total, OK, Fail, Skip, Started and Finished.

- Records that already succeeded with the same idempotency key are skipped, so running a flow twice does not load them twice.
- Records that fail go to [Dead-letter](#11-dead-letter); the run ends **partial** or **failed**.
- A whole-run failure (for example a failed preflight) is retried by the worker up to `IMP_WORKER_MAX_ATTEMPTS` times.

Running in PROD needs the global role admin or editor. You need project editor rights to run at all.

[↑ Back to TOC](#table-of-contents)

## 10. Triggering flows

A flow runs when someone presses Run now, when the scheduler fires it, or when a signed webhook arrives. Dead-letter reprocessing also starts runs.

[↑ Back to TOC](#table-of-contents)

### 10.1 From the UI

**Run now** on the flow page, as in [section 9](#9-run-now-dev). Any trigger type can be run this way, in any environment you may use.

[↑ Back to TOC](#table-of-contents)

### 10.2 From a scheduled cron

Flows with trigger `schedule` or `poll` and a cron are fired by the worker's scheduler, **in DEV only**. Supported cron values are `@minutely`, `@hourly`, `@daily` and `*/N * * * *`. A scheduled flow is not queued again while a run of it is still waiting or running. Scheduled runs appear in **Recent runs** with trigger `schedule`. See [engine.md](./engine.md#worker-loops) for the details.

[↑ Back to TOC](#table-of-contents)

### 10.3 From an inbound webhook

A flow with trigger `webhook` runs when its trigger endpoint receives a signed request:

```text
POST /api/v1/webhooks/<projectId>/<endpointId>
x-imp-environment: DEV
x-imp-signature: sha256=<hex HMAC-SHA256(secret, "DEV" + "." + raw body)>
```

- `<projectId>` and `<endpointId>` are the numeric `#id`s shown on the record pages.
- The secret is the value of the endpoint's webhook secret variable, or `IMP_WEBHOOK_SHARED_SECRET` when none is set.
- `x-imp-environment` defaults to `DEV`.
- The request is only queued: IMP answers `202` with `{"jobId": …, "queued": true}`, and the run follows shortly. A bad signature answers `401`; no secret configured answers `503`.
- The endpoint's Idempotency key (JSONPath) picks the record key, so a re-delivered webhook does not load the record twice.

To try FLOW-02 from inside the pod, sign and send a test order with Bun in the `imp-dev` container (replace the two IDs):

```bash
./scripts/exec.sh bun -e '
const env = "DEV";
const body = JSON.stringify({ id: "ORD-1001", customerId: "C-1", total: "42.50", currency: "eur", status: "new" });
const sig = new Bun.CryptoHasher("sha256", process.env.IMP_WEBHOOK_SHARED_SECRET).update(env + "." + body).digest("hex");
const r = await fetch("http://127.0.0.1:28601/api/v1/webhooks/PROJECT_ID/ENDPOINT_ID", {
  method: "POST",
  headers: { "content-type": "application/json", "x-imp-environment": env, "x-imp-signature": "sha256=" + sig },
  body,
});
console.log(r.status, await r.text());'
```

The run then shows up on the flow page with trigger `webhook`. More on webhook secrets in [operations.md](./operations.md#webhook-secrets).

[↑ Back to TOC](#table-of-contents)

## 11. Dead-letter

The **Dead-letter** tab lists records that failed in a run and are still open: DL #, Flow, Source PK, Error, Retryable (yes/no), Attempts, Last reprocess run, When, Updated (the last three only when there is data).

- Source and transform errors are **not retryable**: fix the data or the mapping first. Load errors (for example the target answering with an error) are **retryable**.
- If the same record fails again, the existing row's attempt count goes up; you do not get duplicates.
- **Reprocess** on a row queues a run that replays the stored record with its original idempotency key. The notice says "Dead letter #id queued for reprocessing (job #n). It disappears from this list once the run succeeds." If the reprocess run fails, the row stays, with its attempts and last reprocess run updated.
- **Reprocess all on this page** does the same for every retryable row on the page and skips the rest.
- The button is disabled for rows that are not retryable. A row that is already queued answers "Already reprocessing or not retryable (409)"; without project editor rights you see "You need the project editor role to reprocess dead letters (403)." In PROD you also need the global role admin or editor.

Only reprocessing closes a dead letter. A later normal run that loads the same record successfully does not remove its open dead letter; reprocess it (the record is then skipped as already done, and the row closes). When nothing is open the tab says "No open dead letters."

[↑ Back to TOC](#table-of-contents)

## 12. Audit

The **Audit** tab lists every write to the project, newest first: #, When (local time), Actor, Entity, Id, Action. Each entry is written in the same transaction as the change it records, so there is no change without an audit row. Actions are `create`, `update`, `archive`, `restore`, `redact`, `run`, `reprocess`, `login`, `logout` and `password_reset`. The **Changes** column counts the fields the write changed. Select a row to expand it and see a **Field / Before / After** table: the old value is tinted red and the new value green. Only changed fields are shown; tick **Show unchanged fields** to see the full record. A `create` has no before state and an action such as `run` may have no snapshot at all; the expanded row says so. Secrets (such as password hashes) are never stored in the audit trail. The same values are available through `GET /api/v1/projects/:projectId/audit`.

[↑ Back to TOC](#table-of-contents)

## 13. Archiving and restoring entities

Nothing in IMP is deleted. **Archive** hides a row from active use; **Restore** brings it back. Uniqueness only counts active rows, so after archiving you can create a new row with the same name.

- Lists hide archived rows by default; tick **Show archived** to see and restore them. (On Overview's **Project roles** tab it is **Show removed**; on Users it is **Show deactivated**.)
- Archived records (including projects and flows) cannot be opened until restored.
- Archiving something others depend on can block readiness: an archived endpoint under an active connection blocks the project, and an archived flow cannot run.
- Project archive and restore are admin-only.

[↑ Back to TOC](#table-of-contents)

## 14. Project-manager checklist (sign-off)

Before you set the project to **Approved**:

- [ ] Overview: problem, desired outcome, scope and out of scope are filled in.
- [ ] Overview: the right integration manager is appointed.
- [ ] Project roles (on Overview): the right people and groups are editors and viewers.
- [ ] People: everyone involved is listed, with contact details, and linked to their systems (Systems tab, **Manage people**).
- [ ] Systems: at least two, each with Base URL and Auth method, and each with at least one endpoint.
- [ ] Connections: one per network path, with both endpoints active.
- [ ] SoR: every mapped entity has exactly one system of record.
- [ ] Mappings: unique fields set; field rules added (**Field rules** panel).
- [ ] Credentials: every endpoint that needs a secret has an `IMP_SYS_*` env var name, and the value is set in `.env`.
- [ ] Firewall: every rule linked to its connection and `verified`.
- [ ] Requirements and business rules captured.
- [ ] RACI: an Accountable on the project and on each flow (RACI tab, **Missing Accountable only** shows none).
- [ ] Flows: mappings and connections linked on each flow's page; Validate shows **ready** for every flow.
- [ ] Preflight on DEV is **ok** for every flow; a DEV run succeeds; Dead-letter is empty or explained.
- [ ] Then edit the project on **Projects** and set Status to **Approved**.

Approving the project locks it: nothing in its design can change until an integration manager or admin presses **Back to draft** (see [17.1](#171-locking-a-project)).

[↑ Back to TOC](#table-of-contents)

## 15. Roles and permissions

IMP has roles at three levels. Your **global role** is set by a platform admin. **Client roles** and **project roles** are given to a user or to a group; a group's role applies to every member.

| Level | Role | What it allows |
|---|---|---|
| Platform (global) | admin | Everything: users, groups, clients, the global people directory, all projects and all role grants |
| | editor | May create projects (in clients where you are client admin or editor) and may run, preflight and reprocess in PROD |
| | viewer | No extra platform rights |
| Client | client admin | Edit the client; give client and project roles inside it; appoint integration managers; create projects in it; manage the client's people directory. Acts as integration manager on every project in the client |
| | editor | Editor on every project in the client |
| | viewer | Viewer on every project in the client |
| Project | integration manager | Editor rights, plus managing the project's **Project roles** list (on Overview) and locking or unlocking the project. Exactly one per project, always a user |
| | editor | Change project data and run flows |
| | viewer | Read-only |

Your **effective role** on a project is the highest of everything that applies to you: your own grants and your groups' grants, on the project and on its client (client admin counts as integration manager). The order is viewer, then editor, then integration manager. Platform admins count as integration manager everywhere.

For example, one person can be viewer on client A, client admin on client B, and integration manager of one project in client A: they read every project in A, manage that one project, and manage everything in B.

The UI hides buttons you cannot use, but the server checks every request. A project you have no role on answers "not found" (404); an action your role does not allow answers with a permission error (403).

```mermaid
flowchart LR
  U[User] -->|direct grant| P[Project role]
  U -->|member of| G[Group]
  G -->|group grant| P
  U -->|direct grant| C[Client role]
  G -->|group grant| C
  C -->|inherited by every project in the client| P
  P --> E[Effective role = highest]
```

[↑ Back to TOC](#table-of-contents)

## 16. Clients

A **client** (shown as "Client / System") groups projects, for example all the integrations for one customer. A project belongs to at most one client; projects without one are **Unassigned**.

The **Clients** page (in the header) lists the clients you hold a role on; admins see all of them. Columns are Code, Name, Projects (the number of projects) and My role. Click a row to open the client. Admins also see **New client**, which opens the **New client** page (`/clients/new`: Code, Name and Description; the code is a short unique tag such as `ACME`) and **Archive** / **Restore**. A client with active projects cannot be archived (409); move or archive its projects first.

The client page has five in-page tabs:

- **Details**: the description and its created and updated times. Admins and client admins can **Edit** them (the **Edit** button opens the Details tab);
- **Projects** (with the number of projects): the client's active projects with their integration manager and your role. **New project in this client** opens the new-project form with the client already set (you need the global role admin or editor, and client admin or editor on this client);
- **Client roles** (they apply to every project in this client): the same grant list as the project's **Project roles** tab on Overview, with the roles client admin, editor and viewer. Admins and client admins can grant, change, remove and restore them;
- **People roles**: extra roles for people on every project of this client, added on top of the built-in roles (see [4.1 People](#41-people)). Admins and client admins can add a role (a lowercase snake_case **Code** that cannot change later, a **Label** and an optional sort order), edit its label and order, and **Archive** or **Restore** it. A code that is already a built-in role is refused. Archiving a role removes it from the picker on every project of the client, but people who already have it keep it. Others see the tab read-only;
- **People**: the client's people directory, contacts that can be added to any project of this client (see [4.1 People](#41-people)). Admins and client admins can add, edit, **Archive** and **Restore** them; anyone who can see the client can read the list. A person's record shows **Used on projects**. An archived client's directory cannot be changed.

[↑ Back to TOC](#table-of-contents)

## 17. The integration manager

Every project has exactly one **integration manager** (IM): the login user responsible for the project. The IM has editor rights and also manages the project's **Project roles** list on Overview. Whoever creates a project becomes its IM.

The **Integration manager** tab on the project Overview shows the IM's name and email, with a **Contact in People** link to their person record in this project. Platform admins and client admins of the project's client see **Appoint** (when there is none) or **Replace**: search for a user, pick one and press **Appoint**. IMP then, in one step:

1. ends the previous IM's grant;
2. makes the chosen user the IM;
3. links the user to a person on the project's **People** tab: an own project person already linked to the user (or with the same email) if there is one; otherwise the user's **global** contact (created from the user's name and email if needed) is added to the project. The same IM on several projects therefore shares one contact instead of a copy per project.

A group cannot be the integration manager, and a project cannot have two.

[↑ Back to TOC](#table-of-contents)

### 17.1 Locking a project

A **locked** project keeps its design fixed: nobody can change its description, systems, endpoints, connections, mappings, SoR, credentials, firewall rules, path intermediaries, flows, requirements, RACI, people, their project roles or the project's own People roles. The **New**, **Edit** and **Archive** buttons are hidden on every tab, and the server refuses such changes with a conflict error (409). Everything that *uses* the design keeps working: running flows, preflight, dead-letter reprocessing, inbound webhooks and reconciliation. Managing **Project roles** (grants, roles and appointing the integration manager) also still works, and an admin can still archive or restore the project.

A project is locked in one of three ways. The pill in the project header shows which:

| Pill | How it gets there | How it is removed |
|---|---|---|
| **Locked by integration manager** | The integration manager (or a client admin of the project's client) presses **Lock**, optionally types a reason, and presses **Lock** again | The integration manager or a platform admin presses **Unlock** |
| **Locked by admin** | A platform admin presses **Lock**; on a project already locked by the integration manager the button reads **Admin lock** and then **Raise to admin lock** | Only a platform admin can press **Unlock** |
| **Approved — locked** | The project's status is set to **Approved** | The integration manager or a platform admin presses **Back to draft** |

Hover the pill to see when the project was locked, by whom, and the reason (times in your local time, `yyyy-MM-dd HH:mm:ss`). Each lock and unlock is recorded on the **Audit** tab as `lock` or `unlock`.

Some rules worth knowing:

- An admin lock wins: an integration manager cannot unlock it (permission error, 403), and a project with a manual lock cannot be locked again unless an admin is raising an integration-manager lock.
- An approved project can also get a manual lock on top; the header then shows the manual-lock pill. A manual lock also blocks **Back to draft**: unlock first, then change the status.
- On an approved project the only change allowed is moving its status back to draft or in review; a plain editor cannot make that move (403).
- Through the API, see `POST /projects/:projectId/lock` and `…/unlock` in the [API reference](api-reference.md#project-locks).

```mermaid
stateDiagram-v2
  [*] --> Unlocked
  Unlocked --> LockedByIM: Lock (integration manager)
  Unlocked --> LockedByAdmin: Lock (admin)
  LockedByIM --> LockedByAdmin: Raise to admin lock (admin)
  LockedByIM --> Unlocked: Unlock (integration manager or admin)
  LockedByAdmin --> Unlocked: Unlock (admin only)
  Unlocked --> Approved: Status set to Approved
  Approved --> Unlocked: Back to draft (integration manager or admin)
```

[↑ Back to TOC](#table-of-contents)

## 18. Platform admin: users and groups

Platform admins see **Admin** in the header. It has four tabs, **Users**, **Groups**, **People** and **Settings**, and a link to **Clients**. Anyone else who opens `/admin` sees "This page is for platform admins only."

[↑ Back to TOC](#table-of-contents)

### 18.1 Users

The **Users** tab lists the login users: Email, Name, Global role, Password (a **temporary** tag while the user still has to change it), Last sign-in and Created. Type in the search box to filter by name or email; tick **Show deactivated** to include deactivated users.

- **New user**: enter Email, Display name and Global role, and optionally a temporary password (at least 12 characters). Leave it empty and IMP generates one. After **Create user**, the **Temporary password** dialog shows the password **once**; press **Copy** and pass it on safely. The user must change it at first sign-in.
- **Global role**: change it with the select in the row; it saves straight away. You cannot remove your own admin role, and the last active admin cannot be demoted.
- **Edit** changes the email and display name.
- **Reset password** (after a confirmation) sets a new temporary password, shows it once in the same dialog, and makes the user change it at next sign-in.
- **Deactivate** (after a confirmation) archives the user and ends their sessions at once. You cannot deactivate yourself. **Restore** brings a deactivated user back.
- **Access** lists every client and project role the user holds, with where it comes from: **Direct** or **Group:** followed by the group name. Admins have full access everywhere regardless of this list.

Client and project roles are not given here; use the client page ([section 16](#16-clients)) or the **Project roles** tab on the project's Overview ([4.14](#414-project-roles-and-people-roles)).

[↑ Back to TOC](#table-of-contents)

### 18.2 Groups

The **Groups** tab lists the user groups: Name, Description and Created.

- **New group** opens `/admin/groups/new`: a name (unique among active groups) and a description. After **Create** you land on the group's page (`/admin/groups/<id>`), which has a **Members** button.
- **Members** (on the list or the group's page) opens the group's members: search for a user and press **Add**, or **Remove** a member. Removing a member takes away the roles they had only through this group.
- Clicking a row or **Edit** opens the group's page to change the name and description; **Close** returns to the list. **Archive** / **Restore** (tick **Show archived** to see archived groups).

To give a group a role, grant it on a client page or on the **Project roles** tab of a project's Overview, choosing **Group** under **Grant to**. To see what a group's members can reach, open **Access** for one of them on the Users tab.

[↑ Back to TOC](#table-of-contents)

### 18.3 People directory

The **People** tab is the global people directory: contacts that can be added to any project (see [4.1 People](#41-people)). These are contacts, not login users. The fields are the same as on a project's People tab.

- **New person** adds a global contact; clicking a row opens it to **Edit**. **Archive** / **Restore** (tick **Show archived** to see archived people).
- A person's record shows **Used on projects**: every project it is on, with a link.
- A change here shows on every project the person is on.
- While an owning company is set ([18.4](#184-settings-the-owning-company)), **Organisation** is not editable here: every global person shows the owning company.

Only platform admins can change the global directory. Every signed-in user can read it, and editors find its people through **Add from directory** on a project's People tab. Client contacts are kept on the client page instead ([section 16](#16-clients)).

[↑ Back to TOC](#table-of-contents)

### 18.4 Settings: the owning company

The **Settings** tab holds platform-wide settings. **Owning company** is the company that owns this integration platform, with an optional short **Company code** (letters, digits, `-` and `_`). Press **Save changes** to apply it.

- While an owning company is set, it is the **Organisation** of every global person: the platform's own users (the global person made for a user, for example when a user is added to a project's People or appointed integration manager) and the global contacts in **Admin > People**. Saving replaces the Organisation of all existing global people at once; new and promoted global people get it automatically, and the field is read-only for them.
- Client and project people keep their own Organisation.
- Clear **Owning company** and save to switch this off. Global people keep the value they had, and their Organisation can be edited again.

Every signed-in user can read the settings; only platform admins can change them. Changes are recorded in the audit log.

[↑ Back to TOC](#table-of-contents)

## What's not in this guide

These parts of IMP work through the API (see **API docs**, or [api-reference.md](./api-reference.md)) but have no screen in the web UI yet:

- linking path intermediaries to their connections, flows and endpoints;
- the webhook secret variable on an endpoint;
- PII redaction (see [operations.md](./operations.md#pii-redaction)).

For running IMP in production, see [operations.md](./operations.md#production-split). For how the engine works inside, see [engine.md](./engine.md).

[↑ Back to TOC](#table-of-contents)

## License

This documentation is part of IMP and is licensed under [CC BY-NC-SA 4.0](../LICENSE.md) (Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International). See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
