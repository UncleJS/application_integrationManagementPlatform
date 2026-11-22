#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Build (or rebuild) the IMP images:
#   localhost/imp-dev:latest       from ./Containerfile
#   localhost/imp-postgres:latest  from ./db/Containerfile (PostgreSQL 18 + init script)
#
# and, when the optional n8n is installed (or --with-n8n is given), pulls the
# pinned third-party image docker.io/n8nio/n8n:<version> (see IMAGE_N8N); when
# the optional Forgejo is installed (or --with-forgejo is given), pulls
# codeberg.org/forgejo/forgejo:<version>-rootless (see IMAGE_FORGEJO).
#
# Usage: ./scripts/build.sh [--with-n8n] [--with-forgejo] [extra podman build args...]
#   e.g. ./scripts/build.sh --no-cache   (extra args apply to both builds)
#
# The dev image bakes in the repo source (COPY at build time, no bind mounts), so
# rebuild after code changes and restart the pod: ./scripts/restart.sh --build
#
# Options:
#   --with-n8n      Pull the n8n image even if n8n is not installed yet.
#   --with-forgejo  Pull the Forgejo image even if Forgejo is not installed yet.
#   -h, --help      Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
require_podman
with_n8n=0
n8n_installed && with_n8n=1
with_forgejo=0
forgejo_installed && with_forgejo=1
args=()
for a in "$@"; do
  case "$a" in
    --with-n8n) with_n8n=1 ;;
    --with-forgejo) with_forgejo=1 ;;
    *) args+=("$a") ;;
  esac
done
set -- "${args[@]}"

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

if (( with_n8n )); then
  if podman image exists "${IMAGE_N8N}"; then
    log "n8n image ${IMAGE_N8N} already present"
  else
    log "pulling ${IMAGE_N8N}"
    podman pull "${IMAGE_N8N}"
  fi
fi

if (( with_forgejo )); then
  if podman image exists "${IMAGE_FORGEJO}"; then
    log "Forgejo image ${IMAGE_FORGEJO} already present"
  else
    log "pulling ${IMAGE_FORGEJO}"
    podman pull "${IMAGE_FORGEJO}"
  fi
fi
