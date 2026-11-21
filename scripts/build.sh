#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Build (or rebuild) the IMP dev image (localhost/imp-dev:latest) from ./Containerfile.
#
# Usage: ./scripts/build.sh [extra podman build args...]
#   e.g. ./scripts/build.sh --no-cache
#
# The image bakes in the repo source (COPY at build time, no bind mounts), so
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

# Drop dangling layers left by previous builds of this repo's image only.
podman image prune -f --filter "label=${PROJECT_LABEL}" >/dev/null 2>&1 || true
log "built ${IMAGE_DEV}"
