#!/usr/bin/env bash
set -euo pipefail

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
IMAGE="${XEKIPANEL_IMAGE:-}"
IMAGE_TAG="${XEKIPANEL_IMAGE_TAG:-}"
ARCHIVE_URL="${XEKIPANEL_ARCHIVE_URL:-}"
SOURCE_DIR=""
DRY_RUN=0
AUTO_YES="${XEKIPANEL_AUTO_INSTALL:-0}"
PORT_SET=0
ADMIN_USERNAME_SET=0
ADMIN_PASSWORD_SET=0
PUBLIC_URL_SET=0
JWT_SECRET_SET=0
IMAGE_SET=0
IMAGE_TAG_SET=0
NODE_VERSION="22.12.0"
PNPM_VERSION="12.28.0"
GO_VERSION="1.26.0"
if [ -n "${XEKIPANEL_PORT:-}" ]; then PORT_SET=1; fi
if [ -n "${XEKIPANEL_ADMIN_USERNAME:-}" ]; then ADMIN_USERNAME_SET=1; fi
if [ -n "${XEKIPANEL_ADMIN_PASSWORD:-}" ]; then ADMIN_PASSWORD_SET=1; fi
if [ -n "${XEKIPANEL_MASTER_PUBLIC_URL:-}" ]; then PUBLIC_URL_SET=1; fi
if [ -n "${XEKIPANEL_MASTER_JWT_SECRET:-}" ]; then JWT_SECRET_SET=1; fi
if [ -n "${XEKIPANEL_IMAGE:-}" ]; then IMAGE_SET=1; fi
if [ -n "${XEKIPANEL_IMAGE_TAG:-}" ]; then IMAGE_TAG_SET=1; fi

usage() {
  cat <<'USAGE'
Usage: install-panel.sh [options]

Installs and starts XekiPanel Master + Web. When run without a local checkout, the source archive
is downloaded from GitHub automatically (no git required). Missing Docker/Node/pnpm/Go dependencies
are detected and can be installed automatically after confirmation.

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
  --image IMAGE             Container image for Docker mode (default: ghcr.io/xekinetworks/xekipanel:<tag from --ref>)
  --image-tag TAG           Image tag for Docker mode when --image is not given
  --source-dir DIR          Use a local XekiPanel checkout instead of downloading the archive
  --archive-url URL         Override source archive URL (default: GitHub branch tarball)
  -y, --yes                 Automatically install missing dependencies without prompting
  --dry-run                 Print planned actions without changing the system
  -h, --help                Show this help

Environment variables: XEKIPANEL_MODE, XEKIPANEL_PANEL_DIR, XEKIPANEL_PANEL_DATA_DIR,
XEKIPANEL_PANEL_CONFIG_DIR, XEKIPANEL_PORT, XEKIPANEL_MASTER_PUBLIC_URL,
XEKIPANEL_ADMIN_USERNAME, XEKIPANEL_ADMIN_PASSWORD, XEKIPANEL_MASTER_JWT_SECRET,
XEKIPANEL_REF, XEKIPANEL_ARCHIVE_URL, XEKIPANEL_AUTO_INSTALL, XEKIPANEL_IMAGE, XEKIPANEL_IMAGE_TAG.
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
    --image) IMAGE="${2:?missing value for --image}"; IMAGE_SET=1; shift 2 ;;
    --image-tag) IMAGE_TAG="${2:?missing value for --image-tag}"; IMAGE_TAG_SET=1; shift 2 ;;
    --source-dir) SOURCE_DIR="${2:?missing value for --source-dir}"; shift 2 ;;
    --archive-url) ARCHIVE_URL="${2:?missing value for --archive-url}"; shift 2 ;;
    -y|--yes) AUTO_YES=1; shift ;;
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
if [ -n "$IMAGE" ]; then
  [[ "$IMAGE" =~ ^[A-Za-z0-9._/:@-]+$ ]] || die "--image contains invalid characters"
