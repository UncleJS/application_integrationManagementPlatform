#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Run a command inside the running imp-dev container (default: bash).
#
# Usage: ./scripts/exec.sh [command [args...]]
#   Examples: ./scripts/exec.sh
#             ./scripts/exec.sh bun run typecheck
#
# Options:
#   -h, --help   Show this help (only when given as the first argument).
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then print_help "$0"; exit 0; fi
require_running "${CTR_DEV}"
(( $# > 0 )) || set -- bash
tty=(-i)
[[ -t 0 && -t 1 ]] && tty=(-it)
exec podman exec "${tty[@]}" -w /workspace "${CTR_DEV}" "$@"
