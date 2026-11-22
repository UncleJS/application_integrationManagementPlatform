// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Test preload (bunfig.toml [test].preload).
//
// Kept DB-free so pure unit tests (e.g. transform) run without a database. Integration tests get their guards from tests/helpers.ts:
// resetDb() refuses unless IMP_DB_NAME ends with _test, and checks the DB and
// API env vars. Nothing here touches the dev/prod database (the test suite no
// longer re-bootstraps the dev admin: it only ever writes to the *_test DB).
//
// Safety net: if IMP_DB_NAME is set to a non-test database, integration test
// files fail on their first resetDb(); unit tests are unaffected.

if (process.env.IMP_DB_NAME && !/_test$/.test(process.env.IMP_DB_NAME)) {
  console.warn(
    `[tests/setup] IMP_DB_NAME='${process.env.IMP_DB_NAME}' is not a *_test database; ` +
      "integration tests will refuse to run. Use ./scripts/test.sh.",
  );
}
