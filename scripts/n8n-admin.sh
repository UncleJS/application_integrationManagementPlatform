#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Wire the optional bundled n8n (imp-n8n) into IMP, fully automatically:
#   1. set up the n8n owner account (first run) from IMP_N8N_OWNER_* in
#      .env.n8n; missing values are generated and appended to .env.n8n;
#   2. create a read-only n8n API key for IMP and save it in .env as
#      IMP_SECRET_N8N_DEV (an existing key that still works is kept);
#   3. restart imp-dev when the key changed, so the app loads it;
#   4. create (or restore/update) the execution target "Bundled n8n"
#      (http://127.0.0.1:28604, key IMP_SECRET_N8N_DEV) through IMP's API as
#      the bootstrap admin, so the change is validated and audited;
#   5. test the connection and switch the execution adapter on.
# Idempotent: re-running changes nothing that is already in place.
#
# Usage: ./scripts/n8n-admin.sh [--rotate-key] [--no-enable]
#
# Options:
#   --rotate-key  Always create a new API key (the previous "IMP" key in n8n is
#                 deleted) and restart imp-dev.
#   --no-enable   Set up the target, but leave the execution adapter switch
#                 (Admin › Settings) as it is.
#   -h, --help    Show this help.
#
# Needs a running pod with n8n (./scripts/install.sh --with-n8n, then
# ./scripts/restart.sh) and IMP_BOOTSTRAP_ADMIN_EMAIL/_PASSWORD in .env.
# Secrets travel to imp-dev in environment variables (podman exec -e NAME),
# never on a command line, and are never printed. The work runs inside
# imp-dev (scripts/n8n-wire.ts); this script only edits .env/.env.n8n.
# uninstall.sh keeps these .env/.env.n8n lines (they are repo files); the
# target and the setting live in the IMP database (removed with --purge).
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
rotate=0; enable=1
for a in "$@"; do
  case "$a" in
    --rotate-key) rotate=1 ;;
    --no-enable) enable=0 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done
require_podman
n8n_installed || die "n8n is not installed — run ./scripts/install.sh --with-n8n and ./scripts/restart.sh"
guard_env
guard_env_n8n
require_running "${CTR_N8N}" "${CTR_DEV}"
[[ -n "$(env_get "${ENV_FILE}" IMP_BOOTSTRAP_ADMIN_EMAIL)" && -n "$(env_get "${ENV_FILE}" IMP_BOOTSTRAP_ADMIN_PASSWORD)" ]] \
  || die "IMP_BOOTSTRAP_ADMIN_EMAIL/_PASSWORD are not set in ${ENV_FILE} — the script signs in to IMP as that admin"

# The helper runs inside imp-dev from the repo copy, piped in on stdin, so no
# image rebuild is needed after editing it.
WIRE="${REPO_DIR}/scripts/n8n-wire.ts"

# ── 1. Owner credentials (.env.n8n) ─────────────────────────────────────────
append_n8n() {  # KEY VALUE: append to .env.n8n, never overwrite
  local old_umask; old_umask="$(umask)"; umask 077
  printf '%s=%s\n' "$1" "$2" >> "${ENV_FILE_N8N}"
  umask "${old_umask}"
}
generated=0
if ! grep -q '^[[:space:]]*IMP_N8N_OWNER_' "${ENV_FILE_N8N}"; then
  printf '\n# n8n owner account, used by ./scripts/n8n-admin.sh (sign in at %s).\n' "${N8N_URL}" >> "${ENV_FILE_N8N}"
fi
[[ -n "$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_EMAIL)" ]] || { append_n8n IMP_N8N_OWNER_EMAIL "owner@imp.local"; generated=1; }
if [[ -z "$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_PASSWORD)" ]]; then
  pw="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  [[ ${#pw} -eq 32 ]] || die "could not generate a random password"
  append_n8n IMP_N8N_OWNER_PASSWORD "Imp-${pw}-9"   # n8n wants a capital and a digit
  unset pw; generated=1
fi
[[ -n "$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_FIRST_NAME)" ]] || append_n8n IMP_N8N_OWNER_FIRST_NAME "IMP"
[[ -n "$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_LAST_NAME)" ]] || append_n8n IMP_N8N_OWNER_LAST_NAME "Owner"
(( generated )) && log "added generated n8n owner credentials to ${ENV_FILE_N8N} (IMP_N8N_OWNER_*)"
IMP_N8N_OWNER_EMAIL="$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_EMAIL)"
IMP_N8N_OWNER_PASSWORD="$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_PASSWORD)"
IMP_N8N_OWNER_FIRST_NAME="$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_FIRST_NAME)"
IMP_N8N_OWNER_LAST_NAME="$(env_get "${ENV_FILE_N8N}" IMP_N8N_OWNER_LAST_NAME)"
[[ "${IMP_N8N_OWNER_EMAIL}" =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]] \
  || die "IMP_N8N_OWNER_EMAIL in ${ENV_FILE_N8N} is not an e-mail address"
