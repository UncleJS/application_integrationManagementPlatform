#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Compatibility wrapper around scripts/*.sh (prefer calling those directly).
#
# Usage: ./dev.sh <command> [args...]
#   up            install (build image + Quadlet units) and start the pod
#   down          stop the pod                       (scripts/stop.sh)
#   restart       rebuild image + restart all units  (scripts/restart.sh --build)
#   logs [unit]   follow logs (default imp-dev)      (scripts/logs.sh)
#   exec ...      run a command inside imp-dev       (scripts/exec.sh)
#   migrate       apply DB migrations                (scripts/migrate.sh)
#   seed          seed the ACME sample project       (scripts/seed.sh)
#   test [args]   run tests against the test DB      (scripts/test.sh)
#   lock          regenerate bun.lock                (scripts/lock.sh)
#   purge         remove everything incl. data + units (scripts/uninstall.sh --purge --remove-quadlets)
#   -h, --help    show this help
set -euo pipefail
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/scripts"

cmd="${1:-}"
(( $# > 0 )) && shift
case "${cmd}" in
  up)       "${S}/install.sh" && exec "${S}/start.sh" ;;
  down)     exec "${S}/stop.sh" "$@" ;;
  restart)  exec "${S}/restart.sh" --build "$@" ;;
  logs)     exec "${S}/logs.sh" "$@" ;;
  exec)     exec "${S}/exec.sh" "$@" ;;
  migrate)  exec "${S}/migrate.sh" "$@" ;;
  seed)     exec "${S}/seed.sh" "$@" ;;
  test)     exec "${S}/test.sh" "$@" ;;
  lock)     exec "${S}/lock.sh" "$@" ;;
  purge)    exec "${S}/uninstall.sh" --purge --remove-quadlets ;;
  -h|--help|help) awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0" ;;
  "")       awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0" >&2; exit 2 ;;
  *)        echo "Unknown command: ${cmd} (see ./dev.sh --help)" >&2; exit 2 ;;
esac
