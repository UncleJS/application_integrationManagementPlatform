#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Stop the IMP services and pod via systemctl --user.
# Containers are removed by systemd on stop; images and volumes are kept.
#
# Usage: ./scripts/stop.sh
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
(( $# == 0 )) || die "unknown option: $1 (see --help)"

for u in "${STOP_UNITS[@]}"; do
  if systemctl --user is-active --quiet "${u}" 2>/dev/null; then
    log "stopping ${u}"
    systemctl --user stop "${u}"
  else
    log "${u} not running"
  fi
done
log "IMP stopped"
