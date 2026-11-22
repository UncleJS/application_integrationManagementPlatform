# IMP Documentation

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](../LICENSE.md)
[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](../package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Elysia](https://img.shields.io/badge/Elysia-1.1-8B5CF6)](https://elysiajs.com)
[![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![MariaDB](https://img.shields.io/badge/MariaDB-12.3_LTS-003545?logo=mariadb&logoColor=white)](https://mariadb.org)
[![Podman](https://img.shields.io/badge/Podman-rootless-892CA0?logo=podman&logoColor=white)](https://podman.io)

The **Integration Management Platform (IMP)** is a meta-tool: a team uses it to **define, store, validate, run, and monitor many integration projects**. Each project is captured as data (systems, endpoints, mappings, flows, RACI, firewall rules, credentials, environments), and a single generic engine runs whatever the data describes. Adding a new system or endpoint or flow happens through the UI or API — never through code.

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
./scripts/install.sh      # build image, pull MariaDB, install Quadlet units
./scripts/start.sh        # start the pod
./scripts/seed.sh         # POST the ACME sample project through the public REST API
```

Then:

- Web UI — <http://localhost:28600>
- API — <http://localhost:28601>
- Swagger UI — <http://localhost:28601/docs> (disabled when `IMP_NODE_ENV=production`)
- Spec JSON — <http://localhost:28601/openapi.json> (same)
- Login — the `IMP_BOOTSTRAP_ADMIN_EMAIL` / `IMP_BOOTSTRAP_ADMIN_PASSWORD` you set in `.env` (the password must be at least 12 characters)

After seeding, open the ACME Sync project, go to **Flows**, open **FLOW-01 Nightly Customer sync**, leave the environment on **DEV**, and click **Preflight** then **Run now**. FLOW-03 points at a deliberately unreachable target, so its preflight fails; records that fail during load show up on the **Dead-letter** tab, where you can try **Reprocess**.

[↑ Back to TOC](#table-of-contents)

## Start here, based on your role

| If you are… | Start with | Then read |
|---|---|---|
| A **project manager** scoping or signing off an integration | [`concepts.md`](concepts.md) for the mental model | [`user-guide.md`](user-guide.md) (project setup, people, RACI, validate, sign-off) |
| An **integration designer** defining systems, mappings, flows | [`user-guide.md`](user-guide.md) (top to bottom) | [`concepts.md`](concepts.md), [`engine.md`](engine.md) (transform DSL + lifecycle) |
| A **platform operator** running the pod | [`operations.md`](operations.md) | [`architecture.md`](architecture.md) for the container topology |
| A **developer** extending IMP | [`development.md`](development.md) | [`architecture.md`](architecture.md), [`engine.md`](engine.md), [`data-model.md`](data-model.md), [`api-reference.md`](api-reference.md) |
| An **end-user** triggering flows or reprocessing dead letters | [`user-guide.md`](user-guide.md) (flows and dead-letter) | [`api-reference.md`](api-reference.md) for the inbound webhook contract |

[↑ Back to TOC](#table-of-contents)

## File index

- [`concepts.md`](concepts.md) — the domain model and glossary. Every entity in IMP, what it represents, how it relates to the others, and the cross-cutting rules (archive-only lifecycle, stable IDs, environment overlays, UTC convention, secrets-by-name, idempotency, project membership).
- [`user-guide.md`](user-guide.md) — in-depth UI walkthrough using the seeded ACME sample as the worked example. Tab by tab, screen by screen.
- [`architecture.md`](architecture.md) — system architecture: container topology, layered design (Config vs Engine), where atomicity lives, production split.
- [`data-model.md`](data-model.md) — reference for every table created by the SQL migrations in `src/db/migrations/` (`0001`–`0003`), grouped by domain. Includes the generated-column patterns that enforce active-uniqueness and the exactly-one-Accountable rule.
- [`api-reference.md`](api-reference.md) — REST API by OpenAPI tag. Conventions (cookie session, roles, pagination, error shape), the auth flow, the signed inbound-webhook contract.
- [`engine.md`](engine.md) — flow lifecycle, the `Connector` interface, the REST and Webhook connectors, the transform DSL, idempotency, dead letters, reconciliation, and the worker loops.
- [`operations.md`](operations.md) — lifecycle scripts, Quadlet unit layout, secrets and rotation, backup, scheduler verification, troubleshooting.
- [`integration-adapters-design.md`](integration-adapters-design.md) — **proposal**: IMP as a standalone design platform, removal of the built-in engine, move to PostgreSQL, optional n8n execution adapter and Git (Forgejo) target, phased plan.
- [`development.md`](development.md) — repo layout, the container-only workflow, how to add a new entity / connector / transform operator, the test suite, UI conventions.

[↑ Back to TOC](#table-of-contents)

## Conventions used throughout the docs

- **Archive-only**: configuration is never hard-deleted. "Archive" sets `archived_at_UTC`; "restore" sets it back to `NULL`. PII on person rows is redacted in place via `redacted_at_UTC`.
- **UTC**: every datetime column ends in `_UTC`, and the database session runs at `+00:00`. The API sends and receives ISO 8601 with a trailing `Z`. The UI shows the viewer's local time as `yyyy-MM-dd HH:mm:ss`.
- **Stable IDs**: human-friendly identifiers (`PROJ-01`, `SYS-A`, `CONN-01`, `MAP-01`, `FLOW-01`, `FW-01`, `FR-01`, `NFR-01`, `BR-01`) are issued by the server (`src/repo/ids.ts`) and used throughout the UI, API, audit log, and seeded fixtures.
- **Secrets-by-name**: the database stores only the *name* of the env var that holds a secret (e.g. `env:IMP_SYS_A_API_KEY`; names must match `^IMP_SYS_[A-Z0-9_]+$`). The value lives in the repo-local `.env`. The API never returns a value, and the engine reads `process.env` at run time.
- **Containers only**: everything builds and runs inside rootless Podman containers managed by Quadlet and `systemctl --user`; commands in these docs are `./scripts/*.sh`, `podman` or `systemctl --user`. Nothing is installed on the host.
- **Local-only**: code, configs, logs, and screenshots stay on the local box. Only the web UI (`0.0.0.0:28600`, reachable on the LAN) and the API on loopback (`127.0.0.1:28601`) are published; no tunnels, no hosted deploys, no image pushes.

[↑ Back to TOC](#table-of-contents)

## Glossary

A short alphabetical glossary lives at the bottom of [`concepts.md`](concepts.md#glossary). When in doubt about what a noun in these docs refers to — "endpoint", "connection", "flow", "mapping", "preflight", "RACI", "SoR", "overlay" — read it there first.

[↑ Back to TOC](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to TOC](#table-of-contents)

---

© 2026 Jaco Steyn — Licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
