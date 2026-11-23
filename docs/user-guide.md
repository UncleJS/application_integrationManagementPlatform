# IMP user guide

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

This guide walks a project manager or integration lead through the IMP web UI, from signing in to signing off a project, using the sample **ACME Sync** project as the running example. It describes what the UI does today. IMP is a design and documentation platform: it records how systems connect and what the data looks like, and it does not run, schedule or monitor integrations. A few parts of the model (path intermediary links, the webhook secret variable, PII redaction) can only be changed through the API for now; each section says so where it matters, and [What's not in this guide](#whats-not-in-this-guide) lists them in one place.

For the model behind the screens, read [concepts.md](./concepts.md) first. To install and start IMP and load the sample project, see [operations.md → First start and sample data](./operations.md#first-start-and-sample-data).

Every date and time in the UI is shown in your local time zone as `yyyy-MM-dd HH:mm:ss` (for example `2026-11-21 14:05:09`). The database stores UTC.

## Table of Contents

- [1. Sign in, Home and the project list](#1-sign-in-home-and-the-project-list)
- [2. Creating a new project](#2-creating-a-new-project)
- [3. Tour of the project shell](#3-tour-of-the-project-shell)
  - [3.1 Export the design](#31-export-the-design)
  - [3.2 Releases: design versions in Git](#32-releases-design-versions-in-git)
  - [3.3 Drift: does n8n still match the design?](#33-drift-does-n8n-still-match-the-design)
  - [3.4 Deployments: what reached n8n](#34-deployments-what-reached-n8n)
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
- [5. Completeness — the completeness check](#5-completeness--the-completeness-check)
- [6. Map — the relationship map](#6-map--the-relationship-map)
  - [6.1 What the map shows](#61-what-the-map-shows)
  - [6.2 Using the map](#62-using-the-map)
- [7. Flows — creating and configuring](#7-flows--creating-and-configuring)
  - [7.1 Implementation: linked n8n workflows](#71-implementation-linked-n8n-workflows)
  - [7.2 Drift on a flow](#72-drift-on-a-flow)
  - [7.3 Deploy: generate a skeleton and deploy it](#73-deploy-generate-a-skeleton-and-deploy-it)
- [8. Audit](#8-audit)
- [9. Archiving and restoring entities](#9-archiving-and-restoring-entities)
- [10. Project-manager checklist (sign-off)](#10-project-manager-checklist-sign-off)
- [11. Roles and permissions](#11-roles-and-permissions)
- [12. Clients](#12-clients)
- [13. The integration manager](#13-the-integration-manager)
  - [13.1 Locking a project](#131-locking-a-project)
- [14. Platform admin: users and groups](#14-platform-admin-users-and-groups)
  - [14.1 Users](#141-users)
  - [14.2 Groups](#142-groups)
  - [14.3 Settings: the owning company](#143-settings-the-owning-company)
  - [14.4 Settings: the execution adapter](#144-settings-the-execution-adapter)
  - [14.5 Execution targets](#145-execution-targets)
  - [14.6 Settings: the Git target](#146-settings-the-git-target)
  - [14.7 Git targets](#147-git-targets)
  - [14.8 API tokens for CI](#148-api-tokens-for-ci)
- [What's not in this guide](#whats-not-in-this-guide)
- [License](#license)

## 1. Sign in, Home and the project list

Open the web UI. You land on **Sign in to IMP**. Enter the email and password and press **Sign in**. The page reminds you that the first admin comes from `IMP_BOOTSTRAP_ADMIN_EMAIL` / `_PASSWORD`. If your session expires, any page sends you back here and returns you to where you were after signing in. Otherwise you land on **Home**.

If an admin created your account or reset your password, you signed in with a **temporary password**. IMP then opens **Change password** and nothing else works until you choose a new one: enter the temporary password, a new password of at least 12 characters, and the new password again, and press **Change password**. Your other sessions are signed out. You can change your password at any time by clicking your name in the header.

The header, on every page, shows:

- **IMP — Integration Management Platform** (links to Home);
- **Projects** and **Clients**, and **Admin** for platform admins (see [section 14](#14-platform-admin-users-and-groups));
- **Documents**, which opens this user guide inside the app (at `/documents/user-guide`). The table-of-contents links jump to each section, and links to other files in the repository open on GitHub;
- **API docs**, which opens the interactive API reference;
- your name (or email) and your global role (`admin`, `editor` or `viewer`); click it to change your password;
- the theme toggle (dark by default; the button shows **Light** or **Dark** for the theme it switches to, and your choice is remembered in this browser);
- **Logout**.

If the UI cannot reach the API you see "Could not reach the IMP API: …" with a **Retry** button.

Pages with several blocks of content (a client, a project's **Overview**, a flow, **Completeness** and **Map**) show one block at a time behind **in-page tabs**. The selected tab is kept in the address as `?tab=<key>`, so a reload, the browser's Back button or a shared link opens the same tab (for example `?tab=raci` on Overview).

**Home** is a full-width dashboard with three cards. **Welcome** briefly explains what IMP is for. On a wide screen, **Recent projects** and **Getting started** sit side by side below it; on a narrow screen they stack. **Recent projects** shows your 10 most recently updated active projects (ID, name, client, systems, status, a lock pill when the project is locked, and last-updated time, in your local time); click one to open it. **Getting started** lists the practical fill-in order described in [section 4](#4-filling-in-the-model-tab-by-tab). When you have a project, each step links to that tab in your most recent project. The **All projects** button opens the project list, and **API docs** opens the API reference.

The **Projects** page lists the projects you can see: all projects for an admin, otherwise the projects you hold a role on, directly, through a group, or through their client (see [section 11](#11-roles-and-permissions)). Projects are grouped by client, with **Unassigned** last; the client name links to its client page. The **Client** select at the top shows one client only, or only the unassigned projects. Columns are ID, Name, Status, My role, Integration manager and Created. The Status column also shows a lock pill when the project is locked: **Locked by admin**, **Locked by integration manager**, or **locked** for an approved project (see [13.1](#131-locking-a-project)). Archived projects are hidden; tick **Show archived** to include them (a small badge shows how many there are). Click a row to open the project. Archived projects cannot be opened until they are restored. When there are more rows than fit on one page, **Prev** / **Next** buttons appear below the table.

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
3. Press **Create**. IMP issues the next `PROJ-NN` ID, creates the DEV, TEST, STG and PROD environments and a default error-handling policy, makes you the project's **integration manager** (see [section 13](#13-the-integration-manager)), and opens it.

[↑ Back to TOC](#table-of-contents)

## 3. Tour of the project shell

Inside a project the top bar shows **← Projects**, the project's client (a link to the client page), its stable ID, its name, an **archived** tag if it is archived, your role on the project, and a lock pill when the project is locked (**Locked by admin**, **Locked by integration manager** or **Approved — locked**; hover it to see when, by whom and why). Integration managers and admins also see **Lock**, **Unlock**, **Admin lock** or **Back to draft** there; see [13.1 Locking a project](#131-locking-a-project). Platform admins, and anyone who is the project's **Product owner**, **Project manager** or **Integration developer**, also see the **Export** buttons (PDF, JSON, YAML) at the right of the bar; see [3.1](#31-export-the-design). If you open a project you have no role on (or one that does not exist), you see "Project not found, or you are not a member of it."

The project has 19 tabs:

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
| Error handling | Documented error-handling policies: retries, partial failure, dead-letter, alerts |
| Environments | The project's environments (DEV, TEST, STG, PROD, …) |
| Glossary | Project terms and their definitions |
| Flows | Flows, and per flow: details, mappings and connections, RACI |
| Completeness | The completeness check |
| RACI | A read-only RACI matrix of work items and people |
| People | People involved in the project |
| Map | A relationship map of every active record in the project |
| Audit | Every write to the project |

**Overview** shows the project name, ID and status, and eight in-page tabs:

- **Description**: client, problem, desired outcome, scope, out of scope, created and updated. Editors and integration managers of an unlocked project see **Edit**, which turns the tab into the project form with **Save changes**. At the bottom the tab shows the active counts: systems, connections, mappings, flows, firewall rules, people, credential locations and SoR entries. Counts are taken from at most 1000 rows; beyond that it says "(first 1000 rows)";
- **Integration manager** (see [section 13](#13-the-integration-manager));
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

Fields marked `*` are required. Viewers can open every tab, but see it read-only: **New**, **Edit** and **Archive** are hidden, and opening a record shows a read-only notice instead of the edit form. The same happens for everyone while the project is locked or approved (see [13.1](#131-locking-a-project)). The server checks every change again, so a stale page still answers with a permission error.

[↑ Back to TOC](#table-of-contents)

### 3.1 Export the design

The **Export** group in the project's top bar has three buttons, **PDF**, **JSON** and **YAML**. Each downloads the whole design as one file: the PDF for review meetings, sign-off or handing the design to someone without an IMP account; the JSON and YAML for tools and scripts. Only platform admins and people with the **Product owner**, **Project manager** or **Integration developer** role on the project (under **People → Project roles**) can export. The role counts for you when the person who holds it is linked to your login, for example because you were added to the project's people as a user; your access role (viewer, editor, integration manager) alone is not enough. Everyone else does not see the buttons. A button shows **Exporting…** while the server builds the file, and an error next to it if the export fails.

Every file is built on the server from the current database state each time you click, so it always matches what the tabs show. Archived records are left out. The file is named `<stable ID>-design-<yyyy-MM-dd>.<ext>`, for example `PROJ-03-design-2026-11-22.pdf` (the date is the export date in UTC).

**PDF.** It contains:

- a **title page** with the project's stable ID and name, its client, its status and lock state, and the export time (`yyyy-MM-dd HH:mm:ss UTC`);
- a **contents** page listing every section and sub-section with its page number (in a PDF viewer the entries are also clickable, and the sections appear as bookmarks);
- the sections: Overview; People & RACI; Systems & endpoints; Connections & network; Credentials (locations and env var names, never secret values); Data mappings; Systems of record; Flows; Firewall rules; Requirements, rules & policies; Risks, assumptions & open questions; and Glossary;
- a running header with the project's ID and name, and a footer with `Page n of m` and the license line, on every page except the title page.

A flow lists its **Endpoint A** and **Endpoint B**, and its **Direction** names them, for example `A → B (SYS-A.E1 – Customers → SYS-B.E1 – Invoices)`. Each record is printed as a two-column field list, and lists of records as tables whose header row repeats on every page the table continues on. Empty values are shown as `—`. People are listed alphabetically by name, and a person with more than one project role gets one row in **Project roles** with all their roles together (each role's notes are prefixed with the role).

**JSON and YAML.** The same design as data, with the same content as the PDF minus the layout. The document starts with `formatVersion` (currently `1`) and `exportedAt_UTC`. Records are identified by their stable IDs (`SYS-A`, `CONN-01`, `FLOW-01`, …) only; no numeric database ids appear, and cross-references use stable IDs too. Credential secrets are never included.

The same files are available from the API as `GET /api/v1/projects/:projectId/export.pdf`, `export.json` and `export.yaml`; members without one of these roles get `403`, non-members `404`. See [api-reference.md](./api-reference.md).

[↑ Back to TOC](#table-of-contents)

### 3.2 Releases: design versions in Git

The **Releases** tab lists the project's numbered design releases, newest first. A release is a snapshot of the whole design, committed to the client's Git repository and tagged with the project ID and version, for example `PROJ-03-v2`. Releases are only made while a platform admin has switched on the optional Git target ([14.6](#146-settings-the-git-target)); otherwise the tab says so, earlier releases stay listed, and design export ([3.1](#31-export-the-design)) still works as a file download.

A release is made:

- **on approval**, when the project's status changes to **Approved**, and **on lock**, when the integration manager locks it ([13.1](#131-locking-a-project)), if the client's Git target has these switched on (the **Git target** card shows which);
- **on request**, when the integration manager types an optional **Note** and presses **Release now**. This works on locked and approved projects too.

Each release shows its tag, its status (**pushed**, **pending** or **failed**), how it was made (**on approval**, **on lock** or **manual**), when (local time) and by whom, the note, the number of files, and, once pushed, the commit with a link to it and to the tag (for Forgejo, GitHub and GitLab). Automatic releases are pushed in the background; the tab refreshes itself while one is pending. When a push fails, the reason is shown and the integration manager can press **Retry push**; IMP also retries on its own every few minutes. A retry sends exactly the same files.

What is committed, under `projects/<project ID>/` in the repository: the design as `design/design.yaml` and `design/design.json` (the same data as the JSON and YAML export), the documentation as `docs/design.md`, a `release.json` summary and, while the execution adapter is on ([7.1](#71-implementation-linked-n8n-workflows)), each linked n8n workflow as `workflows/<flow ID>.<environment>.json`. Credential values are never included, and values in a workflow that look like passwords, tokens or API keys, as well as webhook addresses, are replaced with `[redacted by IMP]`; code in Code nodes is committed as it is. An existing tag is never changed. If an older release is pushed after a newer one (for example a retried failure), it gets its tag but the branch keeps showing the newest release. Every release is recorded on the **Audit** tab.

[↑ Back to TOC](#table-of-contents)

### 3.3 Drift: does n8n still match the design?

The **Drift** tab compares every linked n8n workflow ([7.1](#71-implementation-linked-n8n-workflows)) with the project's **latest design release** ([3.2](#32-releases-design-versions-in-git)). It needs both optional adapters (n8n and Git publishing); otherwise the tab says so. Without a release there is nothing to compare with, and the tab asks you to release the design first.

The top card shows the overall status (**in sync**, **drift**, **check failed**, **not checked** or **no release**), the release it compared with and its time (local time), and the number of errors, warnings and notes. Below it, one card per linked workflow: the flow (a link to its page), the environment, its status, **older release vN** when it was last checked against an earlier release, the counts, a link to the workflow in n8n, and when and how it was checked (**after sync**, **Check now**, **CI** or **after release**). **Show findings** lists each finding with its severity and rule.

What is checked, for each linked workflow:

| Rule | Severity | Meaning |
|---|---|---|
| `drift.host.undocumented` | error | the workflow calls a host that the design does not list for that environment (endpoint base URLs and host names, environment overrides, connectivity FQDNs, connection hosts) |
| `drift.trigger.type` | error | the workflow's trigger is not the flow's trigger type (schedule, poll, webhook, on demand) |
| `drift.trigger.schedule` | warning | both are cron schedules and they differ |
| `drift.credential.undocumented` | warning | the workflow uses an n8n credential that is not documented on the flow's endpoints or connections (see [4.8](#48-credentials)) |
| `drift.mapping.field` | warning | a target field of the flow's mappings does not appear in the workflow |
| `drift.flow.not_in_release` | warning | the flow is linked but not in the latest release |
| `drift.host.unused`, `drift.host.unresolved`, `drift.credential.unused`, `drift.workflow.changed`, `drift.workflow.inactive`, `drift.trigger.schedule` (interval) | note | for information only; notes never cause drift |

A workflow **drifts** when it has any error or warning. IMP reads only the names of hosts and credentials from n8n, never parameter values or secrets.

Results are refreshed after every sync of a link (every 15 minutes by default, and on **Refresh**), after every release, and when an editor or the integration manager presses **Check now**. A CI pipeline can run the same check with an API token ([14.8](#148-api-tokens-for-ci)).

[↑ Back to TOC](#table-of-contents)

### 3.4 Deployments: what reached n8n

The **Deployments** tab lists every deploy of a generated workflow to an environment's n8n, newest first, for all flows of the project: when (local time), the flow, the environment, the status (**ok**, **failed** or **refused**), the commit it came from, the n8n workflow with a link, whether it was activated, how (**UI** or **CI**) and by whom (a CI deploy shows `ci:<token name>`), and the message of a failed or refused attempt. It needs both optional adapters (n8n and Git publishing); otherwise the tab says so. Deploys are started from a flow's **Deploy** tab ([7.3](#73-deploy-generate-a-skeleton-and-deploy-it)) or from CI. Every attempt is also recorded on the **Audit** tab.

[↑ Back to TOC](#table-of-contents)

## 4. Filling in the model, tab by tab

A practical order is: Systems and their Endpoints, Connections, SoR, Mappings, then Credentials, Firewall, Path, the requirements tabs, Error handling and Environments. Flows come last (section 7). The project tabs follow this order. The Completeness tab tells you what is still missing at any point.

Add people on the **People** tab whenever you know them (it sits near the end of the tab bar). You need them before you can link them to a system in [4.2 Systems](#42-systems) or give them a RACI role in [4.13](#413-raci-assignments).

[↑ Back to TOC](#table-of-contents)

### 4.1 People

The **People** tab is the project's People list: the users involved in the project, such as sponsors, SMEs, engineers, approvers and vendor contacts. There is one table of people in IMP, the user table (**Admin › Users**, see [14.1](#141-users)). A user on this list may or may not be able to sign in; being on the list gives no access by itself. Access comes from client and project roles (see [4.14](#414-project-roles-and-people-roles)). The integration manager is always on the list (see [section 13](#13-the-integration-manager)).

Columns: #, Name, Email, Org, Channel (the primary one), Project access, Login, Created. Form fields: **Name** (required), **Email** (required), Phone, Organisation (empty means the project's client, or the platform's owner company when the project has no client), Department, **Channels** and Notes / area of ownership.

**Channels.** A person can have several channels. Each has a type, a handle (the address or username in that channel) and one can be marked primary. The types are a fixed list: Slack, Microsoft Teams, Google Chat, Mattermost, Discord, WhatsApp, Signal, Telegram, SMS and Other. The list is the hook for future channel integrations.

**Adding people.** You need editor access on an unlocked project.

- **Add user**: start typing a name, email or organisation and pick an existing user who is not on the project yet, then **Add to project**.
- **New**: fill in the form. If the email already belongs to a user, that user is reused as is. Otherwise a new user is created with the application role "Project access only" and login off, so the new person cannot sign in and has no application access.
- **Remove** takes a person off the list, and **Re-add** (tick **Show archived**) restores a former member. Their existing roles, RACI assignments and system and connection links stay as history, but no new link can point at someone who is not on the list.

**Who can edit a person's details.** A platform admin edits anyone. The project's integration manager edits the contact details of people who have "Project access only" and login off. Anyone who can sign in or has application access is edited by a platform admin only (**Admin › Users**); for them the record page shows the details read-only.

Roles, RACI and system links can use any person on the list. Each row also shows what the person is linked to: project roles, systems, connections and RACI.

In ACME Sync the seed creates Ada Sponsor, Bob Lead, Cara CRM SME, Dan Billing SME, Eve Net Eng and Frank Sec. Each person can have a **Phone** (contact number), which is shown next to them wherever they are linked to a system. To put a person on a system, use **Manage people** on the Systems tab (see [4.2 Systems](#42-systems)). To make a person responsible for a connection, use the connection's **People** panel (see [4.4 Connections](#44-connections)).

**Roles on the project.** Each person row has a **Manage roles** button (editors, while the project is not locked) or **View roles** (everyone else, or when the project is locked). It opens a dialog that lists the person's roles on the project:

- **Add**: pick a role from the list, type optional notes, and press **Add**. A person can hold several roles, but each role only once;
- **Remove** takes a role off the person.

The roles come from the project's **People roles** list:

- the built-in roles, always available: Sponsor, Delivery manager, Project manager, Business analyst, Solution architect, Lead engineer, Integration developer, System SME, Firewall engineer, Security approver, Tester and Product owner;
- the roles added on the project's client (see [section 12](#12-clients));
- the roles added on this project (see [4.14 Project roles and People roles](#414-project-roles-and-people-roles)).

You cannot type a role that is not in the list; ask a client admin or the integration manager to add it. When a role is archived it disappears from the list, but people who already have it keep it and still show it. Project roles describe what someone does on the project; RACI ([4.13](#413-raci-assignments)) says who answers for a piece of work.

[↑ Back to TOC](#table-of-contents)

### 4.2 Systems

The **Systems** tab lists the applications taking part. Columns: ID (`SYS-A`, `SYS-B`, …), Name, Role, Vendor, Auth, Base URL, Hostname, Created.

Form fields: **Name** (required), Role (source / target / both), Vendor, Product, Version, Hosting, Auth method, Base URL, Hostname, IP address, API doc URL, Sandbox available, **System-of-record for**, Notes.

**Hostname** is a plain RFC 1123 hostname such as `crm.acme.internal` (no `https://`, port or path), and **IP address** is an IPv4 or IPv6 address. Both are optional; an invalid value is refused with a validation error. They are used to prefill connection hosts and IPs (see [4.4 Connections](#44-connections)).

**System-of-record for** is read-only. It lists the [SoR entries](#46-system-of-record-sor) that point at this system ("Derived from SoR entries that point at this system."). On a new system it says "Save the system first to link SoR entries."

Under each active system row a line lists its people, for example "People (3): Bob Lead (Manager), Cara CRM SME (SME), Dan Billing SME (Backup SME)", with a **Manage people** button. Each name is a link that opens that person on the **People** tab. The button opens a dialog:

- each linked person is shown with their contact number (or "no contact number"; set it on the People tab, or by an admin in Admin › Users), email, a **role** dropdown and **Remove**;
- roles are **Manager**, **SME** and **Backup SME**. A system can have any number of each, so you can add several backup SMEs. One person can also hold more than one role on the same system;
- to add someone, pick a person and a role and press **Add**. The same person with the same role cannot be added twice ("Already has that role.");
- changing the dropdown saves the new role straight away. **Remove** archives the link, and the person can be added again later.

Below the people line, a "└─ RACI: …" line and a **Manage RACI** button handle the system's RACI assignments (see [4.13](#413-raci-assignments)).

Every change is written to the Audit tab. The API is `GET`/`POST /systems/:id/people`, `PATCH /systems/:id/people/:linkId` and `POST /systems/:id/people/:linkId/archive`.

The completeness check warns when a system has no Base URL or no Auth method, and reports an error for a project with fewer than two active systems. ACME Sync has ACME CRM (source), ACME Billing (target) and ACME Notifier (target; its base URL is deliberately unreachable), with the hostnames `crm.acme.internal` (10.20.1.10), `billing.acme.internal` (10.20.2.10) and `notifier.acme.internal` (10.20.3.10). Bob Lead is Manager of CRM and Billing. Cara is SME on CRM and Backup SME on Billing; Dan is the reverse.

[↑ Back to TOC](#table-of-contents)

### 4.3 Endpoints (nested under Systems)

Endpoints belong to a system. On the Systems tab, press **Manage endpoints** on a system's row. A dialog **Endpoints for &lt;system&gt;** opens with the usual list, **New endpoint**, Edit and Archive / Restore. The endpoints listed under a system row are links too: clicking one opens this dialog with that endpoint ready to edit.

Columns: ID (`SYS-A.E1`, `SYS-A.E2`, …), Name, Mechanism, Path / resource, Created.

Form fields: **Name** (required), Purpose, **Mechanism** (required: rest, soap, graphql, webhook, file_sftp, message_queue, db), Operation (GET, POST, …), Path / resource, Auth method override, Rate-limit notes, Pagination model, Delta supported, Delta field, Idempotency key (JSONPath), Version (JSONPath), Notes.

Things to know:

- The mechanism documents how the endpoint is reached. IMP does not call endpoints, so every mechanism is accepted as documentation.
- A `webhook` endpoint can be a mapping source, never a target.
- A webhook trigger endpoint needs **Idempotency key (JSONPath)**, for example `$.id`, or its flow is reported incomplete.
- **Version (JSONPath)** (optional, webhook endpoints), for example `$.updatedAt`: a redelivered record with the same key but a changed version is processed again instead of skipped.
- The name of the webhook signing-secret variable (`webhookSecretEnvVar`) is set through the API only. It records where the secret lives; IMP never receives webhooks.
- Every active system needs at least one active endpoint.

**Environment overrides.** Each active endpoint row has an **Environment overrides** panel. It lists the project's environments (see [4.12 Environments](#412-environments)), each with the **Base URL** that endpoint uses there. Type a base URL for an environment and save it to override the system's base URL in that environment; environments without an override use the default. **Clear** removes the override, and the endpoint falls back to the default base URL again. The override documents the URL for that environment.

[↑ Back to TOC](#table-of-contents)

### 4.4 Connections

A connection records the network path from a source endpoint to a destination endpoint. Columns include ID (`CONN-NN`), Name, Source host, Dest host, Ports, Proto and Direction.

Form fields: **Name** (required), **Source endpoint** and **Dest endpoint** (required, picked from the project's endpoints), Ports, Protocol, **Direction** (required: outbound / inbound), Source host, Source IP, Source CIDR, Dest host, Dest IP, Dest CIDR, Notes.

When you pick a source or dest endpoint, any empty host and IP fields on that side are filled from the endpoint's system (its **Hostname** and **IP address**). Fields you already typed are left alone. The values are saved on the connection itself: changing the system later does not change existing connections. Hosts must be RFC 1123 hostnames and IPs valid IPv4 or IPv6 addresses.

Each active connection row has a "└─ RACI: …" line with a **Manage RACI** button (see [4.13](#413-raci-assignments)).


**Environment overrides.** Each active connection row has an **Environment overrides** panel. Per environment (see [4.12 Environments](#412-environments)) you can override the source host, source IP, source CIDR, dest host, dest IP, dest CIDR and ports. A field left empty uses the connection's own value. **Clear** removes the override for that environment, so the connection falls back to its default values there. The same host and IP rules apply as on the connection form.

**People.** Each active connection row also has a **People** panel: the people responsible for that network path.

- **Add**: pick a person from the project's People list, a **responsibility** (source SME, dest SME, firewall engineer, security approver, cert owner, proxy owner, VPN owner, DNS owner or on-call), a **side** (source, destination, network or both) and optional notes.
- **Edit** changes the responsibility, side or notes of a link.
- **Remove** archives the link; the person can be added again later.

These people are drawn on the [relationship map](#6-map--the-relationship-map) and printed in the PDF export.

Both endpoints must stay active: archiving an endpoint that an active connection uses is reported as an error in Completeness.

[↑ Back to TOC](#table-of-contents)

### 4.5 Mappings and field rules

A mapping says how one entity moves from a source endpoint to a target endpoint. Columns include ID (`MAP-NN`), Entity, Dir and Match by.

Form fields: **Entity** (required, e.g. `Customer`), **Source endpoint** and **Target endpoint** (required), Direction, Match strategy, Source unique field, Target unique field, Unmapped policy, Enum lookups (JSON), Notes.

- With Match strategy `source_field`, **Source unique field** is required (Completeness reports an error otherwise).
- **Enum lookups (JSON)** holds named translation tables, for example `{"status":{"A":"active","I":"inactive"}}`.
- Every entity you map needs an [SoR entry](#46-system-of-record-sor).

**Field rules** say which source field goes to which target field, through which operator. Each mapping row has a **Field rules** panel that lists its rules in ordinal order. Editors of an unlocked project can:

- **Add** a rule: **Ordinal** (the order the rules apply in, lowest first), **Source field** (required) and Source type, **Target field** (required) and Target type, **Transform** (the operator, `copy` by default) and **Args (JSON)** for the operator, **Required**, **Default if empty** and Notes;
- **Edit** a rule to change any of these fields;
- **Archive** a rule to stop it applying, and **Restore** it again (tick **Show archived** in the panel to see archived rules).

Rules apply in ordinal order, so a later rule can build on an earlier one. The operators and their arguments are described in [concepts.md](./concepts.md#the-transform-dsl). An invalid **Args (JSON)** value is refused. In ACME Sync the Customer mapping copies `id` to `externalId`, trims `email` and `fullName`, and translates `status` through the enum table above.

**Preview.** Press **Preview** in the Field rules window to try the rules on a sample. Paste a sample source record as JSON (an object, at most 64 KiB) and press **Run preview**. IMP applies the mapping's active rules in order and shows the resulting target record, or the errors, plus any warnings. Nothing is saved or sent anywhere, so viewers can use it too, and it also works while the project is locked.

[↑ Back to TOC](#table-of-contents)

### 4.6 System of record (SoR)

The **SoR** tab says which system owns the truth for each entity. Columns: #, Entity, System, Conflict policy, Created. Form fields: **Entity** (required), **System (SoR)** (required), Conflict policy (source_wins / target_wins / last_write_wins / field_merge / manual_queue), Notes.

Only one active entry per entity is allowed; a second one is refused with a uniqueness error. ACME Sync has Customer owned by ACME CRM and Order owned by ACME Billing. The entry also shows up, read-only, on the system's form.

[↑ Back to TOC](#table-of-contents)

### 4.7 Firewall rules

The **Firewall** tab tracks firewall changes; IMP does not change any firewall. Columns: Source, Dest, Ports, Proto, Status.

Form fields: Source host, Source CIDR, Dest host, Dest CIDR, Ports, Protocol, Device / firewall / SG, Change ticket ref, Status (requested / open / verified), Notes.

A rule counts for a flow once it is linked to a connection the flow uses. Each rule row has a **Links** panel that lists the connections and flows the rule is linked to. Pick a connection or a flow and press **Link** to add one; **Unlink** removes it (the link is archived and can be made again). Linked connections and flows are drawn on the [relationship map](#6-map--the-relationship-map) (label `allows`) and listed with the rule in the PDF export. Completeness warns (`flow.firewall.verified`) when a connection of a flow has no `verified` rule. In ACME Sync, FW-01 (CRM to Billing, port 28603, verified) is linked to the CRM to Billing connection and to FLOW-01.

[↑ Back to TOC](#table-of-contents)

### 4.8 Credentials

The **Credentials** tab records where each secret lives, never its value. Columns: #, Type, Location, Env var, Created.

Form fields: Connection (optional), Endpoint (optional), **Secret type** (required, e.g. `api_key`), **Store location** (required, e.g. `env:IMP_SYS_A_API_KEY`), Env var name, Rotation cadence, Notes.

- **Env var name** names the variable that holds the secret. It must match `IMP_SYS_` followed by capitals, digits or underscores, for example `IMP_SYS_A_API_KEY`; anything else is refused. Store location is descriptive.
- Attach the credential to an endpoint, a connection, or both. A credential can be documented at the endpoint, the connection or both; Completeness (`flow.credentials.documented`) looks for a location for each endpoint a flow uses.
- The value itself is kept by whoever runs the integration, outside IMP. IMP only records where it lives.
- **n8n credentials.** To document a credential that an n8n workflow uses, set **Store location** to `n8n:` followed by the credential's name in n8n (or its ID), for example `n8n:Billing API key`. The drift check ([3.3](#33-drift-does-n8n-still-match-the-design)) matches these against the credentials the linked workflow references.

[↑ Back to TOC](#table-of-contents)

### 4.9 Path intermediaries

The **Path** tab lists infrastructure the traffic passes through (proxies, gateways, load balancers, bastions). Form fields: **Component** (required), Role, Host / address, Notes (timeouts, IP allow-list, TLS termination…).

Linking an intermediary to the connections, flows or endpoints it sits in front of is done through the API; once linked, it appears on the relationship map.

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
- **Partial failure**: `continue` (carry on with the other records), `halt` (stop) or `rollback` (undo the changes);
- **Dead-letter enabled**: whether failed records are kept for reprocessing;
- **Alert threshold**: the number of failures that should raise an alert;
- **Notification target**: who or where to alert, for example a channel or mailbox;
- Notes.

The policy documents the agreed behaviour and is printed in the PDF export under Requirements, rules & policies. Nothing executes it. **Archive** / **Restore** work as on the other tabs.

[↑ Back to TOC](#table-of-contents)

### 4.12 Environments

The **Environments** tab lists the project's environments. Every new project starts with DEV, TEST, STG and PROD. Columns: Code, Name, Ordinal.

Form fields: **Code** (required, for example `DEV` or `UAT`), **Name** (required), Ordinal (the sort order; lists and selects show environments in this order), Notes.

- The environments appear in the **Environment overrides** panels of endpoints and connections (see [4.3](#43-endpoints-nested-under-systems) and [4.4](#44-connections)).
- An archived environment drops out of the pickers.

[↑ Back to TOC](#table-of-contents)

### 4.13 RACI assignments

RACI (Responsible, Accountable, Consulted, Informed) ties a user to a work item, such as the project, a system, a connection or a flow, with one role. Add the people on the **People** tab first; a RACI assignment always points at someone on the project's People list.

**The RACI panel.** The project **Overview** has a **RACI** tab for the project itself, and each flow's page has one for that flow. It lists the assignments grouped by role (R, A, C, I); each name is a link to that person on the **People** tab. A **No Accountable** warning pill is shown while the work item has no Accountable. Editors of an unlocked project also see:

- an add row: pick a **person**, a **role** and, optionally, **notes**, then press **Add**. The **A** option is disabled while an Accountable exists ("Remove the current Accountable first");
- **Remove** on each assignment. It archives the assignment, so it stays in the Audit tab and can be added again later.

A role cannot be changed in place: remove the assignment and add it again with the new role. Viewers, and everyone while the project is locked or approved, see the panel read-only.

**Systems and connections.** On the **Systems** and **Connections** tabs, each active row has a line such as "└─ RACI: Bob Lead (Accountable), Cara CRM SME (Responsible)" with a **Manage RACI** button that opens a dialog with the same controls as the panel. Viewers and locked projects see **View RACI** instead, with no edit controls.

**The RACI tab.** The **RACI** tab (just before **People**) is a read-only matrix of every work item with assignments against the people in the project: work items are the rows (Project, Systems, Connections, Flows, then any others), people are the columns, and each cell shows the role letter. A legend explains R, A, C and I. The project and flow rows are flagged **No Accountable** when they have none. Each work item is a link to its record. Narrow the matrix with the **work item type** filter, or tick **Missing Accountable only** to see just the rows that still need one. Every active person on the project's People list (its own people and the central people added to it) appears as a column, even with no RACI assignments yet; an archived person still appears while they hold an assignment, and the filters only narrow the work-item rows, not the people columns. Use it as the RACI check before sign-off.

Rules that affect you:

- At most one active Accountable per work item. To change it, remove the current Accountable first, then add the new one.
- A project can only be set to **Approved** (Overview, Description, **Edit**) once it has an active Accountable on the project itself. Completeness reports `raci.project.accountable.required` for an approved project without one.
- Completeness warns (`flow.raci.accountable`) when a flow has no Accountable.

ACME Sync has Ada Sponsor Accountable on the project, and on FLOW-01 Bob Lead (Accountable), Cara CRM SME (Responsible) and Frank Sec (Consulted).

The same data is available through the API: `GET`/`POST /api/v1/projects/:projectId/raci` (with a work item type, work item ID, role `R`, `A`, `C` or `I`, and `userId`) and `POST /api/v1/raci/:id/archive`. See [api-reference.md](./api-reference.md#people-and-raci).

[↑ Back to TOC](#table-of-contents)

### 4.14 Project roles and People roles

Who can see and change the project, and which roles people can be given, are managed on two in-page tabs of the project **Overview**: **Project roles** (`?tab=access`) and **People roles** (`?tab=people-roles`). They used to be a separate **Access** tab (called Members before that); old `/projects/<id>/access` and `/projects/<id>/members` links now open these Overview tabs. Everyone without a project role does not see the project at all. The roles are explained in [section 11](#11-roles-and-permissions).

- The **Project roles** tab lists every grant on this project: who (a user or a group) and the role.
- **Grant to**: pick **User** or **Group**, type in **Search** to narrow the list, choose one, pick a **Role** (editor or viewer) and press **Grant**. A user or group can hold one role per project; granting a second answers "already has a role here (409)".
- Change a role with the select in the Role column; it saves straight away. **Remove** archives the grant; tick **Show removed** to see removed grants and **Restore** them.
- The integration manager is shown here as read-only ("set on Overview"); appoint or replace them on Overview's **Integration manager** tab.
- **Inherited from the client (read-only)** lists the roles given on the project's client. They apply to this project too and are changed on the client page (see [section 12](#12-clients)).

Only the integration manager, a client admin of the project's client, or a platform admin can change this list; everyone else sees it read-only.

The second tab, **People roles**, holds the roles you can give to people on the People tab (see [4.1 People](#41-people)). It is not about sign-in access; the name keeps it apart from the **Project roles** grants above.

- The built-in roles and the roles added on the client are shown read-only, marked as inherited.
- The integration manager can add the project's own roles: a **Code** (lowercase snake_case such as `data_steward`, which cannot be changed later), a **Label** and an optional sort order. The label and sort order can be edited later. A code that is already a built-in or client role is refused ("role_code_inherited"), and one already used on this project answers 409.
- **Archive** takes a role out of the picker without removing it from people who have it; tick **Show archived** to **Restore** it. Built-in and client roles cannot be hidden here.
- While the project is locked or approved the tab is read-only.

[↑ Back to TOC](#table-of-contents)

### 4.15 Risks, assumptions, open questions and glossary

The project's open items are three in-page tabs on the project **Overview**, next to Description, Integration manager, RACI, Project roles and People roles:

- **Risks**: Description (required), Likelihood and Impact (low / medium / high), Mitigation.
- **Assumptions**: Statement (required).
- **Open questions**: Question (required), Status (open / answered / closed), Answer.

They work like the other data tabs: a list with **Show archived**, **New**, a record page to edit, and **Archive** / **Restore**. **Close** on a record returns you to that Overview tab. Old links such as `/projects/<id>/risks`, `/projects/<id>/assumptions` and `/projects/<id>/open-questions` redirect to the matching Overview tab.

**Glossary** stays a top-level project tab: Term (required), Definition (required).

Each risk, assumption and open question has a **RACI** panel under its row. Every active one needs an Accountable person: without one, **Completeness** reports an error and the project is **incomplete** (see [5. Completeness](#5-completeness--the-completeness-check)). Archive an item that no longer applies to drop it from the check. All four appear in the PDF export.

[↑ Back to TOC](#table-of-contents)

## 5. Completeness — the completeness check

Open **Completeness** and press **Check completeness**. The check only reads the design and reports what is still missing; it never blocks you from saving or changing anything. The result has two in-page tabs: **Status** shows the status (**complete**, **warnings** or **incomplete**), error and warning counts and the findings, and **Per flow** lists each flow as complete or incomplete with its reasons.

| Rule | Severity | Meaning |
|---|---|---|
| `project.systems.min2` | error | fewer than 2 active systems |
| `system.endpoints.min1` | error | a system has no active endpoint |
| `system.base_url.recommended` | warning | a system has no Base URL |
| `system.auth_method.recommended` | warning | a system has no Auth method |
| `connection.source_endpoint.active` / `connection.dest_endpoint.active` | error | a connection points at an archived endpoint |
| `mapping.unique_key.source_field.required` | error | strategy `source_field` without a Source unique field |
| `sor.entity.required` | error | a mapped entity has no SoR entry |
| `flow.complete` | error | a flow is incomplete (reasons below) |
| `flow.mapping.target.webhook` | error | a mapping of the flow targets a webhook endpoint, which can only be a source |
| `flow.credentials.documented` | error / warning | an endpoint the flow uses has no credential location (warning), or the location names an invalid variable (error) |
| `flow.firewall.verified` | warning | a connection of the flow has no `verified` firewall rule |
| `flow.raci.accountable` | warning | the flow has no Accountable person |
| `raci.project.accountable.required` | error | an approved project has no Accountable |
| `raci.open_question.accountable.required` / `raci.assumption.accountable.required` / `raci.risk.accountable.required` | error | an active open question, assumption or risk has no Accountable (any project status) |

A flow is incomplete when it has no mappings, no connections, a `schedule` trigger without a cron, a `webhook` trigger without a trigger endpoint, or a webhook trigger endpoint without an idempotency key JSONPath. Each reason is listed next to the flow.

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
| Flow | Mapping | step N (the mapping's order on the flow) |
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

The **Flows** tab lists flows: ID (`FLOW-NN`), Name, Trigger, Cron, Endpoint A, Dir (`A → B`, `B → A` or `A ↔ B (both ways)`), Endpoint B, Vol, Created. Under each active flow, two lines list its linked **Mappings** (in order) and **Connections**, the first three of each with a count, the same way the Systems tab lists endpoints and people. A flow with none of either is marked "none yet — flow incomplete". Each listed mapping or connection is a link that opens that record on the **Mappings** or **Connections** tab. **Manage mappings** and **Manage connections** open a window to link, unlink and reorder them, just like the **Mappings & connections** tab on the flow's own page. Viewers and locked projects see **View mappings** / **View connections** with no edit controls. **New flow** opens the create page (`/projects/<id>/flows/new`); **Create** opens the new flow's page:

- **Name** (required);
- Direction: `A → B`, `B → A` or `A ↔ B (both ways)`;
- Endpoint A and Endpoint B, side by side (A on the left, B on the right): the two endpoints the flow moves data between. They name the "A" and "B" in Direction, must belong to the project and must be different. Both are optional;
- **Trigger** (required): `schedule`, `poll`, `webhook` or `on_demand`;
- Cron (when schedule/poll), for example `@daily`: documentation of the intended schedule; IMP does not schedule anything;
- Trigger endpoint (when webhook);
- Operations (e.g. `upsert`), Expected volume / run, Notes.

A flow also needs its **mappings** and **connections** linked, in order. Open the flow and use its **Mappings & connections** tab: pick an item and click **Link**, reorder with **↑**/**↓** (mappings apply in that order), and **Unlink** to remove one (the link is archived; linking it again reactivates it). Click a linked item's name to open that mapping or connection. Until both lists have at least one item, Completeness lists the flow as incomplete.

Click a flow's row to open it. The flow page shows its ID, name and trigger, and in-page tabs: **Details** (the flow's edit form with **Save changes**; read-only for viewers), **Mappings & connections**, **RACI** for the flow (see [4.13](#413-raci-assignments)) and, only while the optional execution adapter is switched on, **Implementation** (see [7.1](#71-implementation-linked-n8n-workflows)). **Close** in the header returns to the Flows list. **Edit** on the Flows list opens the flow page on the **Details** tab (`flows/<id>?tab=details`).

ACME Sync has three flows: FLOW-01 Nightly Customer sync (schedule, `@daily`), FLOW-02 Order webhook (webhook), and FLOW-03 Notify customers (on demand).

[↑ Back to TOC](#table-of-contents)

### 7.1 Implementation: linked n8n workflows

This tab exists only when a platform admin has switched on the optional execution adapter ([14.4](#144-settings-the-execution-adapter)); otherwise IMP looks exactly as described above. IMP still runs nothing: it records which n8n workflow implements the flow in each environment and shows the runs n8n reports, labelled **observed in n8n**.

The **Implementation** tab on a flow's page shows one card per environment that has a linked workflow:

- the environment code, the workflow name, and an **active** or **inactive** pill (whether the workflow is switched on in n8n); **target archived** when the admin archived its execution target;
- the execution target, the workflow ID and when the workflow last changed in n8n;
- **Last observed run**: its status, start time and a link to the run in n8n, then the counts for the last 7 days (`ok` and `failed`). For a failed run the error message is shown;
- when IMP last checked n8n (with the error if that check failed), and when and by whom the workflow was linked.

All times are your local time, `yyyy-MM-dd HH:mm:ss`. The buttons:

- **Open in n8n** opens the workflow in n8n in a new tab.
- **Show runs** / **Hide runs** lists the latest observed runs (Run, Status, Mode, Started, Finished, Error). IMP keeps the newest 500 runs per link, because n8n prunes its own history.
- **Refresh** (editors and the integration manager) reads the workflow and its runs from n8n now. IMP also does this by itself every 15 minutes by default.
- **Unlink** (integration manager) removes the link. Nothing changes in n8n.

**Linking a workflow** (integration manager). Below the cards, **Link a workflow** offers every environment of the project that has no link yet. Pick the **Environment** and the **Execution target** (the n8n instances the admin made available to this project's client), type part of the workflow's name or its ID in **Find workflow (name or id)** and press **Search**, choose the **Workflow**, and press **Link workflow**. IMP checks the workflow in n8n, saves the link and reads its runs straight away. Each flow can have one linked workflow per environment; to switch to another, unlink first. If the project has no environments yet, add them on the **Environments** tab ([4.12](#412-environments)); if no target is listed, ask a platform admin ([14.5](#145-execution-targets)).

Linking and unlinking also work on a locked or approved project: a link is a fact about the implementation, not part of the design. Each link and unlink is recorded on the **Audit** tab.

**Verified working.** When IMP observes a successful run that is newer than the flow's "verified working" date, it sets that date to the run's finish time (recorded on the **Audit** tab as an update of the flow).

Viewers see the tab read-only: the cards, **Open in n8n** and **Show runs**.

[↑ Back to TOC](#table-of-contents)

### 7.2 Drift on a flow

While both optional adapters are on, a flow with a linked workflow also has a **Drift** tab. It shows the same cards as the project's Drift tab ([3.3](#33-drift-does-n8n-still-match-the-design)), for this flow only and with the findings always listed. **Check now** (editors and the integration manager) checks this flow's links straight away.

[↑ Back to TOC](#table-of-contents)

### 7.3 Deploy: generate a skeleton and deploy it

While both optional adapters are on, a flow also has a **Deploy** tab. It is for the integration manager; other roles see the history read-only. The way from design to a running workflow has four steps:

1. **Generate skeleton.** The project must be approved or locked, and the flow must be complete (no error on the **Completeness** tab), or IMP refuses. IMP builds an inactive n8n workflow from the design: a trigger, an HTTP node per endpoint with the retry settings of the error-handling policy ([4.11](#411-error-handling)), a Code node that applies the field rules, and an error workflow. It uses the latest release ([3.2](#32-releases-design-versions-in-git)), and makes a new one first if the design changed. The files go to a new branch in the client's repository, and a pull request is opened on Forgejo, GitHub and GitLab (other hosts get the branch only). The table **Generated skeletons** shows the release, branch, status (**pending**, **pushed**, **pr_open** or **failed**), a link to the pull request and the number of items to finish. If a push fails, **Retry** sends the same files again.
2. **Review and finish.** Developers finish the workflow in the pull request, for example credentials and anything the generator warned about (n8n retries stop at 5 tries and 5 seconds, so a longer policy shows a warning). Endpoint addresses in the skeleton are placeholders that IMP fills in per environment when it deploys. Then a reviewer merges.
3. **Deploy.** Under **Deploy the merged workflow**, pick the **Environment**, optionally a **Commit** (the full 40-character ID, on the repository's branch; empty = the newest) and tick **Activate** to switch the workflow on in n8n, then press **Deploy**. IMP reads the merged files from Git, refuses values that look like secrets, creates or updates the error workflow and the workflow in the environment's n8n, links it to the flow (**Implementation**, [7.1](#71-implementation-linked-n8n-workflows)) and checks for drift ([7.2](#72-drift-on-a-flow)). Anything but DEV needs an approved or locked project. The first deploy to an environment needs an execution target with that **Deploy environment** ([14.5](#145-execution-targets)), unless the flow is already linked there.
4. **Observe.** The **Implementation** tab shows the runs n8n reports; the **Deployments** list on this tab, and on the project's **Deployments** tab ([3.4](#34-deployments-what-reached-n8n)), keeps the history.

A pipeline can do step 3 by itself when a pull request is merged; see [operations.md → Deploy from CI](./operations.md#deploy-from-ci). Generating and deploying are recorded on the **Audit** tab.

[↑ Back to TOC](#table-of-contents)

## 8. Audit

The **Audit** tab lists every write to the project, newest first: #, When (local time), Actor, Entity, Id, Action. Each entry is written in the same transaction as the change it records, so there is no change without an audit row. Actions are `create`, `update`, `archive`, `restore`, `lock`, `unlock`, `redact`, `login`, `logout` and `password_reset`. The **Changes** column counts the fields the write changed. Select a row to expand it and see a **Field / Before / After** table: the old value is tinted red and the new value green. Only changed fields are shown; tick **Show unchanged fields** to see the full record. A `create` has no before state and an action such as `run` may have no snapshot at all; the expanded row says so. Secrets (such as password hashes) are never stored in the audit trail. The same values are available through `GET /api/v1/projects/:projectId/audit`.

[↑ Back to TOC](#table-of-contents)

## 9. Archiving and restoring entities

Nothing in IMP is deleted. **Archive** hides a row from active use; **Restore** brings it back. Uniqueness only counts active rows, so after archiving you can create a new row with the same name.

- Lists hide archived rows by default; tick **Show archived** to see and restore them. (On Overview's **Project roles** tab it is **Show removed**; on Users it is **Show deactivated**.)
- Archived records (including projects and flows) cannot be opened until restored.
- Archiving something others depend on can make the design incomplete: an archived endpoint under an active connection is reported as an error in Completeness.
- Project archive and restore are admin-only.

[↑ Back to TOC](#table-of-contents)

## 10. Project-manager checklist (sign-off)

Before you set the project to **Approved**:

- [ ] Overview: problem, desired outcome, scope and out of scope are filled in.
- [ ] Overview: the right integration manager is appointed.
- [ ] Project roles (on Overview): the right people and groups are editors and viewers.
- [ ] People: everyone involved is on the list, with contact details, and linked to their systems (Systems tab, **Manage people**).
- [ ] Systems: at least two, each with Base URL and Auth method, and each with at least one endpoint.
- [ ] Connections: one per network path, with both endpoints active.
- [ ] SoR: every mapped entity has exactly one system of record.
- [ ] Mappings: unique fields set; field rules added (**Field rules** panel).
- [ ] Credentials: every endpoint that needs a secret has an `IMP_SYS_*` env var name, and the value is set in `.env`.
- [ ] Firewall: every rule linked to its connection and `verified`.
- [ ] Requirements and business rules captured.
- [ ] RACI: an Accountable on the project and on each flow (RACI tab, **Missing Accountable only** shows none).
- [ ] Flows: mappings and connections linked on each flow's page; Completeness shows **complete** for every flow, or every remaining warning is understood.
- [ ] Preview the field rules of each mapping with a realistic sample record.
- [ ] Export the design (PDF, JSON or YAML) for the review meeting.
- [ ] Then edit the project on **Projects** and set Status to **Approved**.

Approving the project locks it: nothing in its design can change until an integration manager or admin presses **Back to draft** (see [13.1](#131-locking-a-project)).

[↑ Back to TOC](#table-of-contents)

## 11. Roles and permissions

IMP has roles at three levels. Your **global role** is set by a platform admin. **Client roles** and **project roles** are given to a user or to a group; a group's role applies to every member.

| Level | Role | What it allows |
|---|---|---|
| Platform (global) | admin | Everything: users, groups, clients, all projects and all role grants |
| | editor | May create projects (in clients where you are client admin or editor) and has no other extra platform rights |
| | viewer | No extra platform rights |
| | none ("Project access only") | No application access: only what client and project roles give the user |
| Client | client admin | Edit the client; give client and project roles inside it; appoint integration managers; create projects in it. Acts as integration manager on every project in the client |
| | editor | Editor on every project in the client |
| | viewer | Viewer on every project in the client |
| Project | integration manager | Editor rights, plus managing the project's **Project roles** list (on Overview), locking or unlocking the project, linking or unlinking n8n workflows on flows when the execution adapter is on ([7.1](#71-implementation-linked-n8n-workflows)), and making design releases or retrying their push when the Git target is on ([3.2](#32-releases-design-versions-in-git)). Exactly one per project, always a user |
| | editor | Change project data |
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

## 12. Clients

A **client** (shown as "Client / System") groups projects, for example all the integrations for one customer. A project belongs to at most one client; projects without one are **Unassigned**.

The **Clients** page (in the header) lists the clients you hold a role on; admins see all of them. Columns are Code, Name, Projects (the number of projects) and My role. Click a row to open the client. Admins also see **New client**, which opens the **New client** page (`/clients/new`: Code, Name and Description; the code is a short unique tag such as `ACME`) and **Archive** / **Restore**. A client with active projects cannot be archived (409); move or archive its projects first.

The client page has four in-page tabs:

- **Details**: the description and its created and updated times. Admins and client admins can **Edit** them (the **Edit** button opens the Details tab);
- **Projects** (with the number of projects): the client's active projects with their integration manager and your role. **New project in this client** opens the new-project form with the client already set (you need the global role admin or editor, and client admin or editor on this client);
- **Client roles** (they apply to every project in this client): the same grant list as the project's **Project roles** tab on Overview, with the roles client admin, editor and viewer. Admins and client admins can grant, change, remove and restore them;
- **People roles**: extra roles for people on every project of this client, added on top of the built-in roles (see [4.1 People](#41-people)). Admins and client admins can add a role (a lowercase snake_case **Code** that cannot change later, a **Label** and an optional sort order), edit its label and order, and **Archive** or **Restore** it. A code that is already a built-in role is refused. Archiving a role removes it from the picker on every project of the client, but people who already have it keep it. Others see the tab read-only;

[↑ Back to TOC](#table-of-contents)

## 13. The integration manager

Every project has exactly one **integration manager** (IM): the login user responsible for the project. The IM has editor rights and also manages the project's **Project roles** list on Overview. Whoever creates a project becomes its IM.

The **Integration manager** tab on the project Overview shows the IM's name and email, with an **In People** link to their record on this project's People tab. Platform admins and client admins of the project's client see **Appoint** (when there is none) or **Replace**: search for a user, pick one and press **Appoint**. IMP then, in one step:

1. ends the previous IM's grant;
2. makes the chosen user the IM;
3. adds the user to the project's **People** list if they are not on it yet. A user with login off or "Project access only" can be appointed too; the appointment grants the IM role on this project only.

A group cannot be the integration manager, and a project cannot have two.

[↑ Back to TOC](#table-of-contents)

### 13.1 Locking a project

A **locked** project keeps its design fixed: nobody can change its description, systems, endpoints, connections, mappings, SoR, credentials, firewall rules, path intermediaries, flows, requirements, RACI, people, their project roles or the project's own People roles. The **New**, **Edit** and **Archive** buttons are hidden on every tab, and the server refuses such changes with a conflict error (409). Everything that only *reads* the design keeps working: the completeness check, mapping previews and exports. Managing **Project roles** (grants, roles and appointing the integration manager) also still works, as does linking and unlinking n8n workflows on a flow's **Implementation** tab ([7.1](#71-implementation-linked-n8n-workflows)), and an admin can still archive or restore the project.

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

## 14. Platform admin: users and groups

Platform admins see **Admin** in the header. It has six tabs, **Users**, **Groups**, **Execution targets**, **Git targets**, **API tokens** and **Settings**, and a link to **Clients**. Anyone else who opens `/admin` sees "This page is for platform admins only."

[↑ Back to TOC](#table-of-contents)

### 14.1 Users

**Users** is the one table of people in IMP. Everybody who signs in, and everybody who is only named on a project (a vendor contact, an SME), is a user. They differ only in access: the **Application role**, the **Login** switch and the client and project roles they hold.

The list shows Name, Email, Org, Channel (the primary one), Application role, Login (on or off, with a **temporary password** tag while the user still has to change it), Projects (how many project People lists the user is on), Last sign-in and Created. Filter by text (name, email or organisation), by application role and by login (any, on, off); tick **Show deactivated** to include deactivated users.

**Application role.** `admin`, `editor` or `viewer` give application access (see [section 11](#11-roles-and-permissions)). **Project access only** gives none: the user can only reach what client and project roles give them, and cannot create projects or use Admin.

**Login.** A separate switch, off by default. With login off the user cannot sign in: the sign-in form answers the same generic "invalid credentials" (401) as for a wrong password, so nobody can probe which accounts exist. Turning login off ends the user's sessions at once. People added on a project's People tab start as "Project access only" with login off, and stay that way until an admin changes it here.

**Passwords.** Every user has a password. When you create a user, either type one (12 to 256 characters) or leave the field empty and IMP generates a random 50-character one. A generated password is shown **once** in the **Generated password** dialog; press **Copy** and pass it on safely. The user must change it at first sign-in (this applies even when login is still off, once you switch it on).

- **New user**: enter Email (required, unique among active users), Name (required), Organisation (empty means the platform's owner company), Department, Phone, Channels, Notes, the Application role, the Login switch and optionally a password. Channels are a list of type, handle and a primary flag; the types are Slack, Microsoft Teams, Google Chat, Mattermost, Discord, WhatsApp, Signal, Telegram, SMS and Other (a fixed list that future channel integrations will build on).
- **Application role**: change it with the select in the row; it saves straight away. You cannot remove your own admin role, and the last active admin cannot be demoted.
- **Allow login** / **Block login**: turn the Login switch on or off for the row. You cannot block your own login, nor the last admin who can sign in.
- **Edit** changes the contact details, channels, role and Login switch.
- **Reset password** (after a confirmation) generates a new 50-character password, shows it once in the same dialog, and makes the user change it at next sign-in.
- **Deactivate** (after a confirmation) archives the user and ends their sessions at once. You cannot deactivate yourself. **Restore** brings a deactivated user back.
- **Access** lists every client and project role the user holds, with where it comes from: **Direct** or **Group:** followed by the group name. Admins have full access everywhere regardless of this list.

Client and project roles are not given here; use the client page ([section 12](#12-clients)) or the **Project roles** tab on the project's Overview ([4.14](#414-project-roles-and-people-roles)).

[↑ Back to TOC](#table-of-contents)

### 14.2 Groups

The **Groups** tab lists the user groups: Name, Description and Created.

- **New group** opens `/admin/groups/new`: a name (unique among active groups) and a description. After **Create** you land on the group's page (`/admin/groups/<id>`), which has a **Members** button.
- **Members** (on the list or the group's page) opens the group's members: search for a user and press **Add**, or **Remove** a member. Removing a member takes away the roles they had only through this group.
- Clicking a row or **Edit** opens the group's page to change the name and description; **Close** returns to the list. **Archive** / **Restore** (tick **Show archived** to see archived groups).

To give a group a role, grant it on a client page or on the **Project roles** tab of a project's Overview, choosing **Group** under **Grant to**. To see what a group's members can reach, open **Access** for one of them on the Users tab.

[↑ Back to TOC](#table-of-contents)

### 14.3 Settings: the owning company

The **Settings** tab holds platform-wide settings. **Owning company** is the company that owns this integration platform, with an optional short **Company code** (letters, digits, `-` and `_`). Press **Save changes** to apply it.

- While an owning company is set, it is the default **Organisation** for new users: the **Organisation** field of a new user in **Admin › Users**, and on a project's People tab when the project has no client, is set to it when you leave it empty. People created on a client's project default to that client instead. It does not rewrite existing users.
- A user's own Organisation can still be set to anything else.
- Clear **Owning company** and save to switch the default off.

Every signed-in user can read the settings; only platform admins can change them. Changes are recorded in the audit log.

[↑ Back to TOC](#table-of-contents)

### 14.4 Settings: the execution adapter

The **Execution adapter (n8n)** card on the **Settings** tab switches the optional link-and-observe features on or off for the whole installation. A pill shows **on** or **off**; it is **off** by default. Press **Switch on** or **Switch off**.

- **On**: every flow page gets the **Implementation** tab ([7.1](#71-implementation-linked-n8n-workflows)), integration managers can link workflows, and IMP checks the linked workflows in n8n every 15 minutes by default.
- **Off**: the **Implementation** tab disappears and the periodic check stops. Linked workflows and observed runs are kept, hidden, and come back when you switch it on again.

The switch is recorded in the audit log. Set up at least one execution target ([14.5](#145-execution-targets)) before or after switching on.

[↑ Back to TOC](#table-of-contents)

### 14.5 Execution targets

The **Execution targets** tab lists the n8n instances IMP may read from and deploy to, usually one per environment (for example `n8n DEV` and `n8n PROD`). You can prepare targets while the execution adapter is off; a notice says so, and nobody else sees them until it is on.

Before adding a target, the n8n API key has to be in the app's `.env` file under a name that starts with `IMP_SECRET_` (for example `IMP_SECRET_N8N_DEV`), and the app restarted. IMP never stores the key itself, only that name. See [operations.md → Execution adapter (n8n)](./operations.md#execution-adapter-n8n). For deploys the key also needs the workflow create, update, activate and deactivate scopes; on an existing install run `./scripts/n8n-admin.sh --rotate-key` to get a key with them. The bundled n8n of the pod can be wired in one step by running `./scripts/n8n-admin.sh` on the host; it creates the key, the **Bundled n8n** target and switches the adapter on.

- **New target**: **Name** (e.g. `n8n DEV`), **Base URL** (the n8n address as browsers reach it, e.g. `https://n8n-dev.example.com`, without `/api`, a user name, a query or a fragment), **API key variable** (the `IMP_SECRET_…` name), **Client** (restrict the target to one client's projects, or **All clients**) and **Notes**. Press **Save**.
- Each target shows its engine (`n8n`), the client it is restricted to, **key set** or **`IMP_SECRET_…` not set** (whether the variable exists in `.env`), the result of the last test, and how many workflows are linked to it.
- **Deploy environment** (optional): an environment code such as `DEV`. The first deploy of a flow to that environment goes to this target ([7.3](#73-deploy-generate-a-skeleton-and-deploy-it)); later deploys follow the flow's link. One active target per client and code.
- **Test connection** checks the URL and the API key against n8n and shows the result and its time (local time).
- **Edit** changes the fields. **Archive** hides the target from the **Link a workflow** form; its links stay but are no longer refreshed. Tick **Show archived** to see archived targets and **Restore** them.

Creating, editing, archiving and restoring a target is recorded in the audit log.

[↑ Back to TOC](#table-of-contents)

### 14.6 Settings: the Git target

The **Git target (design releases)** card on the **Settings** tab switches design releases to Git on or off for the whole installation. It is **off** by default; press **Switch on** or **Switch off**. While it is on, projects get numbered, tagged releases in their client's repository ([3.2](#32-releases-design-versions-in-git)). Switching it off keeps every release already made; new ones are not made and pending pushes wait. The change is recorded in the audit log.

[↑ Back to TOC](#table-of-contents)

### 14.7 Git targets

The **Git targets** tab lists the repositories releases go to: one per client, plus an optional **default** target for every client without its own (and for projects without a client). You can prepare targets while Git publishing is off; a notice says so.

Before adding a target, the access token has to be in the app's `.env` file under a name that starts with `IMP_SECRET_` (for example `IMP_SECRET_GIT_ACME`), and the app restarted. IMP never stores the token itself, only that name. The token needs permission to push commits and tags to the repository, and to push branches and open pull requests for generated workflows ([7.3](#73-deploy-generate-a-skeleton-and-deploy-it)). An installation can run its own Git host, Forgejo, next to IMP; see [operations.md → Git host (Forgejo, optional)](./operations.md#git-host-forgejo-optional).

- **New target**: **Name**, **Host** (`forgejo`, `github`, `gitlab` or `generic`, used for links to commits and tags), **Remote URL** (the HTTPS clone URL, e.g. `https://git.example.com/acme/designs.git`, without a user name or password; plain `http://` only for the bundled Forgejo on `127.0.0.1`), **Branch** (default `main`; created by the first release if the repository is empty), **Username** (the account the token belongs to), **Token variable** (the `IMP_SECRET_…` name), **Client** (or **Default**), **API base URL** (optional; the host API used to open pull requests, derived from the remote URL when empty), **Commit author name** and **e-mail**, the two **Release automatically** boxes (on approval, on lock) and **Notes**. Press **Save**. A client can have only one active target.
- Each target shows its host, its client (or **default**), **token set** or **`IMP_SECRET_…` not set**, the result of the last test, the branch, which automatic releases are on and how many releases it has received.
- **Test connection** checks the remote, the token and the branch, and shows the result and its time (local time).
- **Edit** changes the fields. **Archive** stops releases to the target; its client's projects fall back to the default target, if there is one. Tick **Show archived** to see archived targets and **Restore** them.

Creating, editing, archiving and restoring a target is recorded in the audit log.

[↑ Back to TOC](#table-of-contents)

### 14.8 API tokens for CI

The **API tokens** tab manages tokens that let a CI pipeline read a project's drift report, run a drift check or deploy a merged workflow, over `/api/v1/ci/…`. A token works only there, never for signing in or for other screens.

- **New token**: **Name**, **Scopes** (`drift:read` to read the stored report, `drift:check` to run a fresh check, `deploy:write` to deploy merged workflows to n8n), **Client** (only that client's projects; **All clients** by default), **Expires** (your local time; empty = never) and **Notes**. Press **Create token**.
- The token (`imp_…`) is shown **once**. Press **Copy** and store it as a secret in your CI, then **Done**. IMP keeps only a hash, so a lost token cannot be shown again: revoke it and create a new one.
- Each token shows its first characters, scopes, client, when it was created and by whom, when it expires and when it was last used. **Revoke** stops it at once; tick **Show revoked** to see revoked tokens.

Creating and revoking a token is recorded in the audit log. For pipeline examples, see [operations.md → Drift check in CI](./operations.md#drift-check-in-ci) and [Deploy from CI](./operations.md#deploy-from-ci).

[↑ Back to TOC](#table-of-contents)

## What's not in this guide

These parts of IMP work through the API (see **API docs**, or [api-reference.md](./api-reference.md)) but have no screen in the web UI yet:

- linking path intermediaries to their connections, flows and endpoints;
- the webhook secret variable on an endpoint;
- PII redaction (see [operations.md](./operations.md#pii-redaction)).

For running IMP in production, see [operations.md](./operations.md#production-split). For the model behind the screens, see [concepts.md](./concepts.md).

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
