#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Apply pending DB migrations (scripts/migrate.ts) inside imp-dev.
# Migrations also run automatically each time imp-dev starts.
#
# Usage: ./scripts/migrate.sh
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
(( $# == 0 )) || die "unknown option: $1 (see --help)"
require_running "${CTR_DEV}"
exec podman exec -w /workspace "${CTR_DEV}" bun run scripts/migrate.ts
