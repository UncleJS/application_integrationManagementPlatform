#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Restart IMP: stop.sh, then start.sh. All units are restarted, because the
# stub containers share the imp-dev image with the app.
#
# Usage: ./scripts/restart.sh [--build]
#
# Options:
#   --build      Rebuild the image (build.sh) before starting — the dev loop,
#                since source is baked into the image at build time.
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
