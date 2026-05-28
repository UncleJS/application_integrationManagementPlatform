# Development

![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey)
![Runtime](https://img.shields.io/badge/runtime-Bun-black)
![DB](https://img.shields.io/badge/db-MariaDB%2011.x-003545)
![API](https://img.shields.io/badge/api-Elysia-7c3aed)
![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite-61dafb)
![Containers](https://img.shields.io/badge/containers-Podman%20rootless-892ca0)

This document is for the engineer extending IMP — adding entities, connectors, transform operators, schema changes, or just understanding the local dev loop. Read [`architecture.md`](./architecture.md) first if you haven't; it has the layered map this doc references.

## Table of Contents

- [Repo layout](#repo-layout)
- [Workflow](#workflow)
- [Schema changes](#schema-changes)
- [Adding a new entity](#adding-a-new-entity)
- [Adding a connector](#adding-a-connector)
- [Adding a transform operator](#adding-a-transform-operator)
- [Frontend conventions](#frontend-conventions)
- [Code style](#code-style)
- [Common workflows](#common-workflows)
- [What you should NOT do](#what-you-should-not-do)
- [License](#license)

## Repo layout

```
.
├── .containerignore
├── .env / .env.example                 # repo-local env files only
├── .quadlet/                           # rendered into ~/.config/containers/systemd/
├── Containerfile.dev                   # dev image: COPY src + bun install
├── README.md                           # punchy front door
├── bunfig.toml                         # bun config
├── dev.sh                              # the only host-side command you need
├── docs/                               # the long-form docs (this directory)
├── drizzle.config.ts                   # drizzle-kit config (rarely used; we hand-write SQL)
├── package.json                        # bun scripts + dependency list
├── planning/                           # spec / scoping docs (the source for concepts.md)
├── scripts/
│   ├── bootstrap-admin.ts              # idempotent first-admin creator
│   ├── dev-entrypoint.sh               # in-container entrypoint
│   ├── migrate.ts                      # tracked migration runner
│   └── seed-acme.ts                    # POSTs ACME via REST
├── src/
│   ├── api/                            # Elysia server + 17 route modules
│   ├── auth/                           # passwords + sessions
│   ├── db/                             # drizzle client + schema + migrations/
│   ├── engine/                         # lifecycle, connectors, transform, resolve, ...
│   ├── repo/                           # withAudit, ids, raci, context
│   ├── seed/                           # ImpClient (used by scripts/seed-acme.ts)
│   ├── shared/                         # enums, errors, log, time
│   ├── stubs/                          # in-memory CRM + Billing services
│   ├── validate/                       # readiness rules
│   ├── web/                            # React + Vite + Tailwind UI
│   └── worker/                         # job + scheduler + outbox loops
├── tests/
│   ├── end-to-end.test.ts              # drives everything through REST
│   ├── helpers.ts                      # auth, project setup, …
│   ├── setup.ts                        # DB reset + bootstrap before suite
│   └── transform.test.ts               # unit tests for the transform DSL
├── tsconfig.json / tsconfig.base.json
```

[↑ Back to top](#table-of-contents)

## Workflow

### Bun, not Node

`bun install`, `bun run`, `bun test` everywhere. The image installs Bun under `/usr/local/bun`. There is no Node on the host or in any container.

### Run commands inside the container, not on the host

```sh
./dev.sh exec bun install                 # add a dep
./dev.sh exec bun run typecheck           # tsc --noEmit
./dev.sh exec bun test                    # the whole suite
./dev.sh exec bun test transform          # one file
./dev.sh exec sh                          # interactive shell
```

The host needs only `podman`, `git`, a POSIX shell, and `bun` for the Claude CLI itself (not for IMP). Installing a project runtime on the host violates the global container-first rule.

### The dev loop

The source is `COPY`'d into the image at build time (no bind mounts). To iterate:

1. Edit the file in your working copy.
2. `./dev.sh restart` — rebuilds the dev image, restarts `imp-dev`.
3. The new code is now running. The DB, the stubs, and the workspace volume are unchanged.

Build time is a few seconds because Bun's installer is fast and only the `COPY` layer's content has changed.

For frontend-only edits, Vite hot-reloads inside the container, so you don't need to `./dev.sh restart` for those — open <http://localhost:28600> and the UI refreshes on save. (Because there's no bind mount, you'd need a quick `./dev.sh restart` to pick up new files from the host. For TSX edits, `./dev.sh exec bash -c 'cat > src/web/...'` is too fiddly — just restart.)

### Tests

```sh
./dev.sh test       # bun test, all files
```

The suite:

- `tests/setup.ts` resets the DB and bootstraps an admin user before the suite.
- `tests/helpers.ts` provides `login()`, `createProject()`, and other test glue that talks to the API.
- `tests/end-to-end.test.ts` drives entire flows through REST and asserts DB state.
- `tests/transform.test.ts` unit-tests the field-rule DSL in isolation.

Coverage areas (from the README):

- Validation: a `<2 systems` project blocks; a webhook flow without `idempotency_key_jsonpath` blocks.
- Referential integrity: archived endpoints flagged on connections.
- Idempotency: re-run produces no duplicate `record_sync_log` rows; stub Billing customer count stays at 3.
- Transforms: `enum_lookup`, `trim`, `copy`, `coerce`.
- RACI: second Accountable on the same work item is rejected (`409` from `ER_DUP_ENTRY`).
- Audit: every mutation has a paired `audit_entry` row.
- Genericness: a brand-new project + 3 systems + 1 mapping + 1 flow built **only via REST** runs end-to-end. If this fails, the platform is no longer generic.

### Typecheck

```sh
./dev.sh exec bun run typecheck
```

This is `tsc --noEmit`. The project is strict — any TS error fails the typecheck.

### Add a dependency

```sh
./dev.sh exec bun add some-lib
# bun updates package.json and bun.lockb (yes, .lockb — Bun uses binary lockfiles)
git add package.json bun.lockb
./dev.sh restart
```

If a Node-only library refuses to build in Bun, check the `bun-production` skill in `~/.claude/CLAUDE.md` for alternatives. Default to Bun.

[↑ Back to top](#table-of-contents)

## Schema changes

The schema lives in `src/db/migrations/`. The current state is a single file: `0001_initial.sql`. New changes go into `0002_<name>.sql`, `0003_<name>.sql`, etc.

### The migrator

`scripts/migrate.ts`:

- Creates `schema_migrations(name, applied_at_UTC)` if absent.
- Reads `src/db/migrations/*.sql` in name order.
- Skips files whose name is already in `schema_migrations`.
- Splits the file on `;` (respecting comments and quoted strings) and applies statements one at a time.
- Inserts the file name on success.

There is no down-migration mechanism. If you need to revert, write a forward `0003_revert_0002.sql`. The `no-DELETE` invariant on application data should make this a non-event for production — losing data in a revert is the usual problem and you don't have that here.

### Patterns to follow

If you add a new table:

- Include `created_at_UTC`, `updated_at_UTC`, `archived_at_UTC` if it's an entity (most are).
- If you need uniqueness, add a STORED generated column `*_active` and put the UNIQUE on that — see [`data-model.md`](./data-model.md#uniqueness-among-active-rows-generated-_active-columns).
- If env-varying, split the variable fields into `<table>_env_overlay` with UNIQUE on `(<parent_id>, env_active)`.
- If it has a stable ID, add `stable_id VARCHAR(32)` and call `issueProjectScopedStableId(conn, projectId, 'your_entity')` in the create route. Add the entity to the type's union if necessary.
- Foreign-key everything that's a real reference. MariaDB enforces them; Drizzle doesn't.

If you add a column:

- Use `_UTC` suffix for any DATETIME.
- Default `NOT NULL DEFAULT <sensible>` where you can; add a single `ALTER TABLE` statement.
- Add the Drizzle column to `src/db/schema/index.ts`. Generated columns do **not** need to be declared.

If you add a relationship:

- Add the FK at the DB level.
- Update `withAudit` callers — if the new relationship needs auditing (RACI work item type, etc.), add the entity type.

### Drizzle alignment

`src/db/schema/index.ts` is the Drizzle TS schema. It mirrors the SQL one-for-one. After a schema change:

- Add the new table / column to the Drizzle schema.
- Do NOT declare `*_active` generated columns — the app never writes them; the DB computes them on insert/update.
- Run `./dev.sh exec bun run typecheck` to catch type drift.

[↑ Back to top](#table-of-contents)

## Adding a new entity

The platform is generic for a reason. Adding a new project-scoped entity should be a five-step change:

1. **Schema**: add the table (with archive + uniqueness + stable ID if needed) in `src/db/migrations/0002_<name>.sql`.
2. **Drizzle**: add the table in `src/db/schema/index.ts`.
3. **API route**: add a file in `src/api/routes/<name>.ts`. For pure CRUD, use `crudRoutes()` from `src/api/crud.ts` — `src/api/routes/entities.ts` is a long list of these and is the easiest template.
4. **Wire in server**: `src/api/server.ts` — add `.use(yourRoutes)`.
5. **Frontend**: add to `src/web/entitySchemas.ts` with field config and table columns, add a tab to `ORDERED_TABS` in `src/web/screens/ProjectShell.tsx`, and you're done — `EntityScreen` does the rest.

If the entity has its own stable-ID pattern, add a branch in `src/repo/ids.ts`.

[↑ Back to top](#table-of-contents)

## Adding a connector

See [`engine.md`](./engine.md#adding-a-new-connector) for the full walk-through. Summary:

1. Implement `Connector` in `src/engine/connectors/<Name>Connector.ts`.
2. Register it in `src/engine/connectors/registry.ts`.
3. If the mechanism is new, add the ENUM value to `endpoint.mechanism` in a fresh migration.
4. Add a test that defines a project using the new connector via REST and asserts the flow runs.

[↑ Back to top](#table-of-contents)

## Adding a transform operator

In `src/engine/transform.ts`, add a `case` to the operator switch. Document the operator and its `transform_args` shape in [`engine.md`](./engine.md#the-transform-dsl). Add a unit test in `tests/transform.test.ts` and a field rule using it in `tests/end-to-end.test.ts` so the test suite exercises the new path.

[↑ Back to top](#table-of-contents)

## Frontend conventions

### Dark theme — text-foreground everywhere

`src/web/components/ui.tsx` defines the design tokens. **Never use `text-muted-foreground`, `text-zinc-*`, `text-gray-*`, or `text-slate-*`**. All text uses `text-foreground`. Background tokens: `bg-surface` (page), `bg-elevated` (cards / inputs), `border-border`, `accent` (the brand accent), `danger`.

The rule is in `~/.claude/CLAUDE.md` under "Frontend: React + Vite + Tailwind + shadcn (High-Contrast Dark)" and enforced visually by code review.

### Date and time inputs

Use `DateTimeInput` (`src/web/components/DateTimeInput.tsx`) for any date or date-time field. It enforces keyboard input as `yyyy-MM-dd` (independent of browser locale), opens a single dropdown that contains the matrix-style hour / minute / second selectors:

- Hour grid: 6 cols × 4 rows (00–23)
- Minute grid: 4 cols × 3 rows in 5-minute increments
- Second grid: 4 cols × 3 rows in 5-second increments

UI display always renders local time as `yyyy-MM-dd HH:mm:ss`. **Never use `dd-mm-yyyy` or `mm-dd-yyyy`**.

### Entity screens

If you're adding a new CRUD-style tab:

1. Add an entry to `src/web/entitySchemas.ts` describing fields (label, type, FK target if any) and table columns (header + cell renderer).
2. Add a tab to `ORDERED_TABS` in `src/web/screens/ProjectShell.tsx`.
3. Add a route in `src/web/App.tsx` that mounts `<EntityScreen kind="your-entity" />`.

`EntityScreen` handles list + create modal + edit modal + archive/restore + a "show archived" toggle. `EntityTable` and `EntityForm` are the dumb components it composes.

### API client

`src/web/api.ts` exposes `api.get`, `api.post`, `api.patch` with a typed JSON body and credentials included (cookie). It throws on non-2xx; pages should `try/catch` and surface errors via `<ErrorBox>`.

[↑ Back to top](#table-of-contents)

## Code style

The repo's idioms (not enforced by a linter; pick them up from the existing files):

- No unnecessary comments. Identifier names should be self-explanatory. Comments document *why*, not *what*.
- No defensive programming for cases that can't happen. Trust internal callers; validate at the system boundary (Elysia body schemas, webhook headers).
- Routes are small and read top-to-bottom: validate → look up → mutate via `withAudit` → return.
- Database access goes through `rawPool` (mysql2) for raw SQL or `db` (Drizzle) for typed queries. Pick one per call site; don't mix them inside one function.
- Errors are explicit subclasses in `src/shared/errors.ts` (`NotFoundError`, `UnauthorizedError`, `ForbiddenError`, `ConflictError`, `ValidationError`). They become the right status + JSON in `onError`.
- Engine code is testable. `apply()` for the transform DSL is pure; connectors are interface-pinned; the lifecycle is a single function that's exercised by `runFlowInline` directly from tests.

[↑ Back to top](#table-of-contents)

## Common workflows

### "I want to add field X to the Customer mapping in the seed"

Edit `scripts/seed-acme.ts` to add a field rule. Run `./dev.sh seed` again (it creates a fresh project — the old one stays for comparison).

### "The build is wedged after a Bun update"

```sh
./dev.sh purge          # nukes containers + volumes + image
./dev.sh up             # full rebuild
```

The DB is gone, so `./dev.sh seed` again to repopulate.

### "I want to test a webhook locally"

The webhook receiver is on `http://127.0.0.1:28601/webhooks/<projectId>/<endpointId>`. With the ACME seed:

```sh
curl -i -X POST http://127.0.0.1:28601/webhooks/<projectId>/<endpointId> \
  -H "content-type: application/json" \
  -H "x-imp-webhook-secret: $IMP_WEBHOOK_SHARED_SECRET" \
  -H "x-imp-environment: DEV" \
  -d '{"id":"o-9001","customerId":"c-1001","total":"42.50","currency":"usd","status":"paid"}'
```

You should get `{ "jobId": ..., "runId": ..., "ok": true }` and see a `flow_run` in the UI.

### "I changed an enum in `src/shared/enums.ts`"

Re-run `./dev.sh exec bun run typecheck`. The enums are shared by Elysia body schemas and the frontend's select options, so any usage gets flagged.

### "I want a new error class"

Add the subclass to `src/shared/errors.ts`. It picks up the status / details translation in `onError` automatically because it extends `HttpError`.

[↑ Back to top](#table-of-contents)

## What you should NOT do

These would each break an invariant the platform relies on:

- **Add a `DELETE` to a real entity table** — breaks the archive-only lifecycle. Use `archived_at_UTC` instead.
- **Reference a generated `*_active` column in TypeScript** — they're DB-only.
- **Mutate without `withAudit`** — the audit log is the source of truth for "who did what". A bare `UPDATE` is invisible to users.
- **Put secrets in the DB** — store `env:VAR_NAME` and read at run time.
- **Add a bind mount to a Quadlet unit** — the global rule is named volumes only.
- **Install a runtime on the host** — every dependency lives in the dev image. The host has `podman`, `git`, a shell, and `bun` (for Claude). That's it.
- **Push the dev image, publish a package, or open a tunnel** — local-only. Ask the user first.
- **Add a `Co-Authored-By:` trailer in a commit** — disabled by the global standards.

[↑ Back to top](#table-of-contents)

## License

This work is licensed under **[CC BY-NC-SA 4.0](../LICENSE.md)** — Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.
Copyright © 2026 Jaco Steyn. See [`LICENSE.md`](../LICENSE.md) for the full terms.

[↑ Back to top](#table-of-contents)
