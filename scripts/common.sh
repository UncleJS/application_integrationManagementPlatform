#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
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

CTR_POSTGRES="${PROJECT_NAME}-postgres"
CTR_DEV="${PROJECT_NAME}-dev"
PROJECT_CONTAINERS=("${CTR_POSTGRES}" "${CTR_DEV}")

# Start order (stop order is the reverse).
START_UNITS=(
  "${POD_UNIT}"
  "${CTR_POSTGRES}.service"
  "${CTR_DEV}.service"
)
STOP_UNITS=(
  "${CTR_DEV}.service"
  "${CTR_POSTGRES}.service"
  "${POD_UNIT}"
)
# Legacy containers / units / Quadlet files that older versions of this repo
# installed and that no longer exist in quadlet/. install.sh removes the stale
# unit files; uninstall.sh stops, removes and checks for them too, so hosts that
# installed an older version still end up clean. Append to these lists whenever
# a unit is dropped from quadlet/.
LEGACY_CONTAINERS=("${PROJECT_NAME}-stub-crm" "${PROJECT_NAME}-stub-billing" "${PROJECT_NAME}-mariadb")
LEGACY_UNITS=("${PROJECT_NAME}-stub-crm.service" "${PROJECT_NAME}-stub-billing.service"
              "${PROJECT_NAME}-mariadb.service" "${PROJECT_NAME}-mariadb-data-volume.service")
LEGACY_QUADLET_FILES=("${PROJECT_NAME}-stub-crm.container" "${PROJECT_NAME}-stub-billing.container"
                      "${PROJECT_NAME}-mariadb.container" "${PROJECT_NAME}-mariadb-data.volume")
# Volumes (removed only with uninstall.sh --purge) and third-party images
# (removed unless another container still uses them) of older versions.
LEGACY_VOLUMES=("${PROJECT_NAME}-mariadb-data" "systemd-${PROJECT_NAME}-mariadb-data")
LEGACY_IMAGES=("docker.io/library/mariadb:12.3" docker.io/library/postgres:18)

# Volume units that quadlet generates (<name>-volume.service).
VOLUME_UNITS=("${PROJECT_NAME}-postgres-data-volume.service" "${PROJECT_NAME}-workspace-volume.service")

# ── Images ──────────────────────────────────────────────────────────────────
IMAGE_DEV="localhost/${PROJECT_NAME}-dev:latest"
CONTAINERFILE="${REPO_DIR}/Containerfile"
IMAGE_POSTGRES="localhost/${PROJECT_NAME}-postgres:latest"
CONTAINERFILE_POSTGRES="${REPO_DIR}/db/Containerfile"
PROJECT_IMAGES=("${IMAGE_DEV}" "${IMAGE_POSTGRES}")
# Third-party images pulled for this repo. Keep in sync with the Containerfiles.
IMAGE_POSTGRES_BASE="$(sed -n 's|^FROM ||p' "${CONTAINERFILE_POSTGRES}" 2>/dev/null | head -n1)"
IMAGE_POSTGRES_BASE="${IMAGE_POSTGRES_BASE:-docker.io/library/postgres:18.7}"
IMAGE_BASE="$(sed -n 's/^ARG UBI_IMAGE=//p' "${CONTAINERFILE}" 2>/dev/null | head -n1)"
BASE_IMAGES=("${IMAGE_POSTGRES_BASE}")
[[ -n "${IMAGE_BASE}" ]] && BASE_IMAGES+=("${IMAGE_BASE}")

# ── Volumes / networks / secrets ────────────────────────────────────────────
VOL_POSTGRES="${PROJECT_NAME}-postgres-data"
VOL_WORKSPACE="${PROJECT_NAME}-workspace"
# Include systemd- prefixed variants in case a unit ever omits VolumeName=.
PROJECT_VOLUMES=("${VOL_POSTGRES}" "${VOL_WORKSPACE}" "systemd-${VOL_POSTGRES}" "systemd-${VOL_WORKSPACE}")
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
ENV_FILE="${REPO_DIR}/.env"                     # imp-dev (app)
ENV_FILE_POSTGRES="${REPO_DIR}/.env.postgres"   # imp-postgres only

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
ts() { date -u '+%Y-%m-%d %H:%M:%S'; }  # UTC, like the backend logs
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

# Read KEY from an env file (last assignment wins; surrounding quotes stripped).
env_get() {
  local v
  v="$(sed -n "s/^[[:space:]]*$2=//p" "$1" | tail -n1)"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  printf '%s' "$v"
}
env_has() { grep -q "^[[:space:]]*$2=" "$1"; }

guard_env() {
  [[ -f "${ENV_FILE}" ]] || die "missing ${ENV_FILE} — create it first: cp .env.example .env (then edit the secrets)"
  [[ -f "${ENV_FILE_POSTGRES}" ]] || die "missing ${ENV_FILE_POSTGRES} — create it first: cp .env.postgres.example .env.postgres (then edit the secrets)"
  local stale="${QUADLET_DST}/${PROJECT_NAME}.env"
  [[ ! -f "${stale}" ]] || die "stale host env file detected: ${stale} — remove it; only the repo-local .env and .env.postgres are used"
  # Each container gets only its own secrets.
  ! env_has "${ENV_FILE}" POSTGRES_PASSWORD \
    || die "${ENV_FILE} contains POSTGRES_PASSWORD — move it to ${ENV_FILE_POSTGRES}; the app must not see the superuser password"
  local k
  for k in IMP_SESSION_SECRET IMP_BOOTSTRAP_ADMIN_PASSWORD; do
    ! env_has "${ENV_FILE_POSTGRES}" "$k" || die "${ENV_FILE_POSTGRES} contains $k — app secrets belong in ${ENV_FILE} only"
  done
  # The app role must be the same in both files (values are compared, never printed).
  for k in IMP_DB_NAME IMP_DB_USER IMP_DB_PASSWORD; do
    [[ "$(env_get "${ENV_FILE}" "$k")" == "$(env_get "${ENV_FILE_POSTGRES}" "$k")" ]] \
      || die "$k differs between ${ENV_FILE} and ${ENV_FILE_POSTGRES} — set the same value in both"
  done
}
