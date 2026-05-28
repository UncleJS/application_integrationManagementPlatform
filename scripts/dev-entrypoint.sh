#!/usr/bin/env bash
# Dev entrypoint: wait for DB, run migrations, start api + worker + web concurrently.
set -euo pipefail

cd /workspace

log() { printf '[dev-entrypoint] %s\n' "$*"; }

log "waiting for MariaDB on ${IMP_DB_HOST}:${IMP_DB_PORT}…"
reachable=0
for i in {1..60}; do
  if (echo > /dev/tcp/"${IMP_DB_HOST}"/"${IMP_DB_PORT}") >/dev/null 2>&1; then
    log "MariaDB is reachable"
    reachable=1
    break
  fi
  sleep 2
done
if [ "${reachable}" -ne 1 ]; then
  log "MariaDB did not become reachable within 120s; aborting"
  exit 1
fi

log "running migrations"
bun run scripts/migrate.ts

log "bootstrapping admin user (if needed)"
bun run scripts/bootstrap-admin.ts || true

log "starting api + worker + web"
bun run src/api/server.ts &
API_PID=$!
bun run src/worker/index.ts &
WORKER_PID=$!
bun x vite --config src/web/vite.config.ts --host 0.0.0.0 --port "${IMP_WEB_PORT:-28600}" &
WEB_PID=$!

trap "kill ${API_PID} ${WORKER_PID} ${WEB_PID} 2>/dev/null || true" EXIT

wait -n ${API_PID} ${WORKER_PID} ${WEB_PID}
exit_code=$?
log "child exited with ${exit_code}; tearing down"
exit ${exit_code}
