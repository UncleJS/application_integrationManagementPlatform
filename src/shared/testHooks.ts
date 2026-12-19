// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Test-only reset registry for in-memory caches and throttles.
//
// The integration tests TRUNCATE the test database between files (ids restart
// at 1), while the test API process lives for the whole run. Modules that keep
// per-id state in memory register a reset function here; the test harness
// clears them all through POST /api/v1/__test/reset-caches, which exists only
// when IMP_TEST_HOOKS=1 (see src/api/routes/ci.ts). Registering is free in
// production: nothing ever calls runTestResets() there.

export const TEST_HOOKS_ENABLED = process.env.IMP_TEST_HOOKS === "1";

const resets: Array<() => void> = [];

/** Register a function that clears module-level in-memory state. */
export function registerTestReset(fn: () => void): void {
  resets.push(fn);
}

/** Run every registered reset. Returns how many ran. */
export function runTestResets(): number {
  for (const fn of resets) fn();
  return resets.length;
}
