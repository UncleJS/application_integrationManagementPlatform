#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Install IMP: check prerequisites, build the images (imp-dev and imp-postgres),
# render the repo's Quadlet units into ~/.config/containers/systemd/ and run
# systemctl --user daemon-reload. Does not start anything (use start.sh).
#
# Usage: ./scripts/install.sh [--no-build] [--with-n8n | --without-n8n]
#                             [--with-forgejo | --without-forgejo]
#
# Options:
#   --no-build      Skip the image builds (only (re)install the Quadlet units).
#   --with-n8n      Also install the optional bundled n8n (imp-n8n container,
#                   imp-n8n-data volume, pod drop-in publishing 127.0.0.1:28604).
#                   Needs .env.n8n (cp .env.n8n.example .env.n8n).
#   --without-n8n   Remove an installed n8n's units (stops imp-n8n). Its data
#                   (imp-n8n-data volume, n8n database) is kept.
#   --with-forgejo  Also install the optional bundled Forgejo Git host
#                   (imp-forgejo container, imp-forgejo-data volume, pod
#                   drop-in publishing 127.0.0.1:28605). Creates .env.forgejo
#                   from .env.forgejo.example with random secrets if missing.
#   --without-forgejo  Remove an installed Forgejo's units (stops imp-forgejo).
#                   Its data (imp-forgejo-data volume, forgejo database) is kept.
#   -h, --help      Show this help.
#
# The n8n and Forgejo flags are independent and can be combined. Without a
# flag for a service, an already-installed one stays installed (its units are
# refreshed); a host without it stays without it. Enabling or disabling either
# changes the pod's published ports, so run ./scripts/restart.sh afterwards.
#
# Requires the repo-local env files .env (app; cp .env.example .env) and
# .env.postgres (database; cp .env.postgres.example .env.postgres). Quadlet
# units reference them via EnvironmentFile=; @REPO_DIR@ in quadlet/* is replaced with this checkout's path.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
do_build=1
n8n_flag=""
forgejo_flag=""
for a in "$@"; do
  case "$a" in
    --no-build) do_build=0 ;;
    --with-n8n|--without-n8n)
      [[ -z "${n8n_flag}" || "${n8n_flag}" == "$a" ]] || die "--with-n8n and --without-n8n are mutually exclusive"
      n8n_flag="$a" ;;
    --with-forgejo|--without-forgejo)
      [[ -z "${forgejo_flag}" || "${forgejo_flag}" == "$a" ]] || die "--with-forgejo and --without-forgejo are mutually exclusive"
      forgejo_flag="$a" ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done
n8n_was_installed=0
n8n_installed && n8n_was_installed=1
case "${n8n_flag}" in
  --with-n8n) want_n8n=1 ;;
  --without-n8n) want_n8n=0 ;;
  *) want_n8n="${n8n_was_installed}" ;;
esac
forgejo_was_installed=0
forgejo_installed && forgejo_was_installed=1
case "${forgejo_flag}" in
  --with-forgejo) want_forgejo=1 ;;
  --without-forgejo) want_forgejo=0 ;;
  *) want_forgejo="${forgejo_was_installed}" ;;
esac

# ── Prerequisites ───────────────────────────────────────────────────────────
require_podman
[[ "$(podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null || true)" == "true" ]] \
  || die "podman is not running rootless — IMP only supports rootless podman (never sudo)"
systemctl --user show-environment >/dev/null 2>&1 \
  || die "no systemd user session available (systemctl --user failed); log in normally or enable lingering for your user"
guard_env
(( want_n8n )) && guard_env_n8n
if (( want_forgejo )); then
  ensure_env_forgejo
  guard_env_forgejo
fi
case "${REPO_DIR}" in
  *[[:space:]]*|*'|'*) die "repo path '${REPO_DIR}' contains whitespace or '|'; move the checkout to a simpler path" ;;
esac

# ── Images ──────────────────────────────────────────────────────────────────
if (( do_build )); then
  build_args=()
  (( want_n8n )) && build_args+=(--with-n8n)
  (( want_forgejo )) && build_args+=(--with-forgejo)
  "${IMP_SCRIPTS_DIR}/build.sh" "${build_args[@]}"
fi
for img in "${PROJECT_IMAGES[@]}"; do
  podman image exists "${img}" || warn "image ${img} not found — run ./scripts/build.sh before start.sh"
done
if (( want_n8n )); then
  podman image exists "${IMAGE_N8N}" || warn "image ${IMAGE_N8N} not found — run ./scripts/build.sh --with-n8n before start.sh"
fi
if (( want_forgejo )); then
  podman image exists "${IMAGE_FORGEJO}" || warn "image ${IMAGE_FORGEJO} not found — run ./scripts/build.sh --with-forgejo before start.sh"
