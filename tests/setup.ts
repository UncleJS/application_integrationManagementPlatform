// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Test preload (bunfig.toml [test].preload).
//
// Kept DB-free so pure unit tests (transform, idempotency, net) run without a
// database. Integration tests get their guards from tests/helpers.ts:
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
