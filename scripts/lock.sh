#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Regenerate bun.lock without touching the host toolchain: copies package.json,
# bunfig.toml and the current bun.lock into a throwaway container made from the
# imp-dev image, runs `bun install` there, and copies the resulting bun.lock
# back to the repo root (podman cp — no bind mounts). Commit bun.lock afterwards
# and rebuild (./scripts/build.sh) so the image installs with --frozen-lockfile.
#
# Usage: ./scripts/lock.sh [--fresh]
#
# Options:
#   --fresh      Ignore the existing bun.lock and resolve everything anew.
#   -h, --help   Show this help.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
fresh=0
for a in "$@"; do
  case "$a" in
    --fresh) fresh=1 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done
require_podman
podman image exists "${IMAGE_DEV}" || "${IMP_SCRIPTS_DIR}/build.sh"

ctr="${PROJECT_NAME}-lock"
cleanup() { podman rm -f --ignore "${ctr}" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

use_repo_lock=0
if (( ! fresh )) && [[ -f "${REPO_DIR}/bun.lock" ]]; then use_repo_lock=1; fi

# The image's /workspace has a bun.lock from its own build; it is replaced by
# the repo's lock, or removed when there is none / --fresh is given.
podman create --name "${ctr}" --label "${PROJECT_LABEL}" -w /workspace \
  -e "USE_REPO_LOCK=${use_repo_lock}" "${IMAGE_DEV}" \
  bash -c 'set -e; [ "${USE_REPO_LOCK}" = 1 ] || rm -f bun.lock; bun install --no-progress' >/dev/null

podman cp "${REPO_DIR}/package.json" "${ctr}:/workspace/package.json"
podman cp "${REPO_DIR}/bunfig.toml" "${ctr}:/workspace/bunfig.toml"
if (( use_repo_lock )); then
  podman cp "${REPO_DIR}/bun.lock" "${ctr}:/workspace/bun.lock"
fi

log "running bun install in throwaway container ${ctr}"
podman start -a "${ctr}"
podman cp "${ctr}:/workspace/bun.lock" "${REPO_DIR}/bun.lock"
log "wrote ${REPO_DIR}/bun.lock — review and commit it, then ./scripts/build.sh"
