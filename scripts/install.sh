#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Install IMP: check prerequisites, build the images (imp-dev and imp-postgres),
# render the repo's Quadlet units into ~/.config/containers/systemd/ and run
# systemctl --user daemon-reload. Does not start anything (use start.sh).
#
# Usage: ./scripts/install.sh [--no-build]
#
# Options:
#   --no-build   Skip the image builds (only (re)install the Quadlet units).
#   -h, --help   Show this help.
#
# Requires the repo-local env files .env (app; cp .env.example .env) and
# .env.postgres (database; cp .env.postgres.example .env.postgres). Quadlet
# units reference them via EnvironmentFile=; @REPO_DIR@ in quadlet/* is replaced with this checkout's path.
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
for img in "${PROJECT_IMAGES[@]}"; do
  podman image exists "${img}" || warn "image ${img} not found — run ./scripts/build.sh before start.sh"
done

# ── Quadlet units ───────────────────────────────────────────────────────────
mkdir -p "${QUADLET_DST}"
# Units an older version of the repo installed but that are gone from quadlet/
# (LEGACY_* in common.sh): stop them and remove the stale unit files.
for u in "${LEGACY_UNITS[@]}"; do
  if systemctl --user is-active --quiet "${u}" 2>/dev/null; then
    log "stopping legacy unit ${u}"
    systemctl --user stop "${u}" >/dev/null 2>&1 || warn "could not stop ${u}"
  fi
  systemctl --user reset-failed "${u}" >/dev/null 2>&1 || true
done
for c in "${LEGACY_CONTAINERS[@]}"; do
  podman rm -f --ignore "${c}" >/dev/null 2>&1 || true
done
for u in "${LEGACY_QUADLET_FILES[@]}"; do
  if [[ -e "${QUADLET_DST}/${u}" ]]; then
    rm -f "${QUADLET_DST}/${u}"
    log "removed legacy unit ${QUADLET_DST}/${u}"
  fi
done
for v in "${LEGACY_VOLUMES[@]}"; do
  if podman volume exists "${v}" 2>/dev/null; then
    log "kept legacy volume ${v} (old MariaDB data; ./scripts/uninstall.sh --purge removes it)"
  fi
done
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
