// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// scripts/migrate.ts against the (already migrated) *_test database:
//   - a second run is a no-op;
//   - an applied file that was edited stops the run before anything is written;
//   - two runners started together apply a new file exactly once (advisory lock).
// Edited/extra files live in a temp copy of the migrations directory; the probe
// table and its schema_migrations row are removed again afterwards.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationError, runMigrations } from "../scripts/migrate.ts";
import { assertTestDb, exec, q } from "./helpers.ts";

const SRC_DIR = new URL("../src/db/migrations/", import.meta.url).pathname;
const PROBE_NAME = "9999_test_probe.sql";
const PROBE_TABLE = "zz_migrate_probe";
const PROBE_SQL = `CREATE TABLE ${PROBE_TABLE} (id integer PRIMARY KEY);\nINSERT INTO ${PROBE_TABLE} (id) VALUES (1);\n`;

const quiet = { log: () => {}, warn: () => {} };
const tmpDirs: string[] = [];

async function copyOfMigrations(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "imp-migrate-test-"));
  tmpDirs.push(dir);
  await cp(SRC_DIR, dir, { recursive: true });
  return dir;
}

async function cleanupProbe(): Promise<void> {
  await exec(`DROP TABLE IF EXISTS ${PROBE_TABLE}`);
  await exec("DELETE FROM schema_migrations WHERE name = ?", [PROBE_NAME]);
}

beforeAll(async () => {
  assertTestDb();
  await cleanupProbe();
});

afterAll(async () => {
  await cleanupProbe();
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true });
});

describe("migrate: runner", () => {
  test("re-running on a migrated database applies nothing", async () => {
    const files = (await readdir(SRC_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const r = await runMigrations(quiet);
    expect(r.applied).toEqual([]);
    expect(r.skipped).toEqual(files);
    expect(r.missing).toEqual([]);
    // Every applied file now has its checksum recorded.
    const rows = await q<{ name: string; checksum: string | null }>(
      "SELECT name, checksum FROM schema_migrations ORDER BY name",
    );
    expect(rows.map((x) => x.name)).toEqual(files);
    for (const row of rows) expect(row.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  test("an edited, already applied file is refused and nothing is written", async () => {
    const dir = await copyOfMigrations();
    const first = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()[0]!;
    await writeFile(join(dir, first), (await readFile(join(dir, first), "utf8")) + "\n-- edited after apply\n");
    await writeFile(join(dir, PROBE_NAME), PROBE_SQL);
    const before = await q("SELECT name, checksum FROM schema_migrations ORDER BY name");

    let err: unknown = null;
    try { await runMigrations({ ...quiet, dir }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(MigrationError);
    expect(String((err as Error).message)).toContain(first);

    // The pending probe file was not applied and no row changed.
    expect(await q("SELECT name, checksum FROM schema_migrations ORDER BY name")).toEqual(before);
    expect(await q("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = ?", [PROBE_TABLE])).toEqual([]);
  });

  test("an applied name without a file is reported, not fatal", async () => {
    const dir = await copyOfMigrations();
    const last = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort().at(-1)!;
    await rm(join(dir, last));
    const warnings: string[] = [];
    const r = await runMigrations({ log: () => {}, warn: (m) => warnings.push(m), dir });
    expect(r.missing).toEqual([last]);
    expect(r.applied).toEqual([]);
    expect(warnings.some((w) => w.includes(last))).toBe(true);
  });

  test("two runners started together apply a new file exactly once", async () => {
    const dir = await copyOfMigrations();
    await writeFile(join(dir, PROBE_NAME), PROBE_SQL);
    try {
      const [a, b] = await Promise.all([runMigrations({ ...quiet, dir }), runMigrations({ ...quiet, dir })]);
      const appliedBy = [a, b].filter((r) => r.applied.includes(PROBE_NAME));
      expect(appliedBy.length).toBe(1);
      expect([...a.applied, ...b.applied]).toEqual([PROBE_NAME]);
      expect([a, b].find((r) => !r.applied.includes(PROBE_NAME))!.skipped).toContain(PROBE_NAME);

      expect(await q(`SELECT id FROM ${PROBE_TABLE}`)).toEqual([{ id: 1 }]);
      expect((await q("SELECT count(*)::int AS n FROM schema_migrations WHERE name = ?", [PROBE_NAME]))[0]!.n).toBe(1);
    } finally {
      await cleanupProbe();
    }
  });
});
