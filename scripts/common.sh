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
CTR_N8N="${PROJECT_NAME}-n8n"                # optional (install.sh --with-n8n)
CTR_FORGEJO="${PROJECT_NAME}-forgejo"        # optional (install.sh --with-forgejo)
PROJECT_CONTAINERS=("${CTR_POSTGRES}" "${CTR_DEV}" "${CTR_N8N}" "${CTR_FORGEJO}")

# Start order (stop order is the reverse). imp-n8n and imp-forgejo are appended
# further down only when their units are installed (see n8n_installed and
# forgejo_installed).
START_UNITS=(
  "${POD_UNIT}"
  "${CTR_POSTGRES}.service"
  "${CTR_DEV}.service"
)
# Always lists imp-n8n and imp-forgejo: stop.sh skips units that are not active.
STOP_UNITS=(
  "${CTR_N8N}.service"
  "${CTR_FORGEJO}.service"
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
VOLUME_UNITS=("${PROJECT_NAME}-postgres-data-volume.service" "${PROJECT_NAME}-workspace-volume.service"
              "${PROJECT_NAME}-n8n-data-volume.service" "${PROJECT_NAME}-forgejo-data-volume.service")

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
# Optional n8n: pinned exact version, read from its Quadlet unit (single source
# of truth). Pulled only when n8n is installed/requested; uninstall.sh removes
# it unless another container still uses it.
IMAGE_N8N="$(sed -n 's|^Image=||p' "${REPO_DIR}/quadlet/${CTR_N8N}.container" 2>/dev/null | head -n1)"
IMAGE_N8N="${IMAGE_N8N:-docker.io/n8nio/n8n:2.46.5}"
BASE_IMAGES+=("${IMAGE_N8N}")
# Optional Forgejo: same pattern (pinned exact version, read from its unit).
IMAGE_FORGEJO="$(sed -n 's|^Image=||p' "${REPO_DIR}/quadlet/${CTR_FORGEJO}.container" 2>/dev/null | head -n1)"
IMAGE_FORGEJO="${IMAGE_FORGEJO:-codeberg.org/forgejo/forgejo:15.0.12-rootless}"
BASE_IMAGES+=("${IMAGE_FORGEJO}")

# ── Volumes / networks / secrets ────────────────────────────────────────────
VOL_POSTGRES="${PROJECT_NAME}-postgres-data"
VOL_WORKSPACE="${PROJECT_NAME}-workspace"
VOL_N8N="${PROJECT_NAME}-n8n-data"   # optional n8n (removed only with --purge)
VOL_FORGEJO="${PROJECT_NAME}-forgejo-data"   # optional Forgejo (removed only with --purge)
# Include systemd- prefixed variants in case a unit ever omits VolumeName=.
PROJECT_VOLUMES=("${VOL_POSTGRES}" "${VOL_WORKSPACE}" "${VOL_N8N}" "${VOL_FORGEJO}"
                 "systemd-${VOL_POSTGRES}" "systemd-${VOL_WORKSPACE}" "systemd-${VOL_N8N}"
                 "systemd-${VOL_FORGEJO}")
PROJECT_NETWORKS=()   # the pod uses the default network; nothing repo-specific
PROJECT_SECRETS=()    # credentials come from the repo-local .env (gitignored)

# ── Ports ───────────────────────────────────────────────────────────────────
WEB_PORT=28600
API_PORT=28601
TEST_API_PORT=28611   # pod-internal only, used by scripts/test.sh
N8N_PORT=28604        # optional n8n, published on 127.0.0.1 only
FORGEJO_PORT=28605    # optional Forgejo, published on 127.0.0.1 only
WEB_URL="http://localhost:${WEB_PORT}"
API_URL="http://localhost:${API_PORT}"
N8N_URL="http://127.0.0.1:${N8N_PORT}"
N8N_SECRET_NAME="IMP_SECRET_N8N_DEV"   # .env key of the bundled n8n's API key (n8n-admin.sh)
# Same URL from the host and from inside the pod (imp-dev); Forgejo's own
# ROOT_URL is http://localhost:28605/ (quadlet/imp-forgejo.container).
FORGEJO_URL="http://127.0.0.1:${FORGEJO_PORT}"

# ── Quadlet ─────────────────────────────────────────────────────────────────
QUADLET_SRC="${REPO_DIR}/quadlet"
QUADLET_DST="${HOME}/.config/containers/systemd"
ENV_FILE="${REPO_DIR}/.env"                     # imp-dev (app)
ENV_FILE_POSTGRES="${REPO_DIR}/.env.postgres"   # imp-postgres only
ENV_FILE_N8N="${REPO_DIR}/.env.n8n"             # optional imp-n8n only
ENV_FILE_FORGEJO="${REPO_DIR}/.env.forgejo"     # optional imp-forgejo only

# Optional n8n units (paths relative to quadlet/ and to QUADLET_DST). They are
# installed only by install.sh --with-n8n, so quadlet_files leaves them out.
# The pod drop-in adds PublishPort=127.0.0.1:28604 to imp-pod.pod.
POD_DROPIN_DIR="${POD_NAME}.pod.d"   # shared by the n8n and Forgejo drop-ins
N8N_DROPIN_DIR="${POD_DROPIN_DIR}"
N8N_QUADLET_FILES=("${CTR_N8N}.container" "${VOL_N8N}.volume" "${N8N_DROPIN_DIR}/50-${CTR_N8N}.conf")
# Optional Forgejo units, installed only by install.sh --with-forgejo. The pod
# drop-in adds PublishPort=127.0.0.1:28605 to imp-pod.pod.
FORGEJO_QUADLET_FILES=("${CTR_FORGEJO}.container" "${VOL_FORGEJO}.volume"
                       "${POD_DROPIN_DIR}/60-${CTR_FORGEJO}.conf")

# Names of the core unit files this repo always installs (basename only).
quadlet_files() {
  local f b n skip
  for f in "${QUADLET_SRC}"/*.pod "${QUADLET_SRC}"/*.container "${QUADLET_SRC}"/*.volume \
           "${QUADLET_SRC}"/*.network "${QUADLET_SRC}"/*.build "${QUADLET_SRC}"/*.image; do
    [[ -e "$f" ]] || continue
    b="$(basename "$f")"; skip=0
    for n in "${N8N_QUADLET_FILES[@]}" "${FORGEJO_QUADLET_FILES[@]}"; do [[ "$b" == "$n" ]] && skip=1; done
    (( skip )) || echo "$b"
  done
  return 0
}

# n8n counts as enabled when its container unit is installed.
n8n_installed() { [[ -f "${QUADLET_DST}/${CTR_N8N}.container" ]]; }
if n8n_installed; then
  START_UNITS+=("${CTR_N8N}.service")
fi

# Forgejo counts as enabled when its container unit is installed.
forgejo_installed() { [[ -f "${QUADLET_DST}/${CTR_FORGEJO}.container" ]]; }
if forgejo_installed; then
  START_UNITS+=("${CTR_FORGEJO}.service")
fi

# Is the given port published on the running pod? (Pod ports change only when
# the pod is recreated, i.e. after restart.sh.)
pod_publishes_port() {
  podman pod inspect "${POD_NAME}" --format '{{json .InfraConfig.PortBindings}}' 2>/dev/null \
    | grep -q "\"$1/tcp\""
}
pod_publishes_n8n() { pod_publishes_port "${N8N_PORT}"; }
pod_publishes_forgejo() { pod_publishes_port "${FORGEJO_PORT}"; }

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

# Remove a pod or container (kind: pod|container) and tolerate it vanishing
# concurrently, e.g. the Quadlet pod service's ExecStopPost removing the pod
# while we run: "no such pod/container" errors count as success. Retries a few
# times, then succeeds only if the object is really gone. Never fatal itself.
rm_gone() {
  local kind="$1" name="$2" _
  for _ in 1 2 3; do
    podman "${kind}" exists "${name}" >/dev/null 2>&1 || return 0
    podman "${kind}" rm -f --ignore "${name}" >/dev/null 2>&1 && return 0
    sleep 1
  done
  podman "${kind}" exists "${name}" >/dev/null 2>&1 || return 0
  warn "could not remove ${kind} ${name}"
  return 1
}

# Wait (bounded, default 30 s) until none of the given systemd user units is
# active/deactivating, so asynchronous ExecStopPost cleanup has finished.
wait_units_inactive() {
  local timeout="${WAIT_TIMEOUT:-30}" waited=0 u busy
  while :; do
    busy=0
    for u in "$@"; do
      case "$(systemctl --user is-active "${u}" 2>/dev/null || true)" in
        active|activating|deactivating|reloading) busy=1 ;;
      esac
    done
    (( busy )) || return 0
    (( waited < timeout )) || { warn "units still busy after ${timeout}s"; return 1; }
    sleep 1; waited=$((waited + 1))
  done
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

# Set KEY in an env file to the value of the NEW_VALUE environment variable
# (so the value never appears on a command line): every existing KEY= line is
# replaced by one line, or the line is appended. Written to a temp file next to
# it (mode 0600) and moved into place.
env_set_line() {
  local file="$1" key="$2" tmp
  [[ -n "${NEW_VALUE:-}" ]] || die "env_set_line: NEW_VALUE is empty"
  tmp="$(mktemp "${file}.XXXXXX")"
  chmod 600 "${tmp}"
  KEY="${key}" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["NEW_VALUE"]; done = 0 }
    $0 ~ "^[[:space:]]*" k "=" { if (!done) { print k "=" v; done = 1 } next }
    { print }
    END { if (!done) print k "=" v }
  ' "${file}" > "${tmp}" || { rm -f "${tmp}"; die "could not update ${file}"; }
  mv -f "${tmp}" "${file}"
}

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
  # n8n secrets stay in .env.n8n.
  for k in N8N_ENCRYPTION_KEY DB_POSTGRESDB_PASSWORD; do
    ! env_has "${ENV_FILE}" "$k" || die "${ENV_FILE} contains $k — n8n secrets belong in ${ENV_FILE_N8N} only"
    ! env_has "${ENV_FILE_POSTGRES}" "$k" || die "${ENV_FILE_POSTGRES} contains $k — n8n secrets belong in ${ENV_FILE_N8N} only"
  done
  # Forgejo secrets stay in .env.forgejo.
  for k in FORGEJO__database__PASSWD FORGEJO__security__SECRET_KEY FORGEJO__security__INTERNAL_TOKEN FORGEJO_ADMIN_PASSWORD; do
    ! env_has "${ENV_FILE}" "$k" || die "${ENV_FILE} contains $k — Forgejo secrets belong in ${ENV_FILE_FORGEJO} only"
    ! env_has "${ENV_FILE_POSTGRES}" "$k" || die "${ENV_FILE_POSTGRES} contains $k — Forgejo secrets belong in ${ENV_FILE_FORGEJO} only"
  done
}

# Checks for the optional n8n env file (only when n8n is installed/requested).
guard_env_n8n() {
  [[ -f "${ENV_FILE_N8N}" ]] || die "missing ${ENV_FILE_N8N} — create it first: cp .env.n8n.example .env.n8n (then edit the secrets)"
  local k
  for k in POSTGRES_PASSWORD IMP_DB_PASSWORD IMP_SESSION_SECRET IMP_BOOTSTRAP_ADMIN_PASSWORD; do
    ! env_has "${ENV_FILE_N8N}" "$k" || die "${ENV_FILE_N8N} contains $k — n8n must not see IMP or PostgreSQL superuser secrets"
  done
  ! env_has "${ENV_FILE}" IMP_N8N_OWNER_PASSWORD \
    || die "${ENV_FILE} contains IMP_N8N_OWNER_PASSWORD — the n8n owner password belongs in ${ENV_FILE_N8N} only"
  for k in N8N_ENCRYPTION_KEY DB_POSTGRESDB_DATABASE DB_POSTGRESDB_USER DB_POSTGRESDB_PASSWORD; do
    [[ -n "$(env_get "${ENV_FILE_N8N}" "$k")" ]] || die "$k is empty in ${ENV_FILE_N8N}"
  done
  local key
  key="$(env_get "${ENV_FILE_N8N}" N8N_ENCRYPTION_KEY)"
  (( ${#key} >= 32 )) || die "N8N_ENCRYPTION_KEY in ${ENV_FILE_N8N} must be at least 32 characters"
  local db user
  db="$(env_get "${ENV_FILE_N8N}" DB_POSTGRESDB_DATABASE)"
  user="$(env_get "${ENV_FILE_N8N}" DB_POSTGRESDB_USER)"
  [[ "${db}" != "$(env_get "${ENV_FILE}" IMP_DB_NAME)" && "${user}" != "$(env_get "${ENV_FILE}" IMP_DB_USER)" ]] \
    || die "DB_POSTGRESDB_DATABASE/USER in ${ENV_FILE_N8N} must differ from IMP_DB_NAME/IMP_DB_USER"
  [[ "${user}" != "postgres" ]] || die "DB_POSTGRESDB_USER in ${ENV_FILE_N8N} must not be the postgres superuser"
  if grep -q '^[^#]*change-me' "${ENV_FILE_N8N}"; then
    warn "${ENV_FILE_N8N} still contains change-me placeholder values"
  fi
  return 0
}

# Create .env.forgejo from .env.forgejo.example when it is missing, replacing
# every "change-me" value with a fresh random hex string (install.sh
# --with-forgejo). An existing file is never touched. The file is created with
# mode 0600; values are never printed.
ensure_env_forgejo() {
  [[ -f "${ENV_FILE_FORGEJO}" ]] && return 0
  local example="${REPO_DIR}/.env.forgejo.example" tmp line key val
  [[ -f "${example}" ]] || die "missing ${example}"
  tmp="$(mktemp "${ENV_FILE_FORGEJO}.XXXXXX")"
  chmod 600 "${tmp}"
  while IFS= read -r line || [[ -n "${line}" ]]; do
    if [[ "${line}" =~ ^([A-Za-z_][A-Za-z0-9_]*)=change-me ]]; then
      key="${BASH_REMATCH[1]}"
      val="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
      [[ ${#val} -eq 64 ]] || { rm -f "${tmp}"; die "could not generate a random value for ${key}"; }
      line="${key}=${val}"
    fi
    printf '%s\n' "${line}" >> "${tmp}"
  done < "${example}"
  mv -f "${tmp}" "${ENV_FILE_FORGEJO}"
  log "created ${ENV_FILE_FORGEJO} from .env.forgejo.example with random secrets (back it up; keep FORGEJO__security__SECRET_KEY stable)"
}

# Checks for the optional Forgejo env file (only when Forgejo is
# installed/requested).
guard_env_forgejo() {
  [[ -f "${ENV_FILE_FORGEJO}" ]] || die "missing ${ENV_FILE_FORGEJO} — run ./scripts/install.sh --with-forgejo (creates it) or: cp .env.forgejo.example .env.forgejo (then edit the secrets)"
  local k
  for k in POSTGRES_PASSWORD IMP_DB_PASSWORD IMP_SESSION_SECRET IMP_BOOTSTRAP_ADMIN_PASSWORD \
           N8N_ENCRYPTION_KEY DB_POSTGRESDB_PASSWORD; do
    ! env_has "${ENV_FILE_FORGEJO}" "$k" || die "${ENV_FILE_FORGEJO} contains $k — Forgejo must not see IMP, n8n or PostgreSQL superuser secrets"
  done
  for k in FORGEJO__database__NAME FORGEJO__database__USER FORGEJO__database__PASSWD \
           FORGEJO__security__SECRET_KEY FORGEJO__security__INTERNAL_TOKEN; do
    [[ -n "$(env_get "${ENV_FILE_FORGEJO}" "$k")" ]] || die "$k is empty in ${ENV_FILE_FORGEJO}"
  done
  local v
  for k in FORGEJO__security__SECRET_KEY FORGEJO__security__INTERNAL_TOKEN; do
    v="$(env_get "${ENV_FILE_FORGEJO}" "$k")"
    (( ${#v} >= 32 )) || die "$k in ${ENV_FILE_FORGEJO} must be at least 32 characters"
  done
  local db user re='^[a-z_][a-z0-9_]{0,62}$'
  db="$(env_get "${ENV_FILE_FORGEJO}" FORGEJO__database__NAME)"
  user="$(env_get "${ENV_FILE_FORGEJO}" FORGEJO__database__USER)"
  [[ "${db}" =~ ${re} && "${user}" =~ ${re} ]] \
    || die "FORGEJO__database__NAME/USER in ${ENV_FILE_FORGEJO} must be lower-case identifiers ([a-z_][a-z0-9_]*)"
  [[ "${db}" != "$(env_get "${ENV_FILE}" IMP_DB_NAME)" && "${user}" != "$(env_get "${ENV_FILE}" IMP_DB_USER)" ]] \
    || die "FORGEJO__database__NAME/USER in ${ENV_FILE_FORGEJO} must differ from IMP_DB_NAME/IMP_DB_USER"
  [[ "${user}" != "postgres" && "${db}" != "postgres" ]] \
    || die "FORGEJO__database__NAME/USER in ${ENV_FILE_FORGEJO} must not be the postgres superuser or database"
  if [[ -f "${ENV_FILE_N8N}" ]]; then
    [[ "${db}" != "$(env_get "${ENV_FILE_N8N}" DB_POSTGRESDB_DATABASE)" \
       && "${user}" != "$(env_get "${ENV_FILE_N8N}" DB_POSTGRESDB_USER)" ]] \
      || die "FORGEJO__database__NAME/USER in ${ENV_FILE_FORGEJO} must differ from the n8n database/role in ${ENV_FILE_N8N}"
  fi
  if grep -q '^[^#]*change-me' "${ENV_FILE_FORGEJO}"; then
    warn "${ENV_FILE_FORGEJO} still contains change-me placeholder values"
  fi
  return 0
}
