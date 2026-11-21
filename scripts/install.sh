#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Install IMP: check prerequisites, build the image, pull the MariaDB image,
# render the repo's Quadlet units into ~/.config/containers/systemd/ and run
# systemctl --user daemon-reload. Does not start anything (use start.sh).
#
# Usage: ./scripts/install.sh [--no-build]
#
# Options:
#   --no-build   Skip the image build (only (re)install the Quadlet units).
#   -h, --help   Show this help.
#
# Requires a repo-local .env (cp .env.example .env). Quadlet units reference it
# via EnvironmentFile=; @REPO_DIR@ in quadlet/* is replaced with this checkout's path.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
do_build=1
for a in "$@"; do
  case "$a" in
    --no-build) do_build=0 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done

# ── Prerequisites ───────────────────────────────────────────────────────────
require_podman
[[ "$(podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null || true)" == "true" ]] \
  || die "podman is not running rootless — IMP only supports rootless podman (never sudo)"
systemctl --user show-environment >/dev/null 2>&1 \
  || die "no systemd user session available (systemctl --user failed); log in normally or enable lingering for your user"
guard_env
case "${REPO_DIR}" in
  *[[:space:]]*|*'|'*) die "repo path '${REPO_DIR}' contains whitespace or '|'; move the checkout to a simpler path" ;;
esac

# ── Images ──────────────────────────────────────────────────────────────────
if (( do_build )); then
  "${IMP_SCRIPTS_DIR}/build.sh"
fi
if ! podman image exists "${IMAGE_MARIADB}"; then
  log "pulling ${IMAGE_MARIADB}"
  podman pull "${IMAGE_MARIADB}"
fi

# ── Quadlet units ───────────────────────────────────────────────────────────
mkdir -p "${QUADLET_DST}"
mapfile -t units < <(quadlet_files)
(( ${#units[@]} > 0 )) || die "no Quadlet units found in ${QUADLET_SRC}"
for u in "${units[@]}"; do
  tmp="${QUADLET_DST}/.${u}.tmp"
  sed "s|@REPO_DIR@|${REPO_DIR}|g" "${QUADLET_SRC}/${u}" > "${tmp}"
  mv -f "${tmp}" "${QUADLET_DST}/${u}"
  log "installed ${QUADLET_DST}/${u}"
done
systemctl --user daemon-reload
log "systemd user daemon reloaded"
log "install complete — start with: ./scripts/start.sh"