fi
if [ -n "$IMAGE_TAG" ]; then
  [[ "$IMAGE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "--image-tag contains invalid characters"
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

has_tty() {
  [ -r /dev/tty ] && [ -w /dev/tty ]
}

confirm_prompt() {
  local message="$1" answer=""
  if [ "$AUTO_YES" = "1" ] || [ "$AUTO_YES" = "true" ]; then
    log "auto-confirmed: $message"
    return 0
  fi
  has_tty || return 1
  printf '%s [Y/n]: ' "$message" > /dev/tty
  IFS= read -r answer < /dev/tty || answer=""
  case "${answer:-Y}" in
    [Yy]|[Yy][Ee][Ss]) return 0 ;;
    *) return 1 ;;
  esac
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

encode_docker_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//\$/\\\$}"
  printf '"%s"' "$value"
}

set_env_value() {
  local file="$1" key="$2" encoded="$3"
  local tmp="${file}.tmp.$$"
  KEY="$key" VAL="$encoded" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"]; found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next }
    { print }
    END { if (!found) print k "=" v }
  ' "$file" > "$tmp"
  mv "$tmp" "$file"
}

encode_systemd_value() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "$value"
}

prompt_admin_password() {
  local p1 p2
  has_tty || die "missing --admin-password (or XEKIPANEL_ADMIN_PASSWORD) for initial admin"
  printf 'Admin password (10-128 chars): ' > /dev/tty
  IFS= read -r -s p1 < /dev/tty || true
  printf '\n' > /dev/tty
  printf 'Confirm admin password: ' > /dev/tty
  IFS= read -r -s p2 < /dev/tty || true
  printf '\n' > /dev/tty
  [ "$p1" = "$p2" ] || die "passwords do not match"
  [ "${#p1}" -ge 10 ] && [ "${#p1}" -le 128 ] || die "admin password must be 10-128 characters"
  ADMIN_PASSWORD="$p1"
}

pkg_install() {
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -y
    DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y "$@"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y "$@"
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache "$@"
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm "$@"
  else
    return 1
  fi
}

basic_packages() {
  if command -v apt-get >/dev/null 2>&1; then
    printf '%s\n' curl ca-certificates tar
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    printf '%s\n' curl ca-certificates tar
  elif command -v apk >/dev/null 2>&1; then
    printf '%s\n' curl ca-certificates tar
  elif command -v pacman >/dev/null 2>&1; then
    printf '%s\n' curl ca-certificates tar
  fi
}

install_basic_tools() {
  local pkgs=()
  command -v curl >/dev/null 2>&1 || pkgs+=(curl)
  command -v tar >/dev/null 2>&1 || pkgs+=(tar)
  [ "${#pkgs[@]}" -gt 0 ] || return 0
  local extra=()
  mapfile -t extra < <(basic_packages | grep -E 'ca-certificates' || true)
  if [ -n "$(command -v apt-get || true)" ] || [ -n "$(command -v dnf || true)" ] || [ -n "$(command -v yum || true)" ] || [ -n "$(command -v apk || true)" ] || [ -n "$(command -v pacman || true)" ]; then
    pkgs+=("${extra[@]}")
  fi
  log "Installing basic tools: ${pkgs[*]}"
  pkg_install "${pkgs[@]}" || die "failed to install basic tools: ${pkgs[*]}"
}

ensure_basic_tools() {
  local missing=()
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  command -v tar >/dev/null 2>&1 || missing+=(tar)
  [ "${#missing[@]}" -eq 0 ] && return 0
  if confirm_prompt "Missing tools: ${missing[*]}. Install them automatically?"; then
    install_basic_tools
  else
    die "missing required tools: ${missing[*]} (pass --yes to install automatically)"
  fi
}

