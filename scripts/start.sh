#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Start the IMP pod and its services via systemctl --user, then print the URLs.
#
# Usage: ./scripts/start.sh
#
# Options:
#   -h, --help   Show this help.
#
# Run ./scripts/install.sh first. Logs: ./scripts/logs.sh [unit]
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
(( $# == 0 )) || die "unknown option: $1 (see --help)"
guard_env
[[ -f "${QUADLET_DST}/${POD_NAME}.pod" ]] \
  || die "Quadlet units are not installed — run ./scripts/install.sh first"
podman image exists "${IMAGE_DEV}" \
  || die "image ${IMAGE_DEV} not found — run ./scripts/build.sh (or install.sh)"

for u in "${START_UNITS[@]}"; do
  log "starting ${u}"
  systemctl --user start "${u}"
done

log "IMP is starting (migrations run in imp-dev on start; follow with ./scripts/logs.sh)"
log "Web: ${WEB_URL}"
for ip in $(hostname -I 2>/dev/null); do
  [[ "${ip}" == *:* ]] && continue   # skip IPv6
  log "Web (network): http://${ip}:${WEB_PORT}  (add it to IMP_CORS_ORIGINS in .env)"
done
log "API: ${API_URL}  (docs: ${API_URL}/docs)"
