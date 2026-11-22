#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Seed the sample "ACME Sync" project through the public REST API (inside imp-dev).
#
# Usage: ./scripts/seed.sh [--backfill]
#
#   --backfill   Create nothing; fill demo hostnames/IPs into ACME Sync projects
#                seeded before migration 0007 (only empty or old-seed values).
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