install_docker_stack() {
  install_basic_tools
  log "Installing Docker Engine..."
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sh /tmp/get-docker.sh
  rm -f /tmp/get-docker.sh
  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true
  elif command -v service >/dev/null 2>&1; then
    service docker start >/dev/null 2>&1 || true
  fi
  if ! command -v docker >/dev/null 2>&1; then
    die "Docker installation failed"
  fi
  if ! docker compose version >/dev/null 2>&1; then
    log "Installing Docker Compose plugin..."
    if command -v apt-get >/dev/null 2>&1; then
      pkg_install docker-compose-plugin || true
    elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
      pkg_install docker-compose-plugin || true
    fi
  fi
  if ! docker info >/dev/null 2>&1; then
    warn "Docker daemon is not reachable after installation"
  fi
}

ensure_docker() {
  local need_install=0
  if ! command -v docker >/dev/null 2>&1; then
    need_install=1
  elif ! docker compose version >/dev/null 2>&1; then
    need_install=1
  elif ! docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true
      sleep 1
    fi
    if ! docker info >/dev/null 2>&1; then
      need_install=0
    fi
  fi
  if [ "$need_install" -eq 1 ]; then
    if confirm_prompt "Docker (with Compose plugin) is not installed. Install Docker automatically?"; then
      install_docker_stack
    else
      die "Docker is required for --mode docker (pass --yes to install automatically)"
    fi
  fi
  require_cmd docker
  docker compose version >/dev/null 2>&1 || die "docker compose plugin is required for --mode docker"
  if ! docker info >/dev/null 2>&1; then
    if confirm_prompt "Docker daemon is not running. Try to start Docker?"; then
      if command -v systemctl >/dev/null 2>&1; then
        systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true
      elif command -v service >/dev/null 2>&1; then
        service docker start >/dev/null 2>&1 || true
      fi
      sleep 2
    fi
    docker info >/dev/null 2>&1 || die "cannot connect to Docker daemon; start Docker and re-run"
  fi
}

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const p=process.versions.node.split(".").map(Number); process.exit(p[0]>22||(p[0]===22&&p[1]>=12)?0:1)' >/dev/null 2>&1
}

go_ok() {
  command -v go >/dev/null 2>&1 || return 1
  local version major minor
  version="$(go env GOVERSION 2>/dev/null || true)"
  version="${version#go}"
  major="${version%%.*}"
  minor="${version#*.}"
  minor="${minor%%.*}"
  [ -n "$major" ] && [ -n "$minor" ] || return 1
  [ "$major" -gt 1 ] || { [ "$major" -eq 1 ] && [ "$minor" -ge 26 ]; }
}

install_node() {
  install_basic_tools
  local arch tarball url tmpdir
  case "$(uname -m)" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "unsupported architecture for automatic Node.js installation: $(uname -m)" ;;
  esac
  tmpdir="$(mktemp -d)"
  url="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.gz"
  log "Installing Node.js ${NODE_VERSION} (${arch})..."
  curl -fsSL --retry 3 "$url" -o "$tmpdir/node.tar.gz"
  mkdir -p /usr/local/lib/nodejs
  tar -xzf "$tmpdir/node.tar.gz" -C /usr/local/lib/nodejs
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${arch}/bin/node" /usr/local/bin/node
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${arch}/bin/npm" /usr/local/bin/npm
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${arch}/bin/npx" /usr/local/bin/npx
  rm -rf "$tmpdir"
  node_ok || die "Node.js installation failed or version is still below 22.12"
}

install_pnpm() {
  if command -v npm >/dev/null 2>&1; then
    log "Installing pnpm ${PNPM_VERSION}..."
    npm install -g "pnpm@${PNPM_VERSION}" --prefix /usr/local
  elif command -v corepack >/dev/null 2>&1; then
    log "Enabling pnpm ${PNPM_VERSION} via corepack..."
    corepack enable || true
    corepack prepare "pnpm@${PNPM_VERSION}" --activate
  else
    die "npm or corepack is required to install pnpm"
  fi
  hash -r 2>/dev/null || true
  if ! command -v pnpm >/dev/null 2>&1; then
    [ -x /usr/local/bin/pnpm ] || die "pnpm installation failed"
  fi
}

