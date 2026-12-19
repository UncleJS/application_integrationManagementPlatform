#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# Uninstall IMP: stop the services and remove everything this repo created or
# used to build and run the pod — containers (incl. build/infra containers), the
# pod, the repo's images and their dangling layers/build cache, base images
# pulled for the repo (unless something else still uses them), repo networks
# and secrets, and files the scripts wrote under $HOME.
#
# Units and containers left behind by older versions of the repo (listed in
# LEGACY_* in common.sh, e.g. the removed stub services and the old MariaDB
# container, image and volume) are cleaned up too.
#
# The optional bundled n8n (install.sh --with-n8n) is handled too: the imp-n8n
# container and the pinned n8n image (unless another container uses it) are
# removed; its data (imp-n8n-data volume and the n8n database, which lives in
# the imp-postgres-data volume) only with --purge. The optional bundled Forgejo
# (install.sh --with-forgejo) is handled the same way: the imp-forgejo
# container and the pinned Forgejo image are removed; its data (imp-forgejo-data
# volume with the Git repositories, and the forgejo database) only with --purge.
#
# Volumes (data) and the installed Quadlet units are KEPT unless asked.
#
# Usage: ./scripts/uninstall.sh [--purge] [--remove-quadlets]
#
# Options:
#   --purge            Also remove the named volumes and their data (the
#                      PostgreSQL databases imp, n8n and forgejo, the n8n and
#                      Forgejo data volumes with all Git repositories!),
#                      including legacy MariaDB volumes.
#   --remove-quadlets  Also remove the repo's units from ~/.config/containers/systemd/
#                      and run systemctl --user daemon-reload.
#   -h, --help         Show this help.
#
# With --purge --remove-quadlets nothing from the repo remains in Podman
# storage, systemd or $HOME. A final leftover check exits non-zero if anything
# that should be gone is still there.
set -euo pipefail
# shellcheck source=scripts/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if wants_help "$@"; then print_help "$0"; exit 0; fi
purge=0
remove_quadlets=0
for a in "$@"; do
  case "$a" in
    --purge) purge=1 ;;
    --remove-quadlets) remove_quadlets=1 ;;
    *) die "unknown option: $a (see --help)" ;;
  esac
done
require_podman

kept=()
NAME_RE="^${PROJECT_NAME}-"

# ── 1. Stop services, clear failed/leftover units ───────────────────────────
"${IMP_SCRIPTS_DIR}/stop.sh" || warn "stop.sh reported an error; continuing"
for u in "${LEGACY_UNITS[@]}"; do
  systemctl --user stop "${u}" >/dev/null 2>&1 || true
done
for u in "${STOP_UNITS[@]}" "${LEGACY_UNITS[@]}" "${VOLUME_UNITS[@]}"; do
  systemctl --user reset-failed "${u}" >/dev/null 2>&1 || true
done

# ── 2. Containers (app, build/intermediate, infra) and the pod ──────────────
# The Quadlet pod/container services remove their objects asynchronously on
# stop, so wait for the units to settle and tolerate objects vanishing mid-way.
wait_units_inactive "${STOP_UNITS[@]}" "${POD_UNIT}" || true
rm_gone pod "${POD_NAME}" || true
for c in "${PROJECT_CONTAINERS[@]}" "${LEGACY_CONTAINERS[@]}"; do
  rm_gone container "${c}" || true
done
# Anything else labelled for this repo or named imp-*, including buildah
# build containers (--external) such as an interrupted lock.sh/build.
mapfile -t extra_ctrs < <(
  {
    podman ps -a --external --filter "label=${PROJECT_LABEL}" --format '{{.ID}}'
    podman ps -a --external --filter "name=${NAME_RE}" --format '{{.ID}}'
  } 2>/dev/null | sort -u
)
for c in "${extra_ctrs[@]}"; do
  [[ -n "${c}" ]] && podman rm -f --ignore "${c}" >/dev/null 2>&1 || true
done
log "removed containers and pod"

# ── 3. Images built by the repo + their layers/build cache ──────────────────
for img in "${PROJECT_IMAGES[@]}"; do
  podman image rm -f --ignore "${img}" >/dev/null 2>&1 || true
