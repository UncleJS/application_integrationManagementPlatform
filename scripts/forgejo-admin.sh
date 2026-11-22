#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Create the admin account of the optional bundled Forgejo (imp-forgejo) from
# FORGEJO_ADMIN_USER / FORGEJO_ADMIN_PASSWORD / FORGEJO_ADMIN_EMAIL in
# .env.forgejo, then print the URL and how to make an access token for IMP.
# Idempotent: an existing account is left as it is (see --reset-password).
#
# Usage: ./scripts/forgejo-admin.sh [--reset-password]
#
# Options:
#   --reset-password  If the account already exists, set its password to
#                     FORGEJO_ADMIN_PASSWORD from .env.forgejo again.
#   -h, --help        Show this help.
#
# Needs a running imp-forgejo (./scripts/install.sh --with-forgejo, then
# ./scripts/restart.sh). The password travels to the container in an
# environment variable (podman exec -e NAME, value never on this script's
# command line); the Forgejo CLI only accepts it as a flag, so it is visible in
# the process list for the moment the CLI runs.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
reset_pw=0
for a in "$@"; do
  case "$a" in
    --reset-password) reset_pw=1 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done
require_podman
forgejo_installed || die "Forgejo is not installed — run ./scripts/install.sh --with-forgejo and ./scripts/restart.sh"
guard_env_forgejo
require_running "${CTR_FORGEJO}"

FORGEJO_ADMIN_USER="$(env_get "${ENV_FILE_FORGEJO}" FORGEJO_ADMIN_USER)"
FORGEJO_ADMIN_PASSWORD="$(env_get "${ENV_FILE_FORGEJO}" FORGEJO_ADMIN_PASSWORD)"
FORGEJO_ADMIN_EMAIL="$(env_get "${ENV_FILE_FORGEJO}" FORGEJO_ADMIN_EMAIL)"
[[ -n "${FORGEJO_ADMIN_USER}" && -n "${FORGEJO_ADMIN_PASSWORD}" && -n "${FORGEJO_ADMIN_EMAIL}" ]] \
  || die "set FORGEJO_ADMIN_USER, FORGEJO_ADMIN_PASSWORD and FORGEJO_ADMIN_EMAIL in ${ENV_FILE_FORGEJO}"
[[ "${FORGEJO_ADMIN_USER}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,38}$ ]] \
  || die "FORGEJO_ADMIN_USER '${FORGEJO_ADMIN_USER}' is not a valid Forgejo username"
[[ "${FORGEJO_ADMIN_USER,,}" != "admin" ]] || die "FORGEJO_ADMIN_USER 'admin' is reserved in Forgejo — pick another name"
[[ "${FORGEJO_ADMIN_EMAIL}" =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]] \
  || die "FORGEJO_ADMIN_EMAIL '${FORGEJO_ADMIN_EMAIL}' is not an e-mail address"
(( ${#FORGEJO_ADMIN_PASSWORD} >= 8 )) || die "FORGEJO_ADMIN_PASSWORD must be at least 8 characters"
[[ "${FORGEJO_ADMIN_PASSWORD}" != change-me* ]] || die "FORGEJO_ADMIN_PASSWORD in ${ENV_FILE_FORGEJO} is still the placeholder"
export FORGEJO_ADMIN_USER FORGEJO_ADMIN_PASSWORD FORGEJO_ADMIN_EMAIL

# Wait until Forgejo answers (its database migrations run on first start).
log "waiting for ${CTR_FORGEJO} to be ready"
ready=0
for _ in $(seq 1 60); do
  if podman exec "${CTR_FORGEJO}" curl -fsS -o /dev/null "http://127.0.0.1:${FORGEJO_PORT}/api/healthz" 2>/dev/null; then
    ready=1; break
  fi
  sleep 2
done
(( ready )) || die "${CTR_FORGEJO} is not healthy after 120s — check ./scripts/logs.sh forgejo"

if podman exec "${CTR_FORGEJO}" forgejo admin user list 2>/dev/null \
     | awk -v u="${FORGEJO_ADMIN_USER,,}" 'NR>1 && tolower($2)==u {found=1} END {exit !found}'; then
  if (( reset_pw )); then
    podman exec -e FORGEJO_ADMIN_USER -e FORGEJO_ADMIN_PASSWORD "${CTR_FORGEJO}" sh -c \
      'exec forgejo admin user change-password --username "$FORGEJO_ADMIN_USER" --password "$FORGEJO_ADMIN_PASSWORD" --must-change-password=false' \
      >/dev/null
    log "Forgejo user ${FORGEJO_ADMIN_USER} already exists — password reset from ${ENV_FILE_FORGEJO}"
  else
    log "Forgejo user ${FORGEJO_ADMIN_USER} already exists — left unchanged (--reset-password sets the password from ${ENV_FILE_FORGEJO})"
  fi
else
  podman exec -e FORGEJO_ADMIN_USER -e FORGEJO_ADMIN_PASSWORD -e FORGEJO_ADMIN_EMAIL "${CTR_FORGEJO}" sh -c \
    'exec forgejo admin user create --admin --username "$FORGEJO_ADMIN_USER" --password "$FORGEJO_ADMIN_PASSWORD" --email "$FORGEJO_ADMIN_EMAIL" --must-change-password=false' \
    >/dev/null
  log "created Forgejo admin ${FORGEJO_ADMIN_USER} (password: FORGEJO_ADMIN_PASSWORD in ${ENV_FILE_FORGEJO})"
fi

log "Forgejo: ${FORGEJO_URL}  (loopback only; sign in as ${FORGEJO_ADMIN_USER})"
cat <<HINT

Access token for IMP (Git target):
  podman exec ${CTR_FORGEJO} forgejo admin user generate-access-token \\
    --username ${FORGEJO_ADMIN_USER} --token-name imp --scopes write:repository --raw
  (or in the UI: Settings > Applications > Generate new token, scope repository: read and write)
  write:repository is enough to push to existing repositories; add write:user
  (or write:organization for organisation repos) only if IMP should create them
  through the API. Create the repository first in the UI otherwise.

Put the token in .env as an IMP_SECRET_ variable, e.g. IMP_SECRET_FORGEJO_DEV=<token>,
run ./scripts/restart.sh, and use this remote URL in IMP (same pod):
  ${FORGEJO_URL}/<owner>/<repo>.git
HINT
