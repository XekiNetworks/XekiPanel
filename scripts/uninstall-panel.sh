#!/usr/bin/env bash
set -euo pipefail

# Standalone XekiPanel Panel (Master + Web) uninstaller.
# Stops/removes systemd units and the Docker Compose stack / container, and optionally removes
# data volumes/images and an explicitly provided local install/data directory.

PURGE=0
DRY_RUN=0
INSTALL_DIR="${XEKIPANEL_PANEL_DIR:-}"
DATA_DIR="${XEKIPANEL_PANEL_DATA_DIR:-}"
COMPOSE_FILE="${XEKIPANEL_PANEL_COMPOSE:-}"

usage() {
  cat <<'USAGE'
Usage: uninstall-panel.sh [options]

Options:
  --purge                 Also remove panel data volumes/images and the directory given by --data-dir
  --install-dir DIR       Delete this local panel install directory (e.g. /opt/xekipanel)
  --data-dir DIR          Panel data directory to delete when --purge is used
  --compose-file FILE     docker-compose.yml used to deploy the panel (auto-detected when omitted)
  --dry-run               Print actions without modifying the system
  -h, --help              Show this help

Environment overrides: XEKIPANEL_PANEL_DIR, XEKIPANEL_PANEL_DATA_DIR, XEKIPANEL_PANEL_COMPOSE.
Docker data volumes are preserved by default; pass --purge to remove them.
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --purge) PURGE=1; shift ;;
    --install-dir) INSTALL_DIR="${2:?missing value for --install-dir}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?missing value for --data-dir}"; shift 2 ;;
    --compose-file) COMPOSE_FILE="${2:?missing value for --compose-file}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  echo "error: run the uninstaller as root (sudo bash $0)" >&2
  exit 1
fi

normalize_dir() {
  local value="$1"
  while [ "${value%/}" != "$value" ] && [ "$value" != "/" ]; do
    value="${value%/}"
  done
  printf '%s' "$value"
}

assert_safe_dir() {
  local dir
  dir="$(normalize_dir "$1")"
  local label="$2"
  case "$dir" in
    ""|"/"|"/bin"|"/boot"|"/dev"|"/etc"|"/home"|"/lib"|"/lib64"|"/opt"|"/proc"|"/root"|"/run"|"/sbin"|"/sys"|"/tmp"|"/usr"|"/var"|"/var/lib"|"/usr/local")
      echo "error: refusing to use unsafe $label path: $1" >&2
      exit 1
      ;;
  esac
}

if [ -n "$INSTALL_DIR" ]; then
  assert_safe_dir "$INSTALL_DIR" "install"
  INSTALL_DIR="$(normalize_dir "$INSTALL_DIR")"
fi
if [ -n "$DATA_DIR" ]; then
  assert_safe_dir "$DATA_DIR" "data"
  DATA_DIR="$(normalize_dir "$DATA_DIR")"
fi

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

run_quiet() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@" >/dev/null 2>&1
  fi
}

# Auto-detect the Docker Compose file used by the documented deployment.
if [ -z "$COMPOSE_FILE" ]; then
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  for candidate in \
    "$script_dir/../deploy/docker-compose.yml" \
    "$PWD/deploy/docker-compose.yml" \
    "/opt/xekipanel/deploy/docker-compose.yml"; do
    if [ -f "$candidate" ]; then
      COMPOSE_FILE="$candidate"
      break
    fi
  done
fi

# 1. Stop and remove systemd units for the panel (never touch xekipanel-agent.service here).
if command -v systemctl >/dev/null 2>&1; then
  for unit in xekipanel.service xekipanel-master.service xekipanel-panel.service; do
    run_quiet systemctl disable --now "$unit" || true
  done
fi
for unit in xekipanel.service xekipanel-master.service xekipanel-panel.service; do
  if [ -f "/etc/systemd/system/$unit" ]; then
    run rm -f "/etc/systemd/system/$unit"
  fi
done
if command -v systemctl >/dev/null 2>&1; then
  run_quiet systemctl daemon-reload || true
fi
if [ -d /etc/xekipanel-panel ]; then
  run rm -rf /etc/xekipanel-panel
fi

# 2. Stop local node process if an install directory was supplied.
if [ -n "$INSTALL_DIR" ] && [ "$DRY_RUN" -eq 0 ]; then
  pkill -TERM -f "$INSTALL_DIR/apps/master/dist/main.js" >/dev/null 2>&1 || true
fi

# 3. Tear down the Docker container / Compose stack.
if command -v docker >/dev/null 2>&1 && { [ "$DRY_RUN" -eq 1 ] || docker info >/dev/null 2>&1; }; then
  if [ -n "$COMPOSE_FILE" ] && [ -f "$COMPOSE_FILE" ] && docker compose version >/dev/null 2>&1; then
    if [ "$PURGE" -eq 1 ]; then
      run docker compose -f "$COMPOSE_FILE" down --remove-orphans -v || true
    else
      run docker compose -f "$COMPOSE_FILE" down --remove-orphans || true
    fi
  elif [ -n "$COMPOSE_FILE" ]; then
    echo "Compose file not found or docker compose unavailable: ${COMPOSE_FILE}; trying direct container removal"
  fi
  if [ "$DRY_RUN" -eq 1 ] || docker container inspect xekipanel >/dev/null 2>&1; then
    run_quiet docker rm -f xekipanel || true
  fi
  if [ "$PURGE" -eq 1 ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "[dry-run] docker volume rm 'xekipanel-data' / '<compose-project>_xekipanel-data'"
      echo "[dry-run] docker image rm 'ghcr.io/xekinetworks/xekipanel:*' (and legacy xekipanel/xekipanel:*)"
    else
      volumes="$(docker volume ls --format '{{.Name}}' 2>/dev/null | grep -E '(^|_)xekipanel-data$' || true)"
      for volume in $volumes; do
        docker volume rm "$volume" >/dev/null 2>&1 || true
      done
      images="$(docker image ls --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -E '^(xekipanel/xekipanel:|ghcr\.io/xekinetworks/xekipanel:)' || true)"
      for image in $images; do
        docker image rm "$image" >/dev/null 2>&1 || true
      done
    fi
  fi
else
  echo "Docker not available or daemon not running; skipping Docker cleanup"
fi

# 4. Remove the local install directory if explicitly provided.
if [ -n "$INSTALL_DIR" ]; then
  run rm -rf "$INSTALL_DIR"
else
  echo "No --install-dir provided; local source/install directory was not removed"
fi

# 5. Purge application data directory if requested.
if [ "$PURGE" -eq 1 ] && [ -n "$DATA_DIR" ]; then
  run rm -rf "$DATA_DIR"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] panel uninstall planned (purge=$PURGE)"
else
  echo "xekipanel panel removed"
  if [ "$PURGE" -eq 0 ]; then
    echo "Data volumes/directories were preserved; rerun with --purge to remove panel data."
  fi
fi
