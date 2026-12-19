# IMP Documentation

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](../LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The **Integration Management Platform (IMP)** is a standalone **design and documentation platform**: a team uses it to **define, document, validate and review many integration projects**. Each project is captured as data (systems, endpoints, mappings, flows, RACI, firewall rules, credentials, environments) and can be checked for completeness and exported (PDF, JSON, YAML). IMP does not execute integrations. An optional n8n execution adapter (off by default) links flows to the workflows that implement them and shows their observed runs; a Git adapter is a planned later phase. Adding a new system or endpoint or flow happens through the UI or API — never through code.

The repository's top-level [`README.md`](../README.md) is the short front door. The files in `docs/` are the long-form references and walkthroughs.

## Table of Contents

- [Quickstart](#quickstart)
- [Start here, based on your role](#start-here-based-on-your-role)
- [File index](#file-index)
- [Conventions used throughout the docs](#conventions-used-throughout-the-docs)
- [Glossary](#glossary)
- [License](#license)

## Quickstart

```sh
git clone <your-fork>
cd application_integrationManagementPlatform
cp .env.example .env      # set real passwords and secrets
./scripts/install.sh      # build images, install Quadlet units
./scripts/start.sh        # start the pod
./scripts/seed.sh         # POST the ACME sample project through the public REST API
```

Then:

- Web UI — <http://localhost:28600>
- API — <http://localhost:28601>
- Swagger UI — <http://localhost:28601/docs> (only when `IMP_API_DOCS=1`; off by default)
- Spec JSON — <http://localhost:28601/openapi.json> (same flag)
- Login — the `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` you set in `.env` (the password must be at least 12 characters)

After seeding, open the ACME Sync project, browse its tabs (**Systems**, **Mappings**, **Flows**, **RACI**, **Map**), open the **Completeness** tab to see what is still missing from the design, and use **Export** in the project bar to download the design as PDF, JSON or YAML.

[↑ Back to TOC](#table-of-contents)

## Start here, based on your role

| If you are… | Start with | Then read |
|---|---|---|
| A **project manager** scoping or signing off an integration | [`concepts.md`](concepts.md) for the mental model | [`user-guide.md`](user-guide.md) (project setup, people, RACI, validate, sign-off) |
| An **integration designer** defining systems, mappings, flows | [`user-guide.md`](user-guide.md) (top to bottom) | [`concepts.md`](concepts.md) |
| A **platform operator** running the pod | [`operations.md`](operations.md) | [`architecture.md`](architecture.md) for the container topology; [`operations.md` → Execution adapter (n8n)](operations.md#execution-adapter-n8n) to connect n8n |
| A **developer** extending IMP | [`development.md`](development.md) | [`architecture.md`](architecture.md), [`data-model.md`](data-model.md), [`api-reference.md`](api-reference.md) |
| A **reviewer or end-user** reading and exporting designs | [`user-guide.md`](user-guide.md) (completeness, map, export) | [`api-reference.md`](api-reference.md) for the export endpoints |

[↑ Back to TOC](#table-of-contents)

## File index

- [`concepts.md`](concepts.md) — the domain model and glossary. Every entity in IMP, what it represents, how it relates to the others, and the cross-cutting rules (archive-only lifecycle, stable IDs, environment overlays, UTC convention, secrets-by-name, idempotency, project membership).
- [`user-guide.md`](user-guide.md) — in-depth UI walkthrough using the seeded ACME sample as the worked example. Tab by tab, screen by screen.
- [`architecture.md`](architecture.md) — system architecture: container topology, the layered design, where atomicity lives, production split.
- [`data-model.md`](data-model.md) — reference for every table created by the SQL migrations in `src/db/migrations/` (`0001_initial.sql` to `0005_generate_deploy.sql`), grouped by domain, including the optional execution adapter tables. Includes the generated-column patterns that enforce active-uniqueness and the exactly-one-Accountable rule.
- [`api-reference.md`](api-reference.md) — REST API by OpenAPI tag. Conventions (cookie session, roles, pagination, error shape), the auth flow, the design export endpoints, the optional `execution` endpoints.
- [`operations.md`](operations.md) — lifecycle scripts, Quadlet unit layout, secrets and rotation, the optional execution adapter and bundled n8n container, PostgreSQL backup and restore, troubleshooting.
- [`integration-adapters-design.md`](integration-adapters-design.md) — IMP as a standalone design platform (engine removed, PostgreSQL), with an optional n8n execution adapter and Git target: link and observe (Phase 1), design releases (Phase 2), drift check (Phase 3), and generate and deploy (Phase 4, shipped 2026-11-23).
- [`development.md`](development.md) — repo layout, the container-only workflow, how to add a new entity / transform operator, the test suite, UI conventions.

[↑ Back to TOC](#table-of-contents)

## Conventions used throughout the docs

- **Archive-only**: configuration is never hard-deleted. "Archive" sets `archived_at_UTC`; "restore" sets it back to `NULL`. PII on user rows is redacted in place via `redacted_at_UTC`.
- **UTC**: every datetime column ends in `_UTC`, and the database session runs at UTC. The API sends and receives ISO 8601 with a trailing `Z`. The UI shows the viewer's local time as `yyyy-MM-dd HH:mm:ss`.
- **Stable IDs**: human-friendly identifiers (`PROJ-01`, `SYS-A`, `CONN-01`, `MAP-01`, `FLOW-01`, `FW-01`, `FR-01`, `NFR-01`, `BR-01`) are issued by the server (`src/repo/ids.ts`) and used throughout the UI, API, audit log, and seeded fixtures.
- **Secrets-by-name**: the database stores only the *name* of the env var that holds a secret (e.g. `env:IMP_SYS_A_API_KEY`; names must match `^IMP_SYS_[A-Z0-9_]+$`). The value lives in the repo-local `.env`. The API never returns a value, and IMP never reads the value. The one exception is the optional execution adapter's n8n API key (`IMP_SECRET_…`), which IMP reads from `.env` to call n8n but still never stores or returns.
- **Containers only**: everything builds and runs inside rootless Podman containers managed by Quadlet and `systemctl --user`; commands in these docs are `./scripts/*.sh`, `podman` or `systemctl --user`. Nothing is installed on the host.
- **Local-only**: code, configs, logs, and screenshots stay on the local box. Only the web UI (`0.0.0.0:28600`, reachable on the LAN) and the API on loopback (`127.0.0.1:28601`) are published; no tunnels, no hosted deploys, no image pushes.

[↑ Back to TOC](#table-of-contents)

## Glossary

A short alphabetical glossary lives at the bottom of [`concepts.md`](concepts.md#glossary). When in doubt about what a noun in these docs refers to — "endpoint", "connection", "flow", "mapping", "preflight", "RACI", "SoR", "overlay" — read it there first.

[↑ Back to TOC](#table-of-contents)

## License

Copyright (C) 2026 UncleJS. This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [`LICENSE`](../LICENSE) for the full text.

[↑ Back to TOC](#table-of-contents)

---

© 2026 UncleJS — Licensed under [AGPL-3.0-or-later](https://www.gnu.org/licenses/agpl-3.0.txt)
