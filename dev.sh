#!/usr/bin/env bash
# IMP dev pod lifecycle helper.
#   ./dev.sh up            — build image, install quadlet, start pod
#   ./dev.sh down          — stop pod
#   ./dev.sh restart       — rebuild image + restart dev container
#   ./dev.sh logs [unit]   — tail logs (default: imp-dev)
#   ./dev.sh exec ...      — run a command inside imp-dev
#   ./dev.sh migrate       — apply DB migrations inside imp-dev
#   ./dev.sh seed          — seed the ACME sample project via the public REST API
#   ./dev.sh test          — bun test inside imp-dev
#   ./dev.sh purge         — stop + remove containers, images, named volumes

set -euo pipefail

PROJECT_NAME="imp"
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
QUADLET_SRC="${REPO_DIR}/.quadlet"
QUADLET_DST="${HOME}/.config/containers/systemd"
IMAGE="localhost/${PROJECT_NAME}-dev:latest"

PROJECT_UNITS=(
  "${PROJECT_NAME}-stub-billing.service"
  "${PROJECT_NAME}-stub-crm.service"
  "${PROJECT_NAME}-dev.service"
  "${PROJECT_NAME}-mariadb.service"
  "${PROJECT_NAME}-pod-pod.service"
)
PROJECT_POD="${PROJECT_NAME}-pod"
PROJECT_CONTAINERS=("${PROJECT_NAME}-mariadb" "${PROJECT_NAME}-dev" "${PROJECT_NAME}-stub-crm" "${PROJECT_NAME}-stub-billing")
PROJECT_IMAGES=("${IMAGE}")
PROJECT_VOLUMES=("${PROJECT_NAME}-workspace" "${PROJECT_NAME}-mariadb-data" "systemd-${PROJECT_NAME}-workspace" "systemd-${PROJECT_NAME}-mariadb-data")

guard_env() {
  if [[ ! -f "${REPO_DIR}/.env" ]]; then
    echo "ERROR: Missing repo-local ${REPO_DIR}/.env — run: cp .env.example .env" >&2
    exit 1
  fi
  STALE_ENV="${HOME}/.config/containers/systemd/${PROJECT_NAME}.env"
  if [[ -f "${STALE_ENV}" ]]; then
    echo "ERROR: Stale host env file detected: ${STALE_ENV} (remove it: rm \"${STALE_ENV}\")" >&2
    exit 1
  fi
}

install_quadlet() {
  mkdir -p "${QUADLET_DST}"
  for f in "${QUADLET_SRC}"/*.{pod,container,volume}; do
    [[ -e "$f" ]] || continue
    sed "s|@REPO_DIR@|${REPO_DIR}|g" "$f" > "${QUADLET_DST}/$(basename "$f")"
  done
  systemctl --user daemon-reload
}

build_image() {
  podman build -f "${REPO_DIR}/Containerfile.dev" -t "${IMAGE}" "${REPO_DIR}"
}

start_units() {
  systemctl --user start "${PROJECT_NAME}-pod-pod.service"
  systemctl --user start "${PROJECT_NAME}-mariadb.service"
  systemctl --user start "${PROJECT_NAME}-stub-crm.service"
  systemctl --user start "${PROJECT_NAME}-stub-billing.service"
  systemctl --user start "${PROJECT_NAME}-dev.service"
}

stop_units() {
  for u in "${PROJECT_UNITS[@]}"; do
    systemctl --user stop "$u" >/dev/null 2>&1 || true
  done
}

remove_runtime() {
  podman pod rm -f "${PROJECT_POD}" >/dev/null 2>&1 || true
  for ctr in "${PROJECT_CONTAINERS[@]}"; do
    podman rm -f "$ctr" >/dev/null 2>&1 || true
  done
  for img in "${PROJECT_IMAGES[@]}"; do
    podman image rm -f "$img" >/dev/null 2>&1 || true
  done
}

purge_volumes() {
  for vol in "${PROJECT_VOLUMES[@]}"; do
    podman volume rm -f "$vol" >/dev/null 2>&1 || true
  done
}

cmd="${1:-up}"
shift || true

case "$cmd" in
  up)
    guard_env
    install_quadlet
    build_image
    start_units
    echo "IMP pod is starting. Use './dev.sh logs' to follow logs."
    ;;
  down)
    stop_units
    ;;
  restart)
    guard_env
    build_image
    systemctl --user restart "${PROJECT_NAME}-dev.service"
    ;;
  logs)
    unit="${1:-${PROJECT_NAME}-dev}"
    journalctl --user -u "${unit}.service" -f
    ;;
  exec)
    podman exec -it "${PROJECT_NAME}-dev" "$@"
    ;;
  migrate)
    podman exec "${PROJECT_NAME}-dev" bun run scripts/migrate.ts
    ;;
  seed)
    podman exec "${PROJECT_NAME}-dev" bun run scripts/seed-acme.ts
    ;;
  test)
    podman exec "${PROJECT_NAME}-dev" bun test
    ;;
  purge)
    stop_units
    for u in "${PROJECT_UNITS[@]}"; do
      systemctl --user disable "$u" >/dev/null 2>&1 || true
      systemctl --user reset-failed "$u" >/dev/null 2>&1 || true
    done
    remove_runtime
    for f in "${QUADLET_SRC}"/*.{pod,container,volume}; do
      [[ -e "$f" ]] || continue
      rm -f "${QUADLET_DST}/$(basename "$f")"
    done
    systemctl --user daemon-reload
    purge_volumes
    echo "IMP purged."
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    sed -n '2,12p' "$0"
    exit 2
    ;;
esac
