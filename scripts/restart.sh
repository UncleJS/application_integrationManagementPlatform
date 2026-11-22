#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Restart IMP: stop.sh, then start.sh. All units (pod, PostgreSQL, imp-dev and,
# when installed, imp-n8n and imp-forgejo) are restarted; the pod is recreated,
# so published port changes (enabling/disabling n8n or Forgejo) take effect.
#
# Usage: ./scripts/restart.sh [--build]
#
# Options:
#   --build      Rebuild the images (build.sh) before starting — the dev loop,
#                since source is baked into the image at build time. Also
#                pulls the n8n/Forgejo images if installed and missing.
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
do_build=0
for a in "$@"; do
  case "$a" in
    --build) do_build=1 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done

if (( do_build )); then
  "${IMP_SCRIPTS_DIR}/build.sh"
fi
"${IMP_SCRIPTS_DIR}/stop.sh"
"${IMP_SCRIPTS_DIR}/start.sh"
