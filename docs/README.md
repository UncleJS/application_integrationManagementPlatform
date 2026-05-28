# IMP Documentation

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

The **Integration Management Platform (IMP)** is a meta-tool: a team uses it to **define, store, validate, run, and monitor many integration projects**. Each project is captured as data (systems, endpoints, mappings, flows, RACI, firewall rules, credentials, environments), and a single generic engine runs whatever the data describes. Adding a new system or endpoint or flow happens through the UI or API — never through code.

The repository's top-level `README.md` is the short, punchy front door. The files in `docs/` are the long-form references and walkthroughs.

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
cp .env.example .env
./dev.sh up        # build image, install Quadlet, start the pod
./dev.sh seed      # POST the ACME sample project through the public REST API
```

Then:

- Web UI — <http://localhost:28600>
- API — <http://localhost:28601>
- Swagger UI — <http://localhost:28601/docs> (admin-protected in production)
- Spec JSON — <http://localhost:28601/openapi.json>
- Default login — `admin@example.com` / `admin` (override in `.env`)

After `./dev.sh seed`, open the ACME project, walk into **Flows**, pick **FLOW-01 Nightly Customer sync**, and click **Preflight (DEV)** then **Run now (DEV)**. The dead-letter tab will have entries from FLOW-03 (deliberately unreachable target) so you can also try **Reprocess** on a failed record.

[↑ Back to top](#table-of-contents)

## Start here, based on your role

| If you are… | Start with | Then read |
|---|---|---|
| A **project manager** scoping or signing off an integration | [`concepts.md`](./concepts.md) for the mental model | [`user-guide.md`](./user-guide.md) §1–§4 (project setup, people, RACI, validate) and §13 (sign-off checklist) |
| An **integration designer** defining systems, mappings, flows | [`user-guide.md`](./user-guide.md) (top to bottom) | [`concepts.md`](./concepts.md), [`engine.md`](./engine.md) (transform DSL + lifecycle) |
| A **platform operator** running the pod | [`operations.md`](./operations.md) | [`architecture.md`](./architecture.md) for the container topology |
| A **developer** extending IMP | [`development.md`](./development.md) | [`architecture.md`](./architecture.md), [`engine.md`](./engine.md), [`data-model.md`](./data-model.md), [`api-reference.md`](./api-reference.md) |
| An **end-user** triggering flows or reprocessing dead letters | [`user-guide.md`](./user-guide.md) §9 (triggering flows) and §10 (dead-letter) | [`api-reference.md`](./api-reference.md) §webhooks for the inbound contract |

[↑ Back to top](#table-of-contents)

## File index

- [`concepts.md`](./concepts.md) — the domain model and glossary. Every entity in IMP, what it represents, how it relates to the others, and the cross-cutting rules (archive-only lifecycle, stable IDs, environment overlays, UTC convention, secrets-by-name, idempotency).
- [`user-guide.md`](./user-guide.md) — in-depth UI walkthrough using the seeded ACME sample as the worked example. Tab-by-tab, screen-by-screen.
- [`architecture.md`](./architecture.md) — system architecture: container topology, layered design (Config vs Engine), where atomicity lives, production split.
- [`data-model.md`](./data-model.md) — reference for every table in `src/db/migrations/0001_initial.sql`, grouped by domain. Includes the generated-column patterns that enforce active-uniqueness and the exactly-one-Accountable rule.
- [`api-reference.md`](./api-reference.md) — REST API by OpenAPI tag. Conventions (cookie session, pagination, error envelope), the auth flow, the inbound-webhook contract.
- [`engine.md`](./engine.md) — flow lifecycle, the `Connector` interface, the REST and Webhook connectors, the transform DSL, idempotency mechanics, reconciliation, and the three worker loops.
- [`operations.md`](./operations.md) — `./dev.sh` reference, Quadlet unit layout, secrets and rotation, backup, scheduler verification, the production split.
- [`development.md`](./development.md) — repo layout, Bun-only workflow, how to add a new entity / connector / transform operator, the test suite, the high-contrast dark UI rule.

[↑ Back to top](#table-of-contents)

## Conventions used throughout the docs

- **Archive-only**: there is no hard-delete. "Archive" sets `archived_at_UTC`; "restore" sets it back to `NULL`. PII is redacted in-place via `redacted_at_UTC` on the same row.
- **UTC**: every datetime column ends in `_UTC`. The API transports ISO-8601 with a trailing `Z`. The UI renders the viewer's local time as `yyyy-MM-dd HH:mm:ss`.
- **Stable IDs**: human-friendly identifiers (`PROJ-01`, `SYS-A`, `SYS-A.E1`, `CONN-01`, `MAP-01`, `FLOW-01`, `FW-01`, `FR-01`, `NFR-01`, `BR-01`) are issued by `src/repo/ids.ts` and used throughout the UI, API, audit log, and seeded fixtures.
- **Secrets-by-name**: the database stores only the *name* of the env var that holds a secret (e.g. `env:IMP_SYS_A_API_KEY`). The value lives in the repo-local `.env`. The API never returns a value, and the engine reads `process.env` at run time.
- **Local-only**: code, configs, logs, and screenshots stay on the local box. No tunnels, no hosted deploys, no image pushes.

[↑ Back to top](#table-of-contents)

## Glossary

A short alphabetical glossary lives at the bottom of [`concepts.md`](./concepts.md#glossary). When in doubt about what a noun in these docs refers to — "endpoint", "connection", "flow", "mapping", "preflight", "RACI", "SoR", "overlay" — read it there first.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