install_go() {
  install_basic_tools
  local arch tmpdir
  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "unsupported architecture for automatic Go installation: $(uname -m)" ;;
  esac
  tmpdir="$(mktemp -d)"
  log "Installing Go ${GO_VERSION} (${arch})..."
  curl -fsSL --retry 3 "https://go.dev/dl/go${GO_VERSION}.linux-${arch}.tar.gz" -o "$tmpdir/go.tar.gz"
  rm -rf /usr/local/go
  tar -xzf "$tmpdir/go.tar.gz" -C /usr/local
  rm -rf "$tmpdir"
  export PATH="/usr/local/go/bin:${PATH}"
  go_ok || die "Go installation failed or version is still below 1.26"
}

install_systemd_tools() {
  local pkgs=()
  if command -v apt-get >/dev/null 2>&1; then
    pkgs=(systemd passwd)
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    pkgs=(systemd shadow-utils)
  elif command -v apk >/dev/null 2>&1; then
    pkgs=(systemd shadow)
  elif command -v pacman >/dev/null 2>&1; then
    pkgs=(systemd shadow)
  else
    die "cannot install systemd/useradd automatically: unsupported package manager"
  fi
  log "Installing system tools: ${pkgs[*]}"
  pkg_install "${pkgs[@]}" || die "failed to install system tools: ${pkgs[*]}"
}

