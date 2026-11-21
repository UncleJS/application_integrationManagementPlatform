#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 Jaco Steyn
# Shared names and helpers for the IMP lifecycle scripts.
# Sourced by every scripts/*.sh; not meant to be run directly.
#
# Everything this repo creates in Podman is prefixed "imp-" and labelled
# io.imp.project=imp so uninstall.sh can find it reliably.

# Resolve the repo root from this file's location, so scripts work from any cwd.
IMP_SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${IMP_SCRIPTS_DIR}/.." && pwd)"
cd "${REPO_DIR}"

PROJECT_NAME="imp"
PROJECT_LABEL_KEY="io.imp.project"
PROJECT_LABEL_VALUE="${PROJECT_NAME}"
PROJECT_LABEL="${PROJECT_LABEL_KEY}=${PROJECT_LABEL_VALUE}"

# ── Pod / containers / units ────────────────────────────────────────────────
POD_NAME="${PROJECT_NAME}-pod"
POD_UNIT="${POD_NAME}-pod.service"           # quadlet names .pod services <name>-pod.service

CTR_MARIADB="${PROJECT_NAME}-mariadb"
CTR_DEV="${PROJECT_NAME}-dev"
CTR_STUB_CRM="${PROJECT_NAME}-stub-crm"
CTR_STUB_BILLING="${PROJECT_NAME}-stub-billing"
PROJECT_CONTAINERS=("${CTR_MARIADB}" "${CTR_DEV}" "${CTR_STUB_CRM}" "${CTR_STUB_BILLING}")

# Start order (stop order is the reverse).
START_UNITS=(
  "${POD_UNIT}"
  "${CTR_MARIADB}.service"
  "${CTR_STUB_CRM}.service"
  "${CTR_STUB_BILLING}.service"
  "${CTR_DEV}.service"
)
STOP_UNITS=(
  "${CTR_DEV}.service"
  "${CTR_STUB_BILLING}.service"
  "${CTR_STUB_CRM}.service"
  "${CTR_MARIADB}.service"
  "${POD_UNIT}"
)
# Volume units that quadlet generates (<name>-volume.service).
VOLUME_UNITS=("${PROJECT_NAME}-mariadb-data-volume.service" "${PROJECT_NAME}-workspace-volume.service")

# ── Images ──────────────────────────────────────────────────────────────────
IMAGE_DEV="localhost/${PROJECT_NAME}-dev:latest"
CONTAINERFILE="${REPO_DIR}/Containerfile"
PROJECT_IMAGES=("${IMAGE_DEV}")
# Third-party images pulled for this repo. Keep in sync with Containerfile / quadlet/.
IMAGE_MARIADB="docker.io/library/mariadb:12.3"
IMAGE_BASE="$(sed -n 's/^ARG UBI_IMAGE=//p' "${CONTAINERFILE}" 2>/dev/null | head -n1)"
BASE_IMAGES=("${IMAGE_MARIADB}")
[[ -n "${IMAGE_BASE}" ]] && BASE_IMAGES+=("${IMAGE_BASE}")

# ── Volumes / networks / secrets ────────────────────────────────────────────
VOL_MARIADB="${PROJECT_NAME}-mariadb-data"
VOL_WORKSPACE="${PROJECT_NAME}-workspace"
# Include systemd- prefixed variants in case a unit ever omits VolumeName=.
PROJECT_VOLUMES=("${VOL_MARIADB}" "${VOL_WORKSPACE}" "systemd-${VOL_MARIADB}" "systemd-${VOL_WORKSPACE}")
PROJECT_NETWORKS=()   # the pod uses the default network; nothing repo-specific
PROJECT_SECRETS=()    # credentials come from the repo-local .env (gitignored)

# ── Ports ───────────────────────────────────────────────────────────────────
WEB_PORT=28600
API_PORT=28601
TEST_API_PORT=28611   # pod-internal only, used by scripts/test.sh
WEB_URL="http://localhost:${WEB_PORT}"
API_URL="http://localhost:${API_PORT}"

# ── Quadlet ─────────────────────────────────────────────────────────────────
QUADLET_SRC="${REPO_DIR}/quadlet"
QUADLET_DST="${HOME}/.config/containers/systemd"
ENV_FILE="${REPO_DIR}/.env"

# Names of the unit files this repo installs (basename only).
quadlet_files() {
  local f
  for f in "${QUADLET_SRC}"/*.pod "${QUADLET_SRC}"/*.container "${QUADLET_SRC}"/*.volume \
           "${QUADLET_SRC}"/*.network "${QUADLET_SRC}"/*.build "${QUADLET_SRC}"/*.image; do
    [[ -e "$f" ]] && basename "$f"
  done
  return 0
}

# ── Helpers ─────────────────────────────────────────────────────────────────
ts() { date '+%Y-%m-%d %H:%M:%S'; }
log()  { printf '[%s] %s\n' "$(ts)" "$*"; }
warn() { printf '[%s] WARN: %s\n' "$(ts)" "$*" >&2; }
die()  { printf '[%s] ERROR: %s\n' "$(ts)" "$*" >&2; exit 1; }

# Print the leading comment block of the calling script as help text.
print_help() {
  local script="${1}"
  awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "${script}"
}

wants_help() {
  local a
  for a in "$@"; do
    [[ "$a" == "-h" || "$a" == "--help" ]] && return 0
  done
  return 1
}

require_podman() {
  command -v podman >/dev/null 2>&1 || die "podman not found in PATH"
}

container_running() {
  [[ "$(podman container inspect -f '{{.State.Running}}' "$1" 2>/dev/null || true)" == "true" ]]
}

require_running() {
  local c
  for c in "$@"; do
    container_running "$c" || die "container '$c' is not running — start the pod first: ./scripts/start.sh"
  done
}

guard_env() {
  [[ -f "${ENV_FILE}" ]] || die "missing ${ENV_FILE} — create it first: cp .env.example .env (then edit the secrets)"
  local stale="${QUADLET_DST}/${PROJECT_NAME}.env"
  [[ ! -f "${stale}" ]] || die "stale host env file detected: ${stale} — remove it; the repo-local .env is the only env file"
}