done
# Intermediate layers carry the label from the Containerfile's early LABEL.
mapfile -t repo_imgs < <(podman images -a -q --filter "label=${PROJECT_LABEL}" 2>/dev/null | sort -u)
for img in "${repo_imgs[@]}"; do
  [[ -n "${img}" ]] && podman image rm -f --ignore "${img}" >/dev/null 2>&1 || true
done
podman image prune -f --filter "label=${PROJECT_LABEL}" >/dev/null 2>&1 || true
log "removed repo images and build layers"

# ── 4. Base / third-party images pulled for the repo ────────────────────────
for img in "${BASE_IMAGES[@]}" "${LEGACY_IMAGES[@]}"; do
  podman image exists "${img}" || continue
  users="$(podman ps -a --external --filter "ancestor=${img}" --format '{{.Names}}' 2>/dev/null | paste -sd, -)"
  if [[ -n "${users}" ]]; then
    warn "kept base image ${img}: still used by container(s) ${users}"
    kept+=("base image ${img} (used by: ${users})")
    continue
  fi
  # No -f: podman refuses if another image is built on top of it.
  if podman image rm "${img}" >/dev/null 2>&1; then
    log "removed base image ${img}"
  else
    warn "kept base image ${img}: another image depends on it"
    kept+=("base image ${img} (other images depend on it)")
  fi
done

# ── 5. Networks and secrets created by the repo ─────────────────────────────
mapfile -t nets < <(
  { printf '%s\n' "${PROJECT_NETWORKS[@]}"
    podman network ls --filter "label=${PROJECT_LABEL}" --format '{{.Name}}' 2>/dev/null
    podman network ls --format '{{.Name}}' 2>/dev/null | grep -E "${NAME_RE}" || true
  } | sed '/^$/d' | sort -u
)
for n in "${nets[@]}"; do
  podman network rm -f "${n}" >/dev/null 2>&1 || true
done
mapfile -t secrets < <(
  { printf '%s\n' "${PROJECT_SECRETS[@]}"
    podman secret ls --format '{{.Name}}' 2>/dev/null | grep -E "${NAME_RE}" || true
  } | sed '/^$/d' | sort -u
)
for s in "${secrets[@]}"; do
  podman secret rm "${s}" >/dev/null 2>&1 || true
done

# ── 6. Files written under $HOME (besides the Quadlet units) ────────────────
rm -f "${QUADLET_DST}/${PROJECT_NAME}.env"   # legacy host env file from older setups
rm -f "${QUADLET_DST}"/.imp-*.tmp            # interrupted install.sh renders

# ── 7. Volumes (only with --purge) ──────────────────────────────────────────
if (( purge )); then
  for u in "${VOLUME_UNITS[@]}"; do
    systemctl --user stop "${u}" >/dev/null 2>&1 || true
    systemctl --user reset-failed "${u}" >/dev/null 2>&1 || true
  done
  mapfile -t vols < <(
    { printf '%s\n' "${PROJECT_VOLUMES[@]}" "${LEGACY_VOLUMES[@]}"
      podman volume ls --filter "label=${PROJECT_LABEL}" --format '{{.Name}}' 2>/dev/null
    } | sed '/^$/d' | sort -u
  )
  for v in "${vols[@]}"; do
    podman volume rm -f "${v}" >/dev/null 2>&1 || true
  done
  log "removed volumes"
else
  kept+=("volumes: ${VOL_POSTGRES}, ${VOL_WORKSPACE} (use --purge to delete data)")
  if podman volume exists "${VOL_N8N}" 2>/dev/null; then
    kept+=("n8n data: volume ${VOL_N8N} and the n8n database in ${VOL_POSTGRES} (use --purge to delete data)")
  fi
  if podman volume exists "${VOL_FORGEJO}" 2>/dev/null; then
    kept+=("Forgejo data: volume ${VOL_FORGEJO} (Git repositories) and the forgejo database in ${VOL_POSTGRES} (use --purge to delete data)")
  fi
  for v in "${LEGACY_VOLUMES[@]}"; do
    if podman volume exists "${v}" 2>/dev/null; then kept+=("legacy volume ${v} (use --purge to delete data)"); fi
  done
fi

