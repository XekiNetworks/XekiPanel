#!/bin/sh
set -eu

# Standalone XekiPanel Agent uninstaller.
# Removes the systemd unit or OpenRC service (whichever is installed), binary,
# configuration/data directories and, unless --keep-containers is given, Docker
# containers/volumes created by the agent (web runtime, databases, compose apps).

UNIT="${XEKIPANEL_AGENT_UNIT:-xekipanel-agent.service}"
INIT_SCRIPT="${XEKIPANEL_AGENT_INIT_SCRIPT:-/etc/init.d/xekipanel-agent}"
LOG_FILE="${XEKIPANEL_AGENT_LOG_FILE:-/var/log/xekipanel-agent.log}"
BIN="${XEKIPANEL_AGENT_BIN:-/usr/local/bin/xekipanel-agent}"
CONFIG_DIR="${XEKIPANEL_AGENT_CONFIG_DIR:-/etc/xekipanel}"
DATA_DIR="${XEKIPANEL_AGENT_DATA_DIR:-/var/lib/xekipanel-agent}"
KEEP_CONTAINERS=0
DRY_RUN=0

usage() {
  cat <<'USAGE'
Usage: uninstall-agent.sh [options]

Options:
  --keep-containers   Do not remove Docker containers/volumes created by the agent
  --data-dir DIR      Agent data directory (default: /var/lib/xekipanel-agent)
  --config-dir DIR    Agent config directory (default: /etc/xekipanel)
  --unit NAME         systemd unit name (default: xekipanel-agent.service)
  --init-script FILE  OpenRC init script (default: /etc/init.d/xekipanel-agent)
  --log-file FILE     Agent log file (default: /var/log/xekipanel-agent.log)
  --dry-run           Print actions without modifying the system
  -h, --help          Show this help

Environment overrides: XEKIPANEL_AGENT_UNIT, XEKIPANEL_AGENT_INIT_SCRIPT,
XEKIPANEL_AGENT_LOG_FILE, XEKIPANEL_AGENT_BIN, XEKIPANEL_AGENT_CONFIG_DIR,
XEKIPANEL_AGENT_DATA_DIR.
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --keep-containers) KEEP_CONTAINERS=1; shift ;;
    --data-dir) DATA_DIR="${2:?missing value for --data-dir}"; shift 2 ;;
    --config-dir) CONFIG_DIR="${2:?missing value for --config-dir}"; shift 2 ;;
    --unit) UNIT="${2:?missing value for --unit}"; shift 2 ;;
    --init-script) INIT_SCRIPT="${2:?missing value for --init-script}"; shift 2 ;;
    --log-file) LOG_FILE="${2:?missing value for --log-file}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  echo "error: run the uninstaller as root (sudo sh $0, or curl ... | sudo sh)" >&2
  exit 1
fi

assert_safe_dir() {
  asd_dir="$1"
  asd_label="$2"
  asd_clean="${asd_dir%/}"
  case "$asd_clean" in
    ""|"/"|"/bin"|"/boot"|"/dev"|"/etc"|"/home"|"/lib"|"/lib64"|"/opt"|"/proc"|"/root"|"/run"|"/sbin"|"/sys"|"/tmp"|"/usr"|"/var"|"/var/lib"|"/usr/local")
      echo "error: refusing to use unsafe $asd_label path: $asd_dir" >&2
      exit 1
      ;;
  esac
  if [ -z "$asd_clean" ]; then
    echo "error: invalid $asd_label path" >&2
    exit 1
  fi
}
assert_safe_dir "$CONFIG_DIR" "config"
assert_safe_dir "$DATA_DIR" "data"

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %s' "$@"
    printf '\n'
  else
    "$@"
  fi
}

run_quiet() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %s' "$@"
    printf '\n'
  else
    "$@" >/dev/null 2>&1
  fi
}

remove_openrc_service() {
  svc_name="$1"
  init_file="$2"
  if command -v rc-service >/dev/null 2>&1; then
    run_quiet rc-service "$svc_name" stop || true
  fi
  if command -v rc-update >/dev/null 2>&1; then
    for level in sysinit boot default nonetwork single shutdown; do
      run_quiet rc-update delete "$svc_name" "$level" || true
    done
  fi
  run rm -f "$init_file"
}

# 1. Stop and remove the systemd unit and/or OpenRC service (whichever exists).
if [ -f "/etc/systemd/system/$UNIT" ] && command -v systemctl >/dev/null 2>&1; then
  run_quiet systemctl disable --now "$UNIT" || true
  run rm -f "/etc/systemd/system/$UNIT"
  run_quiet systemctl daemon-reload || true
fi
if [ -f "$INIT_SCRIPT" ]; then
  remove_openrc_service "$(basename "$INIT_SCRIPT")" "$INIT_SCRIPT"
fi
for init_file in /etc/init.d/xekipanel-*; do
  [ -e "$init_file" ] || continue
  [ "$init_file" = "$INIT_SCRIPT" ] && continue
  if grep -q 'xekipanel-managed:' "$init_file" 2>/dev/null; then
    remove_openrc_service "$(basename "$init_file")" "$init_file"
  fi
done
if [ "$DRY_RUN" -eq 0 ]; then
  # Fallback for systems without systemd/OpenRC or a manually started agent.
  pkill -TERM -x xekipanel-agent >/dev/null 2>&1 || true
fi
run rm -f "$LOG_FILE"

# 2. Clean up Docker resources created by the agent unless explicitly kept.
if [ "$KEEP_CONTAINERS" -eq 0 ]; then
  if command -v docker >/dev/null 2>&1 && { [ "$DRY_RUN" -eq 1 ] || docker info >/dev/null 2>&1; }; then
    site_compose="$DATA_DIR/sites/runtime/compose.yaml"
    if [ -f "$site_compose" ]; then
      run_quiet docker compose -p xekipanel-web -f "$site_compose" down --remove-orphans || true
    fi
    if [ "$DRY_RUN" -eq 1 ] || docker container inspect xekipanel-web >/dev/null 2>&1; then
      run_quiet docker rm -f xekipanel-web || true
    fi

    if [ -d "$DATA_DIR/compose" ]; then
      for dir in "$DATA_DIR"/compose/*; do
        [ -d "$dir" ] || continue
        [ -f "$dir/docker-compose.yml" ] || continue
        project="$(basename "$dir")"
        run_quiet docker compose -p "$project" -f "$dir/docker-compose.yml" down --remove-orphans || true
      done
    fi

    if [ "$DRY_RUN" -eq 1 ]; then
      echo "[dry-run] docker rm -f xekipanel-db-* && docker volume rm xekipanel-db-*-data"
    else
      db_containers="$(docker ps -a --format '{{.Names}}' 2>/dev/null | grep '^xekipanel-db-' || true)"
      for name in $db_containers; do
        docker rm -f "$name" >/dev/null 2>&1 || true
        docker volume rm "$name-data" >/dev/null 2>&1 || true
      done
      db_volumes="$(docker volume ls --format '{{.Name}}' 2>/dev/null | grep '^xekipanel-db-.*-data$' || true)"
      for volume in $db_volumes; do
        docker volume rm "$volume" >/dev/null 2>&1 || true
      done
    fi
  else
    echo "Docker not available or daemon not running; skipping container cleanup"
  fi
fi

# 3. Remove binaries, config and agent data (including site data, backups and compose files).
run rm -f "$BIN"
run rm -rf "$CONFIG_DIR" "$DATA_DIR"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] xekipanel-agent uninstall planned"
else
  echo "xekipanel-agent removed"
fi