fi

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

# ── Optional n8n units ──────────────────────────────────────────────────────
if (( want_n8n )); then
  mkdir -p "${QUADLET_DST}/${N8N_DROPIN_DIR}"
  for u in "${N8N_QUADLET_FILES[@]}"; do
    tmp="${QUADLET_DST}/.${u//\//_}.tmp"
    sed "s|@REPO_DIR@|${REPO_DIR}|g" "${QUADLET_SRC}/${u}" > "${tmp}"
    mv -f "${tmp}" "${QUADLET_DST}/${u}"
    log "installed ${QUADLET_DST}/${u}"
  done
  (( n8n_was_installed )) && [[ -z "${n8n_flag}" ]] \
    && log "n8n stays installed (remove it with: ./scripts/install.sh --without-n8n)"
elif (( n8n_was_installed )); then
  if systemctl --user is-active --quiet "${CTR_N8N}.service" 2>/dev/null; then
    log "stopping ${CTR_N8N}.service"
    systemctl --user stop "${CTR_N8N}.service" || warn "could not stop ${CTR_N8N}.service"
  fi
  systemctl --user reset-failed "${CTR_N8N}.service" >/dev/null 2>&1 || true
  for u in "${N8N_QUADLET_FILES[@]}"; do
    rm -f "${QUADLET_DST}/${u}"
    log "removed ${QUADLET_DST}/${u}"
  done
  rmdir "${QUADLET_DST}/${N8N_DROPIN_DIR}" 2>/dev/null || true
  log "n8n removed; kept its data (volume ${VOL_N8N}, n8n database on ${CTR_POSTGRES}; ./scripts/uninstall.sh --purge deletes it)"
fi

# ── Optional Forgejo units ──────────────────────────────────────────────────
if (( want_forgejo )); then
  mkdir -p "${QUADLET_DST}/${POD_DROPIN_DIR}"
  for u in "${FORGEJO_QUADLET_FILES[@]}"; do
    tmp="${QUADLET_DST}/.${u//\//_}.tmp"
    sed "s|@REPO_DIR@|${REPO_DIR}|g" "${QUADLET_SRC}/${u}" > "${tmp}"
    mv -f "${tmp}" "${QUADLET_DST}/${u}"
    log "installed ${QUADLET_DST}/${u}"
  done
  (( forgejo_was_installed )) && [[ -z "${forgejo_flag}" ]] \
    && log "Forgejo stays installed (remove it with: ./scripts/install.sh --without-forgejo)"
elif (( forgejo_was_installed )); then
  if systemctl --user is-active --quiet "${CTR_FORGEJO}.service" 2>/dev/null; then
    log "stopping ${CTR_FORGEJO}.service"
    systemctl --user stop "${CTR_FORGEJO}.service" || warn "could not stop ${CTR_FORGEJO}.service"
  fi
  systemctl --user reset-failed "${CTR_FORGEJO}.service" >/dev/null 2>&1 || true
  for u in "${FORGEJO_QUADLET_FILES[@]}"; do
    rm -f "${QUADLET_DST}/${u}"
    log "removed ${QUADLET_DST}/${u}"
  done
  rmdir "${QUADLET_DST}/${POD_DROPIN_DIR}" 2>/dev/null || true
  log "Forgejo removed; kept its data (volume ${VOL_FORGEJO}, forgejo database on ${CTR_POSTGRES}; ./scripts/uninstall.sh --purge deletes it)"
fi

systemctl --user daemon-reload
log "systemd user daemon reloaded"
if systemctl --user is-active --quiet "${POD_UNIT}" 2>/dev/null; then
  pod_n8n=0
  pod_publishes_n8n && pod_n8n=1
  pod_forgejo=0
  pod_publishes_forgejo && pod_forgejo=1
  if (( pod_n8n != want_n8n || pod_forgejo != want_forgejo )); then
    log "the running pod's ports do not match the n8n/Forgejo settings yet — apply with: ./scripts/restart.sh"
  elif (( (want_n8n && ! n8n_was_installed) || (want_forgejo && ! forgejo_was_installed) )); then
    log "apply with: ./scripts/restart.sh"
  fi
  log "install complete — the pod is running; ./scripts/restart.sh picks up rebuilt images and changed units"
else
  log "install complete — start with: ./scripts/start.sh"
fi
if (( want_forgejo && ! forgejo_was_installed )); then
  log "after the pod is up, create the Forgejo admin with: ./scripts/forgejo-admin.sh"
fi
if (( want_n8n && ! n8n_was_installed )); then
  log "after the pod is up, wire n8n into IMP (owner, API key, execution target) with: ./scripts/n8n-admin.sh"
fi
