#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Seed the sample "ACME Sync" project through the public REST API (inside imp-dev).
#
# Usage: ./scripts/seed.sh [--backfill]
#
#   --backfill   Create nothing; fill demo hostnames/IPs into ACME Sync projects
#                seeded by older IMP versions (only empty or old-seed values).
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
[[ $# -eq 0 || ( $# -eq 1 && "$1" == "--backfill" ) ]] || die "unknown option: $1 (see --help)"
require_running "${CTR_DEV}"
exec podman exec -w /workspace "${CTR_DEV}" bun run scripts/seed-acme.ts "$@"
