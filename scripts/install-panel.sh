#!/usr/bin/env bash
set -euo pipefail

# XekiPanel Panel installer (Master + Web).
# Can be piped directly from GitHub raw:
#   curl -fsSL https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/scripts/install-panel.sh \
#     | sudo bash -s -- --public-url https://panel.example.com --admin-password '...'

REPO_OWNER="XekiNetworks"
REPO_NAME="XekiPanel"
REPO_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}"
REF="${XEKIPANEL_REF:-main}"
MODE="${XEKIPANEL_MODE:-docker}"
INSTALL_DIR="${XEKIPANEL_PANEL_DIR:-/opt/xekipanel}"
DATA_DIR="${XEKIPANEL_PANEL_DATA_DIR:-/var/lib/xekipanel}"
CONFIG_DIR="${XEKIPANEL_PANEL_CONFIG_DIR:-/etc/xekipanel-panel}"
SERVICE_NAME="xekipanel.service"
SERVICE_USER="xekipanel"
SERVICE_GROUP="xekipanel"
PORT="${XEKIPANEL_PORT:-}"
PUBLIC_URL="${XEKIPANEL_MASTER_PUBLIC_URL:-}"
ADMIN_USERNAME="${XEKIPANEL_ADMIN_USERNAME:-}"
ADMIN_PASSWORD="${XEKIPANEL_ADMIN_PASSWORD:-}"
JWT_SECRET="${XEKIPANEL_MASTER_JWT_SECRET:-}"
ARCHIVE_URL="${XEKIPANEL_ARCHIVE_URL:-}"
SOURCE_DIR=""
DRY_RUN=0
PORT_SET=0
ADMIN_USERNAME_SET=0
ADMIN_PASSWORD_SET=0
PUBLIC_URL_SET=0
JWT_SECRET_SET=0
if [ -n "${XEKIPANEL_PORT:-}" ]; then PORT_SET=1; fi
if [ -n "${XEKIPANEL_ADMIN_USERNAME:-}" ]; then ADMIN_USERNAME_SET=1; fi
if [ -n "${XEKIPANEL_ADMIN_PASSWORD:-}" ]; then ADMIN_PASSWORD_SET=1; fi
if [ -n "${XEKIPANEL_MASTER_PUBLIC_URL:-}" ]; then PUBLIC_URL_SET=1; fi
if [ -n "${XEKIPANEL_MASTER_JWT_SECRET:-}" ]; then JWT_SECRET_SET=1; fi

usage() {
  cat <<'USAGE'
Usage: install-panel.sh [options]

Installs and starts XekiPanel Master + Web. When run without a local checkout, the source archive
is downloaded from GitHub automatically (no git required).

Options:
  --mode docker|systemd     Deployment mode (default: docker)
  --install-dir DIR         Source/install directory (default: /opt/xekipanel)
  --data-dir DIR            SQLite data directory for systemd mode (default: /var/lib/xekipanel)
  --port PORT               Published host port (Docker) or listen port (systemd), default: 8080
  --public-url URL          Public http(s) URL used in generated Agent install commands
  --admin-username NAME     Bootstrap admin username (default: admin)
  --admin-password PASS     Bootstrap admin password (10-128 chars; prompted when omitted on a TTY)
  --jwt-secret SECRET       JWT secret override (at least 32 characters; empty auto-generates)
  --ref REF                 Git ref/archive branch to download (default: main)
  --source-dir DIR          Use a local XekiPanel checkout instead of downloading the archive
  --archive-url URL         Override source archive URL (default: GitHub branch tarball)
  --dry-run                 Print planned actions without changing the system
  -h, --help                Show this help

Environment variables: XEKIPANEL_MODE, XEKIPANEL_PANEL_DIR, XEKIPANEL_PANEL_DATA_DIR,
XEKIPANEL_PANEL_CONFIG_DIR, XEKIPANEL_PORT, XEKIPANEL_MASTER_PUBLIC_URL,
XEKIPANEL_ADMIN_USERNAME, XEKIPANEL_ADMIN_PASSWORD, XEKIPANEL_MASTER_JWT_SECRET,
XEKIPANEL_REF, XEKIPANEL_ARCHIVE_URL.
USAGE
}

