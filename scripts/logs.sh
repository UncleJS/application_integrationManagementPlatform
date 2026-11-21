#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Follow the journal of an IMP unit (default: imp-dev).
#
# Usage: ./scripts/logs.sh [unit|all] [journalctl args...]
#   unit may be given as dev, imp-dev or imp-dev.service; "all" follows every IMP unit.
#   Examples: ./scripts/logs.sh mariadb
#             ./scripts/logs.sh stub-crm --since -10m
#             ./scripts/logs.sh all --no-pager -n 200 (add --no-follow to not follow)
#
# Options:
#   --no-follow  Print and exit instead of following.
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
target="${1:-dev}"
(( $# > 0 )) && shift
follow=(-f)
args=()
for a in "$@"; do
  if [[ "$a" == "--no-follow" ]]; then follow=(); else args+=("$a"); fi
done

units=()
if [[ "${target}" == "all" ]]; then
  for u in "${START_UNITS[@]}"; do units+=(-u "$u"); done
else
  u="${target%.service}"
  [[ "$u" == "${PROJECT_NAME}-"* ]] || u="${PROJECT_NAME}-${u}"
  units=(-u "${u}.service")
fi
exec journalctl --user "${units[@]}" -o short-iso "${follow[@]}" "${args[@]}"