# ── 8. Quadlet units (only with --remove-quadlets) ──────────────────────────
if (( remove_quadlets )); then
  mapfile -t units < <(quadlet_files)
  for u in "${units[@]}" "${N8N_QUADLET_FILES[@]}" "${FORGEJO_QUADLET_FILES[@]}" "${LEGACY_QUADLET_FILES[@]}"; do
    rm -f "${QUADLET_DST}/${u}"
  done
  rmdir "${QUADLET_DST}/${POD_DROPIN_DIR}" 2>/dev/null || true
  systemctl --user daemon-reload
  log "removed Quadlet units and reloaded systemd"
else
  kept+=("Quadlet units in ${QUADLET_DST} (use --remove-quadlets to delete)")
  for u in "${LEGACY_QUADLET_FILES[@]}"; do
    [[ -e "${QUADLET_DST}/${u}" ]] && kept+=("legacy Quadlet unit ${QUADLET_DST}/${u} (use --remove-quadlets to delete)")
  done
fi

# ── 9. Leftover check ───────────────────────────────────────────────────────
leftovers=()
add_left() { local what="$1"; shift; local x; for x in "$@"; do [[ -n "$x" ]] && leftovers+=("${what}: ${x}"); done; return 0; }

mapfile -t l < <({ podman ps -a --external --filter "name=${NAME_RE}" --format '{{.Names}}'
                   podman ps -a --external --filter "label=${PROJECT_LABEL}" --format '{{.Names}}'
                   for c in "${LEGACY_CONTAINERS[@]}"; do podman container exists "$c" && echo "$c"; done
                 } 2>/dev/null | sort -u)
add_left container "${l[@]}"
mapfile -t l < <(podman pod ls --filter "name=^${POD_NAME}$" --format '{{.Name}}' 2>/dev/null)
add_left pod "${l[@]}"
mapfile -t l < <({ for i in "${PROJECT_IMAGES[@]}"; do podman image exists "$i" && echo "$i"; done
                   for i in "${BASE_IMAGES[@]}" "${LEGACY_IMAGES[@]}"; do
                     podman image exists "$i" && ! printf '%s\n' "${kept[@]}" | grep -qF "base image $i " && echo "$i"
                   done
                   podman images -a -q --filter "label=${PROJECT_LABEL}"; } 2>/dev/null | sort -u)
add_left image "${l[@]}"
mapfile -t l < <(podman network ls --format '{{.Name}}' 2>/dev/null | grep -E "${NAME_RE}" || true)
add_left network "${l[@]}"
mapfile -t l < <(podman secret ls --format '{{.Name}}' 2>/dev/null | grep -E "${NAME_RE}" || true)
add_left secret "${l[@]}"
if (( purge )); then
  mapfile -t l < <({ podman volume ls --format '{{.Name}}' | grep -E "^(systemd-)?${PROJECT_NAME}-" || true
                     for v in "${LEGACY_VOLUMES[@]}"; do podman volume exists "$v" && echo "$v"; done
                     podman volume ls --filter "label=${PROJECT_LABEL}" --format '{{.Name}}'; } 2>/dev/null | sort -u)
  add_left volume "${l[@]}"
fi
if (( remove_quadlets )); then
  mapfile -t units < <(quadlet_files)
  for u in "${units[@]}" "${N8N_QUADLET_FILES[@]}" "${FORGEJO_QUADLET_FILES[@]}" "${LEGACY_QUADLET_FILES[@]}"; do
    [[ -e "${QUADLET_DST}/${u}" ]] && add_left "quadlet unit" "${QUADLET_DST}/${u}"
  done
  if [[ -d "${QUADLET_DST}/${POD_DROPIN_DIR}" ]]; then
    warn "kept ${QUADLET_DST}/${POD_DROPIN_DIR}: it contains drop-ins this repo did not install"
    kept+=("directory ${QUADLET_DST}/${POD_DROPIN_DIR} (holds drop-ins not installed by this repo)")
  fi
fi

echo
if (( ${#kept[@]} > 0 )); then
  log "kept:"
  for k in "${kept[@]}"; do printf '  - %s\n' "$k"; done
fi
if (( ${#leftovers[@]} > 0 )); then
  warn "leftovers found:"
  for x in "${leftovers[@]}"; do printf '  - %s\n' "$x" >&2; done
  exit 1
fi
log "uninstall complete — no leftovers found"
