#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Build (or rebuild) the IMP images:
#   localhost/imp-dev:latest       from ./Containerfile
#   localhost/imp-postgres:latest  from ./db/Containerfile (PostgreSQL 18 + init script)
#
# Usage: ./scripts/build.sh [extra podman build args...]
#   e.g. ./scripts/build.sh --no-cache   (extra args apply to both builds)
#
# The dev image bakes in the repo source (COPY at build time, no bind mounts), so
# rebuild after code changes and restart the pod: ./scripts/restart.sh --build
#
# Options:
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
require_podman

log "building ${IMAGE_DEV} from ${CONTAINERFILE}"
podman build \
  --pull=missing \
  --label "${PROJECT_LABEL}" \
  -f "${CONTAINERFILE}" \
  -t "${IMAGE_DEV}" \
  "$@" \
  "${REPO_DIR}"

log "building ${IMAGE_POSTGRES} from ${CONTAINERFILE_POSTGRES}"
podman build \
  --pull=missing \
  --label "${PROJECT_LABEL}" \
  -f "${CONTAINERFILE_POSTGRES}" \
  -t "${IMAGE_POSTGRES}" \
  "$@" \
  "${REPO_DIR}/db"

# Drop dangling layers left by previous builds of this repo's images only.
podman image prune -f --filter "label=${PROJECT_LABEL}" >/dev/null 2>&1 || true
log "built ${IMAGE_DEV} and ${IMAGE_POSTGRES}"