[[ ${#IMP_N8N_OWNER_PASSWORD} -ge 8 && ${#IMP_N8N_OWNER_PASSWORD} -le 64 \
   && "${IMP_N8N_OWNER_PASSWORD}" =~ [0-9] && "${IMP_N8N_OWNER_PASSWORD}" =~ [A-Z] ]] \
  || die "IMP_N8N_OWNER_PASSWORD in ${ENV_FILE_N8N} must be 8-64 characters with at least one digit and one capital letter"
export IMP_N8N_OWNER_EMAIL IMP_N8N_OWNER_PASSWORD IMP_N8N_OWNER_FIRST_NAME IMP_N8N_OWNER_LAST_NAME

# ── Wait for n8n ────────────────────────────────────────────────────────────
log "waiting for ${CTR_N8N} to be ready"
ready=0
for _ in $(seq 1 60); do
  if podman exec "${CTR_DEV}" curl -fsS -o /dev/null "http://127.0.0.1:${N8N_PORT}/healthz" 2>/dev/null; then
    ready=1; break
  fi
  sleep 2
done
(( ready )) || die "${CTR_N8N} is not healthy after 120s — check ./scripts/logs.sh n8n"

# ── 2. Owner and API key (inside imp-dev) ───────────────────────────────────
IMP_SECRET_N8N_DEV="$(env_get "${ENV_FILE}" "${N8N_SECRET_NAME}")"
export IMP_SECRET_N8N_DEV
key_args=(n8n); (( rotate )) && key_args+=(--rotate-key)
out="$(podman exec -i -e IMP_N8N_OWNER_EMAIL -e IMP_N8N_OWNER_PASSWORD -e IMP_N8N_OWNER_FIRST_NAME \
         -e IMP_N8N_OWNER_LAST_NAME -e IMP_SECRET_N8N_DEV -e IMP_N8N_PORT="${N8N_PORT}" \
         "${CTR_DEV}" bun run - "${key_args[@]}" < "${WIRE}")" || die "n8n set-up failed (see the message above)"
unset IMP_N8N_OWNER_PASSWORD
line="$(printf '%s\n' "${out}" | grep '^KEY=' | tail -n1 || true)"
[[ -n "${line}" ]] || die "unexpected output from n8n-wire.ts (no KEY= line)"
new_key="${line#KEY=}"
unset out line

if [[ -n "${new_key}" ]]; then
  NEW_VALUE="${new_key}" env_set_line "${ENV_FILE}" "${N8N_SECRET_NAME}"
  IMP_SECRET_N8N_DEV="${new_key}"
  unset new_key
  log "saved the n8n API key in ${ENV_FILE} as ${N8N_SECRET_NAME}"
fi

# ── 3. Restart imp-dev when its loaded key differs from .env ────────────────
want_sum="$(printf '%s' "${IMP_SECRET_N8N_DEV}" | sha256sum | cut -d' ' -f1)"
have_sum="$(podman exec "${CTR_DEV}" sh -c "printf '%s' \"\${${N8N_SECRET_NAME}:-}\" | sha256sum" | cut -d' ' -f1)"
unset IMP_SECRET_N8N_DEV
if [[ "${want_sum}" != "${have_sum}" ]]; then
  log "restarting ${CTR_DEV} so it loads ${N8N_SECRET_NAME}"
  systemctl --user restart "${CTR_DEV}.service"
  ready=0
  for _ in $(seq 1 60); do
    if podman exec "${CTR_DEV}" curl -fsS -o /dev/null "http://127.0.0.1:${API_PORT}/health" 2>/dev/null; then
      ready=1; break
    fi
    sleep 2
  done
  (( ready )) || die "${CTR_DEV} API is not healthy after 120s — check ./scripts/logs.sh dev"
else
  log "${CTR_DEV} already has the current ${N8N_SECRET_NAME}; no restart needed"
fi

# ── 4./5. Execution target, test, adapter switch (IMP API, audited) ─────────
imp_args=(imp); (( enable )) || imp_args+=(--no-enable)
podman exec -i -e IMP_N8N_PORT="${N8N_PORT}" "${CTR_DEV}" bun run - "${imp_args[@]}" < "${WIRE}" \
  || die "registering the execution target failed (see the message above)"

log "n8n: ${N8N_URL}  (loopback only; sign in as ${IMP_N8N_OWNER_EMAIL}, password: IMP_N8N_OWNER_PASSWORD in ${ENV_FILE_N8N})"
log "IMP: Admin › Execution targets shows \"Bundled n8n\"; link workflows on a flow's Implementation tab"