log() { printf '[xekipanel] %s\n' "$*"; }
warn() { printf '[xekipanel] warning: %s\n' "$*" >&2; }
die() { printf '[xekipanel] error: %s\n' "$*" >&2; exit 1; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --mode) MODE="${2:?missing value for --mode}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:?missing value for --install-dir}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?missing value for --data-dir}"; shift 2 ;;
    --port) PORT="${2:?missing value for --port}"; PORT_SET=1; shift 2 ;;
    --public-url) PUBLIC_URL="${2:?missing value for --public-url}"; PUBLIC_URL_SET=1; shift 2 ;;
    --admin-username) ADMIN_USERNAME="${2:?missing value for --admin-username}"; ADMIN_USERNAME_SET=1; shift 2 ;;
    --admin-password) ADMIN_PASSWORD="${2:?missing value for --admin-password}"; ADMIN_PASSWORD_SET=1; shift 2 ;;
    --jwt-secret) JWT_SECRET="${2:?missing value for --jwt-secret}"; JWT_SECRET_SET=1; shift 2 ;;
    --ref) REF="${2:?missing value for --ref}"; shift 2 ;;
    --source-dir) SOURCE_DIR="${2:?missing value for --source-dir}"; shift 2 ;;
    --archive-url) ARCHIVE_URL="${2:?missing value for --archive-url}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

case "$MODE" in
  docker|systemd) ;;
  *) die "--mode must be docker or systemd" ;;
esac

normalize_dir() {
  local value="$1"
  while [ "${value%/}" != "$value" ] && [ "$value" != "/" ]; do
    value="${value%/}"
  done
  printf '%s' "$value"
}

assert_safe_dir() {
  local dir="$1" label="$2"
  case "$dir" in
    ""|"/"|"/bin"|"/boot"|"/dev"|"/etc"|"/home"|"/lib"|"/lib64"|"/opt"|"/proc"|"/root"|"/run"|"/sbin"|"/sys"|"/tmp"|"/usr"|"/var"|"/var/lib"|"/usr/local")
      die "refusing to use unsafe $label path: $1"
      ;;
  esac
  case "$dir" in
    *\"*|*\\*|*$'\n'*|*$'\r'*) die "invalid characters in $label path" ;;
  esac
}

