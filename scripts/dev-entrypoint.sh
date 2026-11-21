#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Dev entrypoint (runs inside imp-dev): wait until MariaDB answers a real query,
# run migrations, bootstrap the admin user, then run api + worker + web.
# SIGTERM/SIGINT are forwarded to the children; if any child exits, the others
# are stopped and the container exits non-zero so systemd restarts it.
set -euo pipefail

cd /workspace

log() { printf '[%s] [dev-entrypoint] %s\n' "$(date -u '+%Y-%m-%d %H:%M:%S')" "$*"; }

pids=()
stop_children() {
  local p
  for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null || true; done
  for p in "${pids[@]}"; do wait "$p" 2>/dev/null || true; done
}
on_signal() {
  trap - TERM INT
  log "received SIG$1; stopping children"
  stop_children
  exit $(( 128 + $2 ))
}
trap 'on_signal TERM 15' TERM
trap 'on_signal INT 2' INT

# ── Wait for MariaDB to accept an authenticated query ───────────────────────
DB_HOST="${IMP_DB_HOST:-127.0.0.1}"
DB_PORT="${IMP_DB_PORT:-3306}"
log "waiting for MariaDB on ${DB_HOST}:${DB_PORT}"
ready=0
for _ in $(seq 1 60); do
  if bun -e '
    import mysql from "mysql2/promise";
    const c = await mysql.createConnection({
      host: process.env.IMP_DB_HOST ?? "127.0.0.1",
      port: Number(process.env.IMP_DB_PORT ?? 3306),
      user: process.env.IMP_DB_USER ?? "imp",
      password: process.env.IMP_DB_PASSWORD ?? "",
      database: process.env.IMP_DB_NAME ?? "imp",
      connectTimeout: 3000,
    });
    await c.query("SELECT 1");
    await c.end();
  ' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if (( ! ready )); then
  log "MariaDB did not accept queries within ~120s; aborting"
  exit 1
fi
log "MariaDB is ready"

log "running migrations"
bun run scripts/migrate.ts

log "bootstrapping admin user (if needed)"
bun run scripts/bootstrap-admin.ts

log "starting api + worker + web"
bun run src/api/server.ts &
pids+=($!)
bun run src/worker/index.ts &
pids+=($!)
bun x vite --config src/web/vite.config.ts --host 0.0.0.0 --port "${IMP_WEB_PORT:-28600}" &
pids+=($!)

status=0
wait -n "${pids[@]}" || status=$?
log "a child process exited with status ${status}; stopping the others"
trap - TERM INT
stop_children
# A clean exit of a long-running child is still unexpected: report failure.
(( status != 0 )) || status=1
exit "${status}"
