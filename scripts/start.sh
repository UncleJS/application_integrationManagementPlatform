#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Start the IMP pod and its services via systemctl --user, then print the URLs.
# Also starts the optional imp-n8n and imp-forgejo when they are installed
# (install.sh --with-n8n / --with-forgejo).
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
for img in "${PROJECT_IMAGES[@]}"; do
  podman image exists "${img}" \
    || die "image ${img} not found — run ./scripts/build.sh (or install.sh)"
done
if n8n_installed; then
  guard_env_n8n
  podman image exists "${IMAGE_N8N}" \
    || die "image ${IMAGE_N8N} not found — run ./scripts/build.sh --with-n8n"
  if systemctl --user is-active --quiet "${POD_UNIT}" 2>/dev/null && ! pod_publishes_n8n; then
    warn "the running pod does not publish ${N8N_PORT} yet (n8n was enabled after it started) — run ./scripts/restart.sh"
  fi
fi
if forgejo_installed; then
  guard_env_forgejo
  podman image exists "${IMAGE_FORGEJO}" \
    || die "image ${IMAGE_FORGEJO} not found — run ./scripts/build.sh --with-forgejo"
  if systemctl --user is-active --quiet "${POD_UNIT}" 2>/dev/null && ! pod_publishes_forgejo; then
    warn "the running pod does not publish ${FORGEJO_PORT} yet (Forgejo was enabled after it started) — run ./scripts/restart.sh"
  fi
fi

for u in "${START_UNITS[@]}"; do
  log "starting ${u}"
  systemctl --user start "${u}"
done

log "IMP is starting (migrations run in imp-dev on start; follow with ./scripts/logs.sh)"
log "Web: ${WEB_URL}"
for ip in $(hostname -I 2>/dev/null); do
  [[ "${ip}" == *:* ]] && continue   # skip IPv6
  log "Web (network): http://${ip}:${WEB_PORT}"
done
if [[ -f "${ENV_FILE}" && "$(env_get "${ENV_FILE}" IMP_API_DOCS)" == "1" ]]; then
  log "API: ${API_URL}  (docs: ${API_URL}/docs)"
else
  log "API: ${API_URL}  (API docs off; set IMP_API_DOCS=1 in .env to enable /docs)"
fi
if n8n_installed; then
  log "n8n: ${N8N_URL}  (loopback only; first start creates the owner account in the UI)"
fi
if forgejo_installed; then
  log "Forgejo: ${FORGEJO_URL}  (loopback only; create the admin with ./scripts/forgejo-admin.sh; Git remotes from IMP: ${FORGEJO_URL}/<owner>/<repo>.git)"
fi