ensure_systemd_deps() {
  local need_pkg=0
  local need_node=0
  local need_pnpm=0
  local need_go=0
  local missing=()
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  command -v tar >/dev/null 2>&1 || missing+=(tar)
  command -v systemctl >/dev/null 2>&1 || { missing+=(systemctl); need_pkg=1; }
  command -v useradd >/dev/null 2>&1 || { missing+=(useradd); need_pkg=1; }
  command -v install >/dev/null 2>&1 || { missing+=(install); need_pkg=1; }
  if ! node_ok; then
    missing+=(node)
    need_node=1
  fi
  if ! command -v pnpm >/dev/null 2>&1 && ! [ -x /usr/local/bin/pnpm ]; then
    missing+=(pnpm)
    need_pnpm=1
  fi
  if ! go_ok; then
    missing+=(go)
    need_go=1
  fi
  if [ "${#missing[@]}" -eq 0 ]; then
    return 0
  fi
  if confirm_prompt "Missing or outdated environment: ${missing[*]}. Install automatically?"; then
    install_basic_tools
    if [ "$need_pkg" -eq 1 ]; then
      install_systemd_tools
    fi
    if [ "$need_node" -eq 1 ]; then
      install_node
    fi
    if [ "$need_pnpm" -eq 1 ]; then
      install_pnpm
    fi
    if [ "$need_go" -eq 1 ]; then
      install_go
    fi
    hash -r 2>/dev/null || true
    export PATH="/usr/local/go/bin:/usr/local/bin:${PATH}"
  else
    die "missing or outdated environment: ${missing[*]} (pass --yes to install automatically)"
  fi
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
    [ "$IMAGE_SET" -eq 1 ] || IMAGE="$(env_get "$ENV_FILE" XEKIPANEL_IMAGE)"
  fi
  if [ -z "$IMAGE" ]; then
    if [ -z "$IMAGE_TAG" ]; then
      case "$REF" in
        main) IMAGE_TAG="latest" ;;
        v[0-9]*)
          IMAGE_TAG="${REF#v}"
          [[ "$IMAGE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || IMAGE_TAG="latest"
          ;;
        *)
          if [[ "$REF" =~ ^[0-9a-fA-F]{40}$ ]]; then
            IMAGE_TAG="sha-${REF:0:7}"
          else
            IMAGE_TAG="$(printf '%s' "$REF" | tr '/' '-')"
            [[ "$IMAGE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || IMAGE_TAG="latest"
          fi
          ;;
      esac
    fi
    IMAGE="ghcr.io/xekinetworks/xekipanel:${IMAGE_TAG}"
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
    log "dry-run: source=$([ -n "$SOURCE_DIR" ] && printf '%s' "$SOURCE_DIR" || { [ -f "$COMPOSE_FILE" ] && printf '%s' "$INSTALL_DIR" || printf 'managed compose (no source download)'; })"
    log "dry-run: image=$IMAGE write $ENV_FILE (0600) and run: docker compose pull, then docker compose up -d (no local build)"
    log "dry-run: wait for http://127.0.0.1:${PORT}/api/health"
    exit 0
  fi

  ensure_basic_tools
  ensure_docker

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
    log "Creating managed deployment in $INSTALL_DIR (GHCR image, no source download)"
    mkdir -p "$INSTALL_DIR/deploy"
  fi

  if [ ! -f "$COMPOSE_FILE" ] || grep -Eq 'image:[[:space:]]*"?xekipanel/xekipanel:|^[[:space:]]*build:' "$COMPOSE_FILE"; then
    cat > "$COMPOSE_FILE" <<'COMPOSE_EOF'
services:
  xekipanel:
    image: "${XEKIPANEL_IMAGE:-ghcr.io/xekinetworks/xekipanel:latest}"
    container_name: xekipanel
    restart: unless-stopped
    ports:
      - "${XEKIPANEL_PORT:-8080}:8080"
    environment:
      XEKIPANEL_ADMIN_USERNAME: "${XEKIPANEL_ADMIN_USERNAME:-admin}"
      XEKIPANEL_ADMIN_PASSWORD: "${XEKIPANEL_ADMIN_PASSWORD:-}"
      XEKIPANEL_MASTER_JWT_SECRET: "${XEKIPANEL_MASTER_JWT_SECRET:-}"
      XEKIPANEL_MASTER_PUBLIC_URL: "${XEKIPANEL_MASTER_PUBLIC_URL:-}"
    volumes:
      - xekipanel-data:/app/data
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
        ]
      interval: 15s
      timeout: 4s
      retries: 4
      start_period: 15s

volumes:
  xekipanel-data:
COMPOSE_EOF
  fi

  if [ ! -f "$ENV_FILE" ]; then
    : > "$ENV_FILE"
  fi
  chmod 0600 "$ENV_FILE"
  set_env_value "$ENV_FILE" XEKIPANEL_PORT "$(encode_docker_value "$PORT")"
  set_env_value "$ENV_FILE" XEKIPANEL_ADMIN_USERNAME "$(encode_docker_value "$ADMIN_USERNAME")"
  set_env_value "$ENV_FILE" XEKIPANEL_ADMIN_PASSWORD "$(encode_docker_value "$ADMIN_PASSWORD")"
  set_env_value "$ENV_FILE" XEKIPANEL_MASTER_PUBLIC_URL "$(encode_docker_value "$PUBLIC_URL")"
  set_env_value "$ENV_FILE" XEKIPANEL_MASTER_JWT_SECRET "$(encode_docker_value "$JWT_SECRET")"
  set_env_value "$ENV_FILE" XEKIPANEL_IMAGE "$(encode_docker_value "$IMAGE")"

  log "Pulling XekiPanel image $IMAGE..."
  if ! (cd "$INSTALL_DIR/deploy" && docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" pull xekipanel); then
    die "failed to pull image $IMAGE; make sure the GHCR workflow published it, or pass --image/--image-tag/--ref"
  fi
  log "Starting XekiPanel with Docker Compose (prebuilt GHCR image, no local build)..."
  (cd "$INSTALL_DIR/deploy" && docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d)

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
  log "Image: ${IMAGE}"
  exit 0
fi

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

ensure_systemd_deps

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
