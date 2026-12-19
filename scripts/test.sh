#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Run the test suite against the dedicated test database (never the dev DB).
#
#   1. (re)creates the test DB (IMP_TEST_DB_NAME, default imp_test; must end in
#      _test) as the postgres superuser inside imp-postgres, owned by the app
#      role (IMP_DB_USER), with schema public owned by that role,
#   2. applies migrations to it (as the app role),
#   3. starts a second API instance inside imp-dev on port 28611 (pod-internal)
#      with IMP_DB_NAME=<test db>,
#   4. runs `bun test` with IMP_DB_NAME=<test db> and
#      IMP_PUBLIC_API_BASE_URL=http://localhost:28611,
#   5. stops that API instance (also on failure/Ctrl-C).
#
# The test API runs with a low IMP_LOGIN_MAX_ATTEMPTS so the rate-limit test
# is quick, and with IMP_TEST_HOOKS=1 so every test file starts with empty
# in-memory caches (ids restart at 1 after each database reset).
#
# Usage: ./scripts/test.sh [bun test args...]
#   e.g. ./scripts/test.sh tests/rbac.test.ts
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then print_help "$0"; exit 0; fi
require_running "${CTR_POSTGRES}" "${CTR_DEV}"

ctr_env() { podman exec "${CTR_DEV}" printenv "$1" 2>/dev/null || true; }
TEST_DB="$(ctr_env IMP_TEST_DB_NAME)"; TEST_DB="${TEST_DB:-imp_test}"
APP_USER="$(ctr_env IMP_DB_USER)";     APP_USER="${APP_USER:-imp}"
[[ "${TEST_DB}" =~ ^[A-Za-z0-9_]+_test$ ]] || die "IMP_TEST_DB_NAME='${TEST_DB}' must match ^[A-Za-z0-9_]+_test\$"
[[ "${APP_USER}" =~ ^[A-Za-z0-9_]+$ ]]      || die "IMP_DB_USER='${APP_USER}' has unexpected characters"

# ── 1. Test DB, owned by the app role (local superuser socket login) ────────
# Recreated on every run so the schema always matches the current migrations.
# Names go in as psql variables (:"name" quoting), not interpolated SQL.
psql_su() {
  podman exec -i "${CTR_POSTGRES}" psql -U postgres -v ON_ERROR_STOP=1 --no-psqlrc -q \
    -v testdb="${TEST_DB}" -v appuser="${APP_USER}" "$@"
}
log "recreating database ${TEST_DB} (owner '${APP_USER}')"
psql_su -d postgres <<'SQL'
DROP DATABASE IF EXISTS :"testdb" WITH (FORCE);
CREATE DATABASE :"testdb" OWNER :"appuser";
-- Only the app role may connect (the optional n8n role shares this server).
REVOKE CONNECT, TEMPORARY ON DATABASE :"testdb" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"testdb" TO :"appuser";
SQL
psql_su -d "${TEST_DB}" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO :"appuser";
SQL

# ── 2. Migrations ───────────────────────────────────────────────────────────
log "applying migrations to ${TEST_DB}"
podman exec -w /workspace -e "IMP_DB_NAME=${TEST_DB}" -e "IMP_DB_PORT=5432" "${CTR_DEV}" bun run scripts/migrate.ts

# ── 3. Second API instance ──────────────────────────────────────────────────
API_PIDFILE=/tmp/imp-test-api.pid
TEST_API_URL="http://localhost:${TEST_API_PORT}"
TEST_LOGIN_MAX_ATTEMPTS=5
TEST_ENV=(
  -e "IMP_DB_NAME=${TEST_DB}"
  -e "IMP_DB_PORT=5432"
  -e "IMP_PUBLIC_API_BASE_URL=${TEST_API_URL}"
  -e "IMP_LOGIN_MAX_ATTEMPTS=${TEST_LOGIN_MAX_ATTEMPTS}"
  # Execution adapter tests: API key of the mock n8n served by the test
  # process (tests/execution-adapter.test.ts); no background sync.
  -e "IMP_SECRET_N8N_TEST=imp-test-n8n-key"
  -e "IMP_EXECUTION_SYNC_MINUTES=0"
  # Git target tests: local bare repositories (file://) inside the container,
  # a dummy token, no background retry (tests/git-target.test.ts).
  -e "IMP_GIT_ALLOW_FILE_REMOTES=1"
  -e "IMP_SECRET_GIT_TEST=imp-test-git-token"
  -e "IMP_GIT_RETRY_MINUTES=0"
  # Test-only reset of in-memory caches and throttles: resetDb() (tests/
  # helpers.ts) calls POST /api/v1/__test/reset-caches, which only exists
  # with this flag. No throttle on manual refresh / drift check.
  -e "IMP_TEST_HOOKS=1"
  -e "IMP_MANUAL_REFRESH_THROTTLE_MS=0"
)
stop_pidfile() {
  podman exec "${CTR_DEV}" sh -c "[ -f $1 ] && kill \$(cat $1) 2>/dev/null; rm -f $1" >/dev/null 2>&1 || true
}
stop_test_procs() { stop_pidfile "${API_PIDFILE}"; }
trap stop_test_procs EXIT
trap 'exit 130' INT TERM
stop_test_procs   # stale instances from an interrupted run

log "starting test API on ${TEST_API_URL} (db ${TEST_DB})"
podman exec -d -w /workspace "${TEST_ENV[@]}" -e "IMP_API_PORT=${TEST_API_PORT}" \
  "${CTR_DEV}" sh -c "echo \$\$ > ${API_PIDFILE}; exec bun run src/api/server.ts > /tmp/imp-test-api.log 2>&1"

ready=0
for _ in $(seq 1 60); do
  if podman exec "${CTR_DEV}" curl -fsS -o /dev/null "${TEST_API_URL}/health" 2>/dev/null; then ready=1; break; fi
  sleep 0.5
done
if (( ! ready )); then
  podman exec "${CTR_DEV}" tail -n 50 /tmp/imp-test-api.log >&2 || true
  die "test API did not become healthy on ${TEST_API_URL}"
fi

# ── 4. Tests ────────────────────────────────────────────────────────────────
log "running bun test"
status=0
podman exec -w /workspace "${TEST_ENV[@]}" "${CTR_DEV}" bun test "$@" || status=$?

if (( status == 0 )); then
  log "tests passed"
else
  warn "tests failed (exit ${status}); last lines of the test API log:"
  podman exec "${CTR_DEV}" tail -n 30 /tmp/imp-test-api.log >&2 || true
fi
exit "${status}"