[[ "$INSTALL_DIR" = /* ]] || die "--install-dir must be an absolute path"
[[ "$DATA_DIR" = /* ]] || die "--data-dir must be an absolute path"
INSTALL_DIR="$(normalize_dir "$INSTALL_DIR")"
DATA_DIR="$(normalize_dir "$DATA_DIR")"
CONFIG_DIR="$(normalize_dir "$CONFIG_DIR")"
assert_safe_dir "$INSTALL_DIR" "install"
assert_safe_dir "$DATA_DIR" "data"
assert_safe_dir "$CONFIG_DIR" "config"

if [ -n "$PORT" ]; then
  [[ "$PORT" =~ ^[0-9]+$ ]] || die "--port must be a number"
  [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port must be between 1 and 65535"
fi
if [ -n "$PUBLIC_URL" ]; then
  [[ "$PUBLIC_URL" =~ ^https?://[^[:space:]]+$ ]] || die "--public-url must be an http(s) URL"
fi
if [ -n "$JWT_SECRET" ] && [ "${#JWT_SECRET}" -lt 32 ]; then
  die "--jwt-secret must be at least 32 characters"
fi
if [ -n "$ADMIN_PASSWORD" ]; then
  [ "${#ADMIN_PASSWORD}" -ge 10 ] && [ "${#ADMIN_PASSWORD}" -le 128 ] || die "admin password must be 10-128 characters"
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

require_cmd() {
  local cmd="$1" hint="${2:-}"
  command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd${hint:+ ($hint)}"
}

env_get() {
  local file="$1" key="$2" line value
  [ -f "$file" ] || return 0
  line="$(grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  value="${line#*=}"
  if [[ "$value" == \"*\" ]]; then
    value="${value:1:${#value}-2}"
    value="$(printf '%s' "$value" | sed -e 's/\\"/"/g' -e 's/\\\$/\$/g' -e 's/\\\\/\\/g')"
  fi
  printf '%s' "$value"
}

# Docker .env values are double-quoted with backslash, quote and dollar escaped for Compose interpolation.
encode_docker_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//\$/\\\$}"
  printf '"%s"' "$value"
}

set_env_value() {
  local file="$1" key="$2" encoded="$3" tmp="${file}.tmp.$$"
  KEY="$key" VAL="$encoded" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"]; found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next }
    { print }
    END { if (!found) print k "=" v }
  ' "$file" > "$tmp"
  mv "$tmp" "$file"
}

# Systemd EnvironmentFile quoting: backslashes and quotes are escaped; '$' is preserved literally.
encode_systemd_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "$value"
}

prompt_admin_password() {
  local p1 p2
  [ -t 0 ] || die "missing --admin-password (or XEKIPANEL_ADMIN_PASSWORD) for initial admin"
  read -r -s -p "Admin password (10-128 chars): " p1; echo
  read -r -s -p "Confirm admin password: " p2; echo
  [ "$p1" = "$p2" ] || die "passwords do not match"
  [ "${#p1}" -ge 10 ] && [ "${#p1}" -le 128 ] || die "admin password must be 10-128 characters"
  ADMIN_PASSWORD="$p1"
}

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  die "run the installer as root (sudo bash ...)"
fi

if [ -z "$ARCHIVE_URL" ]; then
  ARCHIVE_URL="${REPO_URL}/archive/refs/heads/${REF}.tar.gz"
fi

if [ "$MODE" = "docker" ]; then
  ENV_FILE="${INSTALL_DIR}/deploy/.env"
  COMPOSE_FILE="${INSTALL_DIR}/deploy/docker-compose.yml"
  if [ -f "$ENV_FILE" ]; then
    [ "$PORT_SET" -eq 1 ] || PORT="$(env_get "$ENV_FILE" XEKIPANEL_PORT)"
    [ "$ADMIN_USERNAME_SET" -eq 1 ] || ADMIN_USERNAME="$(env_get "$ENV_FILE" XEKIPANEL_ADMIN_USERNAME)"
    if [ "$ADMIN_PASSWORD_SET" -eq 0 ] && [ -n "$(env_get "$ENV_FILE" XEKIPANEL_ADMIN_PASSWORD)" ]; then
      ADMIN_PASSWORD="$(env_get "$ENV_FILE" XEKIPANEL_ADMIN_PASSWORD)"
    fi
    [ "$PUBLIC_URL_SET" -eq 1 ] || PUBLIC_URL="$(env_get "$ENV_FILE" XEKIPANEL_MASTER_PUBLIC_URL)"
    [ "$JWT_SECRET_SET" -eq 1 ] || JWT_SECRET="$(env_get "$ENV_FILE" XEKIPANEL_MASTER_JWT_SECRET)"
  fi
  PORT="${PORT:-8080}"
  if [ -z "$ADMIN_PASSWORD" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      ADMIN_PASSWORD="<prompt-or-flag>"
    else
      prompt_admin_password
    fi
  fi
  ADMIN_USERNAME="${ADMIN_USERNAME:-admin}"
  PUBLIC_URL="${PUBLIC_URL%/}"

  if [ "$DRY_RUN" -eq 1 ]; then
    log "dry-run: mode=docker install_dir=$INSTALL_DIR port=$PORT public_url=${PUBLIC_URL:-<derived>} admin=$ADMIN_USERNAME"
    log "dry-run: source=$([ -n "$SOURCE_DIR" ] && printf '%s' "$SOURCE_DIR" || { [ -f "$COMPOSE_FILE" ] && printf '%s' "$INSTALL_DIR" || printf 'download %s' "$ARCHIVE_URL"; })"
    log "dry-run: write $ENV_FILE (0600) and run: docker compose --env-file $ENV_FILE -f $COMPOSE_FILE up -d --build"
    log "dry-run: wait for http://127.0.0.1:${PORT}/api/health"
    exit 0
  fi

  require_cmd curl
  require_cmd tar
  require_cmd docker "Docker Engine is required for --mode docker"
  docker compose version >/dev/null 2>&1 || die "docker compose plugin is required for --mode docker"
  docker info >/dev/null 2>&1 || die "cannot connect to Docker daemon"

  if [ -n "$SOURCE_DIR" ]; then
    [ -d "$SOURCE_DIR" ] || die "--source-dir not found: $SOURCE_DIR"
    [ -f "$SOURCE_DIR/package.json" ] && [ -f "$SOURCE_DIR/deploy/docker-compose.yml" ] || die "--source-dir is not a XekiPanel checkout"
    SOURCE_ABS="$(cd "$SOURCE_DIR" && pwd)"
    if [ "$SOURCE_ABS" != "$INSTALL_DIR" ]; then
      log "Copying source from $SOURCE_ABS to $INSTALL_DIR"
      mkdir -p "$INSTALL_DIR"
      (cd "$SOURCE_ABS" && tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='./data' --exclude='./apps/master/agent-dist' --exclude='*/dist' -cf - .) | tar -C "$INSTALL_DIR" -xf -
    fi
  elif [ -f "$COMPOSE_FILE" ] && [ -f "$INSTALL_DIR/package.json" ]; then
    log "Using existing source checkout at $INSTALL_DIR"
  else
    if [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
      die "$INSTALL_DIR already exists and is not a XekiPanel checkout"
    fi
    TMP_DIR="$(mktemp -d)"
    log "Downloading source archive: $ARCHIVE_URL"
    curl -fsSL --retry 3 --connect-timeout 15 "$ARCHIVE_URL" -o "$TMP_DIR/source.tar.gz"
    mkdir -p "$TMP_DIR/src"
    tar -xzf "$TMP_DIR/source.tar.gz" --strip-components=1 -C "$TMP_DIR/src"
    [ -f "$TMP_DIR/src/deploy/docker-compose.yml" ] || die "downloaded archive is not a XekiPanel source tree"
    mkdir -p "$INSTALL_DIR"
    cp -a "$TMP_DIR/src/." "$INSTALL_DIR/"
  fi

  if [ ! -f "$ENV_FILE" ]; then
    cp "$INSTALL_DIR/deploy/.env.example" "$ENV_FILE"
  fi
  chmod 0600 "$ENV_FILE"
  set_env_value "$ENV_FILE" XEKIPANEL_PORT "$(encode_docker_value "$PORT")"
  set_env_value "$ENV_FILE" XEKIPANEL_ADMIN_USERNAME "$(encode_docker_value "$ADMIN_USERNAME")"
  set_env_value "$ENV_FILE" XEKIPANEL_ADMIN_PASSWORD "$(encode_docker_value "$ADMIN_PASSWORD")"
  set_env_value "$ENV_FILE" XEKIPANEL_MASTER_PUBLIC_URL "$(encode_docker_value "$PUBLIC_URL")"
  set_env_value "$ENV_FILE" XEKIPANEL_MASTER_JWT_SECRET "$(encode_docker_value "$JWT_SECRET")"

  log "Building and starting XekiPanel with Docker Compose..."
  (cd "$INSTALL_DIR/deploy" && docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --build)

  HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
  READY=0
  for _ in $(seq 1 90); do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 1
  done
  if [ "$READY" -ne 1 ]; then
    warn "panel did not become healthy at $HEALTH_URL"
    warn "check logs with: docker logs xekipanel"
    exit 1
  fi

  log "XekiPanel installed and running."
  log "Panel URL: ${PUBLIC_URL:-http://127.0.0.1:${PORT}}"
  log "Admin username: ${ADMIN_USERNAME}"
  log "Admin password: configured (stored in ${ENV_FILE}, mode 0600)"
  log "Config: ${ENV_FILE}"
  exit 0
fi

# ---------------- systemd mode ----------------
if [ -f "$CONFIG_DIR/master.toml" ]; then
  cfg_port="$(awk -F= '/^[[:space:]]*port[[:space:]]*=/{gsub(/[^0-9]/,"",$2); print $2; exit}' "$CONFIG_DIR/master.toml" || true)"
  [ -n "$PORT" ] || PORT="$cfg_port"
fi
PORT="${PORT:-8080}"
if [ -z "$ADMIN_PASSWORD" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    ADMIN_PASSWORD="<prompt-or-flag>"
  else
    prompt_admin_password
  fi
fi
ADMIN_USERNAME="${ADMIN_USERNAME:-admin}"
PUBLIC_URL="${PUBLIC_URL%/}"

if [ "$DRY_RUN" -eq 1 ]; then
  log "dry-run: mode=systemd install_dir=$INSTALL_DIR data_dir=$DATA_DIR config_dir=$CONFIG_DIR port=$PORT public_url=${PUBLIC_URL:-<derived>} admin=$ADMIN_USERNAME"
  log "dry-run: source=$([ -n "$SOURCE_DIR" ] && printf '%s' "$SOURCE_DIR" || { [ -f "$INSTALL_DIR/deploy/docker-compose.yml" ] && printf '%s' "$INSTALL_DIR" || printf 'download %s' "$ARCHIVE_URL"; })"
  log "dry-run: build (pnpm install --frozen-lockfile && pnpm build:all), install systemd unit $SERVICE_NAME, write $CONFIG_DIR/master.toml and $CONFIG_DIR/panel.env (0600)"
  log "dry-run: wait for http://127.0.0.1:${PORT}/api/health"
  exit 0
fi

require_cmd curl
require_cmd tar
require_cmd node
require_cmd pnpm
require_cmd go
require_cmd systemctl
require_cmd useradd
require_cmd groupadd
require_cmd install

NODE_BIN="$(command -v node)"
NOLOGIN_BIN="/usr/sbin/nologin"
[ -x "$NOLOGIN_BIN" ] || NOLOGIN_BIN="/sbin/nologin"
[ -x "$NOLOGIN_BIN" ] || NOLOGIN_BIN="/bin/false"

if [ -n "$SOURCE_DIR" ]; then
  [ -d "$SOURCE_DIR" ] || die "--source-dir not found: $SOURCE_DIR"
  [ -f "$SOURCE_DIR/package.json" ] && [ -f "$SOURCE_DIR/deploy/docker-compose.yml" ] || die "--source-dir is not a XekiPanel checkout"
  SOURCE_ABS="$(cd "$SOURCE_DIR" && pwd)"
  if [ "$SOURCE_ABS" != "$INSTALL_DIR" ]; then
    log "Copying source from $SOURCE_ABS to $INSTALL_DIR"
    mkdir -p "$INSTALL_DIR"
    (cd "$SOURCE_ABS" && tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='./data' --exclude='./apps/master/agent-dist' --exclude='*/dist' -cf - .) | tar -C "$INSTALL_DIR" -xf -
  fi
elif [ -f "$INSTALL_DIR/deploy/docker-compose.yml" ] && [ -f "$INSTALL_DIR/package.json" ]; then
  log "Using existing source checkout at $INSTALL_DIR"
else
  if [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
    die "$INSTALL_DIR already exists and is not a XekiPanel checkout"
  fi
  TMP_DIR="$(mktemp -d)"
  log "Downloading source archive: $ARCHIVE_URL"
  curl -fsSL --retry 3 --connect-timeout 15 "$ARCHIVE_URL" -o "$TMP_DIR/source.tar.gz"
  mkdir -p "$TMP_DIR/src"
  tar -xzf "$TMP_DIR/source.tar.gz" --strip-components=1 -C "$TMP_DIR/src"
  [ -f "$TMP_DIR/src/deploy/docker-compose.yml" ] || die "downloaded archive is not a XekiPanel source tree"
  mkdir -p "$INSTALL_DIR"
  cp -a "$TMP_DIR/src/." "$INSTALL_DIR/"
fi

log "Building XekiPanel from source in $INSTALL_DIR..."
(cd "$INSTALL_DIR" && pnpm install --frozen-lockfile && pnpm build:all)

if ! getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  groupadd --system "$SERVICE_GROUP"
fi
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --gid "$SERVICE_GROUP" --home-dir "$DATA_DIR" --shell "$NOLOGIN_BIN" "$SERVICE_USER"
fi

install -d -m 0755 "$CONFIG_DIR"
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 0750 "$DATA_DIR"
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$DATA_DIR"

CONFIG_FILE="${CONFIG_DIR}/master.toml"
ENV_FILE="${CONFIG_DIR}/panel.env"
if [ ! -f "$CONFIG_FILE" ]; then
  cat > "$CONFIG_FILE" <<TOML
# Generated by XekiPanel installer for systemd deployment.
[server]
host = "0.0.0.0"
port = ${PORT}
public_url = "${PUBLIC_URL}"
web_dir = "${INSTALL_DIR}/apps/web/dist"
trust_proxy = false
cors_origins = []

[security]
jwt_secret = ""
token_ttl_hours = 12
login_rate_limit_max = 10
login_rate_limit_window_minutes = 5

[database]
driver = "sqlite"
path = "${DATA_DIR}/xekipanel.db"

[telemetry]
persist_interval_ms = 5000
raw_hot_window_minutes = 15
rollup_bucket_minutes = 5
rollup_retention_days = 30
maintenance_interval_seconds = 60
max_history_points = 240

[registration]
token_ttl_minutes = 30

[agent]
binary_dir = "${INSTALL_DIR}/apps/master/agent-dist"

[tasks]
scheduler_interval_seconds = 15
execution_history_limit = 200

[apps]
source = "remote"
remote_url = "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REF}/catalog/apps.json"
local_path = "${INSTALL_DIR}/catalog/apps.json"
timeout_seconds = 10
cache_ttl_seconds = 300

[certificates]
directory_url = "https://acme-v02.api.letsencrypt.org/directory"
email = ""
renew_before_days = 30
check_interval_hours = 12
propagation_timeout_seconds = 120
propagation_poll_seconds = 5

[alerts]
enabled = false
evaluation_interval_seconds = 5

[log]
level = "info"
TOML
  chown root:"$SERVICE_GROUP" "$CONFIG_FILE"
  chmod 0640 "$CONFIG_FILE"
else
  log "Keeping existing config: $CONFIG_FILE"
fi

{
  printf 'XEKIPANEL_MASTER_PUBLIC_URL=%s\n' "$(encode_systemd_value "$PUBLIC_URL")"
  printf 'XEKIPANEL_MASTER_JWT_SECRET=%s\n' "$(encode_systemd_value "$JWT_SECRET")"
  printf 'XEKIPANEL_ADMIN_USERNAME=%s\n' "$(encode_systemd_value "$ADMIN_USERNAME")"
  printf 'XEKIPANEL_ADMIN_PASSWORD=%s\n' "$(encode_systemd_value "$ADMIN_PASSWORD")"
} > "$ENV_FILE"
chown root:root "$ENV_FILE"
chmod 0600 "$ENV_FILE"

cat > "/etc/systemd/system/${SERVICE_NAME}" <<UNIT
[Unit]
Description=XekiPanel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_GROUP}
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
Environment=XEKIPANEL_MASTER_CONFIG=${CONFIG_FILE}
EnvironmentFile=-${ENV_FILE}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/apps/master/dist/main.js
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"

HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
READY=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
if [ "$READY" -ne 1 ]; then
  warn "panel did not become healthy at $HEALTH_URL"
  warn "check logs with: journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
  exit 1
fi

log "XekiPanel installed and running via systemd (${SERVICE_NAME})."
log "Panel URL: ${PUBLIC_URL:-http://127.0.0.1:${PORT}}"
log "Admin username: ${ADMIN_USERNAME}"
log "Admin password: configured (stored in ${ENV_FILE}, mode 0600)"
log "Config: ${CONFIG_FILE}"
log "Data: ${DATA_DIR}"
