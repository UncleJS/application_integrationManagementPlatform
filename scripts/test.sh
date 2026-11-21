#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Run the test suite against the dedicated test database (never the dev DB).
#
#   1. creates the test DB (IMP_TEST_DB_NAME, default imp_test; must end in _test)
#      as MariaDB root inside imp-mariadb and grants the app user on it,
#   2. applies migrations to it,
#   3. starts a second API instance inside imp-dev on port 28611 (pod-internal)
#      and a second worker, both with IMP_DB_NAME=<test db>,
#   4. runs `bun test` with IMP_DB_NAME=<test db> and
#      IMP_PUBLIC_API_BASE_URL=http://localhost:28611,
#   5. stops that API instance and worker (also on failure/Ctrl-C).
#
# The test API/worker run with a per-run random webhook secret in
# IMP_WEBHOOK_TEST_SECRET (also handed to bun test), IMP_WEBHOOK_SHARED_SECRET
# cleared (so "unconfigured webhook -> 503" is testable) and a low
# IMP_LOGIN_MAX_ATTEMPTS so the rate-limit test is quick.
#
# Usage: ./scripts/test.sh [bun test args...]
#   e.g. ./scripts/test.sh tests/api.test.ts
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then print_help "$0"; exit 0; fi
require_running "${CTR_MARIADB}" "${CTR_DEV}"

ctr_env() { podman exec "${CTR_DEV}" printenv "$1" 2>/dev/null || true; }
TEST_DB="$(ctr_env IMP_TEST_DB_NAME)"; TEST_DB="${TEST_DB:-imp_test}"
APP_USER="$(ctr_env IMP_DB_USER)";     APP_USER="${APP_USER:-imp}"
[[ "${TEST_DB}" =~ ^[A-Za-z0-9_]+_test$ ]] || die "IMP_TEST_DB_NAME='${TEST_DB}' must match ^[A-Za-z0-9_]+_test\$"
[[ "${APP_USER}" =~ ^[A-Za-z0-9_]+$ ]]      || die "IMP_DB_USER='${APP_USER}' has unexpected characters"

# ── 1. Test DB + grant (root password comes from the container's own env) ────
log "ensuring database ${TEST_DB} and grants for '${APP_USER}'"
podman exec -i "${CTR_MARIADB}" sh -c 'MYSQL_PWD="${MARIADB_ROOT_PASSWORD}" exec mariadb -uroot -h localhost' <<SQL
CREATE DATABASE IF NOT EXISTS \`${TEST_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON \`${TEST_DB}\`.* TO '${APP_USER}'@'%';
FLUSH PRIVILEGES;
SQL

# ── 2. Migrations ───────────────────────────────────────────────────────────
log "applying migrations to ${TEST_DB}"
podman exec -w /workspace -e "IMP_DB_NAME=${TEST_DB}" "${CTR_DEV}" bun run scripts/migrate.ts

# ── 3. Second API instance + worker ─────────────────────────────────────────
API_PIDFILE=/tmp/imp-test-api.pid
WORKER_PIDFILE=/tmp/imp-test-worker.pid
TEST_API_URL="http://localhost:${TEST_API_PORT}"
WEBHOOK_TEST_SECRET="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
TEST_LOGIN_MAX_ATTEMPTS=5
TEST_ENV=(
  -e "IMP_DB_NAME=${TEST_DB}"
  -e "IMP_PUBLIC_API_BASE_URL=${TEST_API_URL}"
  -e "IMP_WEBHOOK_TEST_SECRET=${WEBHOOK_TEST_SECRET}"
  -e "IMP_WEBHOOK_SHARED_SECRET="
  -e "IMP_LOGIN_MAX_ATTEMPTS=${TEST_LOGIN_MAX_ATTEMPTS}"
)
stop_pidfile() {
  podman exec "${CTR_DEV}" sh -c "[ -f $1 ] && kill \$(cat $1) 2>/dev/null; rm -f $1" >/dev/null 2>&1 || true
}
stop_test_procs() { stop_pidfile "${WORKER_PIDFILE}"; stop_pidfile "${API_PIDFILE}"; }
trap stop_test_procs EXIT
trap 'exit 130' INT TERM
stop_test_procs   # stale instances from an interrupted run

log "starting test API on ${TEST_API_URL} (db ${TEST_DB})"
podman exec -d -w /workspace "${TEST_ENV[@]}" -e "IMP_API_PORT=${TEST_API_PORT}" \
  "${CTR_DEV}" sh -c "echo \$\$ > ${API_PIDFILE}; exec bun run src/api/server.ts > /tmp/imp-test-api.log 2>&1"

log "starting test worker (db ${TEST_DB})"
podman exec -d -w /workspace "${TEST_ENV[@]}" \
  "${CTR_DEV}" sh -c "echo \$\$ > ${WORKER_PIDFILE}; exec bun run src/worker/index.ts > /tmp/imp-test-worker.log 2>&1"

ready=0
for _ in $(seq 1 60); do
  if podman exec "${CTR_DEV}" curl -fsS -o /dev/null "${TEST_API_URL}/health" 2>/dev/null; then ready=1; break; fi
  sleep 0.5
done
if (( ! ready )); then
  podman exec "${CTR_DEV}" tail -n 50 /tmp/imp-test-api.log >&2 || true
  die "test API did not become healthy on ${TEST_API_URL}"
fi
if ! podman exec "${CTR_DEV}" sh -c "kill -0 \$(cat ${WORKER_PIDFILE})" 2>/dev/null; then
  podman exec "${CTR_DEV}" tail -n 50 /tmp/imp-test-worker.log >&2 || true
  die "test worker is not running"
fi

# ── 4. Tests ────────────────────────────────────────────────────────────────
log "running bun test"
status=0
podman exec -w /workspace "${TEST_ENV[@]}" "${CTR_DEV}" bun test "$@" || status=$?

if (( status == 0 )); then
  log "tests passed"
else
  warn "tests failed (exit ${status}); last lines of the test API / worker logs:"
  podman exec "${CTR_DEV}" tail -n 30 /tmp/imp-test-api.log >&2 || true
  podman exec "${CTR_DEV}" tail -n 30 /tmp/imp-test-worker.log >&2 || true
fi
exit "${status}"
