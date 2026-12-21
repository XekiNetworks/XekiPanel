# XekiPanel

**Master–Agent Linux server management panel.**

English | [简体中文](README.zh-CN.md)

XekiPanel is a self-hosted, distributed Linux server operations panel. Deploy one Master (API + Web UI) and install a lightweight Go Agent on each managed server. Agents connect outbound over Socket.IO v4, so managed nodes do not need any inbound ports opened for the panel.

## Features

- **Nodes & monitoring** — one-line Agent install (`amd64`/`arm64`), outbound Socket.IO connection, live telemetry, history charts, processes and ports.
- **Web terminal & files** — multi-tab PTY terminal, Monaco editor, streamed upload/download, archive/extract, trash, chmod/chown; multi-select batch download/compress/chmod/chown/delete.
- **Docker & tasks** — containers, images, networks, volumes and Compose projects; cron shell/URL tasks with execution history.
- **Websites & SSL** — Docker-based Nginx/OpenResty/Caddy runtime with static/proxy sites and config validation/rollback; ACME HTTP-01, DNS-01 (Cloudflare/Aliyun/DNSPod), manual DNS, upload, auto-renewal and deployment; runtime removal keeps site data.
- **Databases** — Docker MySQL/MariaDB/PostgreSQL/Redis and external connections; database/user management and backups.
- **App store** — single JSON catalog (`remote` or `local`), parameterized Compose templates and per-node install/uninstall.
- **Access & security** — `admin`/`operator`/`viewer` RBAC, TOTP 2FA, audit logs, `ufw`/`firewalld` rules and SSH hardening with validation/rollback.
- **Alerts** — disabled by default; threshold rules, durations, silences, events, Webhook (HMAC), DingTalk, Feishu, WeCom and email channels.
- **Backups & batch ops** — S3-compatible repositories for node directory archives; multi-node shell execution and file distribution (≤ 5 MB).
- **Agent lifecycle** — remote hot update with SHA-256 verification, plus standalone panel/Agent uninstall scripts.
- **Services (OpenRC)** — manage existing OpenRC services (status, start/stop/restart, runlevels) and define custom daemons hosted as `xekipanel-*` OpenRC services with optional auto-restart and per-service logs.

## Quick Start

Requirements: Docker Engine with the Compose plugin for the default scripted Docker deployment. For local development or the systemd script mode, Node.js ≥ 22.12, pnpm 12 and Go ≥ 1.26 are also required.

### Local Development

```bash
pnpm install
pnpm build:protocol

# Option 1: bootstrap an admin while starting the Master
XEKIPANEL_ADMIN_USERNAME=admin XEKIPANEL_ADMIN_PASSWORD='ChangeMe-Admin-123' pnpm dev

# Option 2: create an admin first
pnpm admin:create -- admin 'ChangeMe-Admin-123'
pnpm dev
```

`pnpm dev` starts:

- Master API / Socket.IO: `http://127.0.0.1:8080`
- Web dev server: `http://127.0.0.1:5173`

### Production Deployment (install script)

Production deployments use the standalone installer directly from GitHub raw — no `git clone` is required. The script creates a managed deployment in `/opt/xekipanel`, pulls the prebuilt multi-arch GHCR image (`ghcr.io/xekinetworks/xekipanel:latest`, `amd64` + `arm64`), and starts it with Docker Compose — no image is built on the installation host. It waits for `/api/health` and prints the panel URL. The image bundles both Agent binaries (`xekipanel-agent-linux-amd64` and `xekipanel-agent-linux-arm64` with SHA-256 files), so no prebuilt binaries need to be supplied:

```bash
curl -fsSL https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/scripts/install-panel.sh \
  | sudo bash -s -- \
    --public-url https://panel.example.com \
    --admin-password 'ChangeMe-Admin-123'
```

For a systemd deployment (source build, `xekipanel.service`, `/etc/xekipanel-panel/master.toml`, data in `/var/lib/xekipanel`):

```bash
curl -fsSL https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/scripts/install-panel.sh \
  | sudo bash -s -- \
    --mode systemd \
    --public-url https://panel.example.com \
    --admin-password 'ChangeMe-Admin-123'
```

Useful options:

- `--mode docker|systemd` — Docker Compose (default) or a source build installed as the `xekipanel.service` systemd unit.
- `--port 8080` — host port published by Docker, or the Master listen port in systemd mode.
- `--public-url https://panel.example.com` — public URL used in generated Agent install commands.
- `--admin-username admin` / `--admin-password ...` — bootstrap admin; the password is prompted securely when omitted on a TTY.
- `--install-dir /opt/xekipanel` — managed deployment directory. Docker mode writes the Compose file there and pulls the GHCR image instead of downloading/building source.
- `--image ghcr.io/xekinetworks/xekipanel:latest` / `--image-tag TAG` — override the GHCR image or tag used by Docker mode. By default `--ref main` maps to `latest`, a `vX.Y.Z` ref maps to `X.Y.Z`, and other refs map to a sanitized tag (or `sha-<short>` for a full commit SHA).
- `--data-dir /var/lib/xekipanel` — SQLite data directory for systemd mode.
- `--ref main` — branch/tag archive to download.
- `-y, --yes` — automatically install missing Docker/Compose (Docker mode) or Node.js ≥ 22.12, pnpm, Go ≥ 1.26, curl/tar/system tools (systemd mode) without prompting.
- `--dry-run` — preview the actions without changing the system.

If Docker (or its Compose plugin) is missing in Docker mode, or required build tools are missing/outdated in systemd mode, the installer lists them and asks for confirmation before installing them automatically. In non-interactive runs, pass `--yes` (or set `XEKIPANEL_AUTO_INSTALL=1`).

The installer can be re-run to adjust settings and rebuild the existing installation. Docker mode keeps values already present in `deploy/.env` unless overridden by options; systemd mode keeps an existing `/etc/xekipanel-panel/master.toml`. Run it from a local checkout with `sudo bash scripts/install-panel.sh` or pass `--source-dir .` to use local sources instead of downloading the archive.

### Production Build

Manual source build alternative — the install script's systemd mode automates this build and service setup:

```bash
pnpm build:all
pnpm admin:create -- admin 'ChangeMe-Admin-123'
node apps/master/dist/main.js
```

The Master serves the built Web UI from `apps/web/dist`, Agent binaries from `apps/master/agent-dist`, and the installation scripts `/install.sh` and `/uninstall.sh`.

### Docker Compose

```bash
cd deploy
cp .env.example .env
# Edit deploy/.env: at least set XEKIPANEL_ADMIN_PASSWORD and XEKIPANEL_MASTER_PUBLIC_URL
docker compose up -d --build
```

## Adding a Node

In the Web UI, click **Add Node** on the dashboard to generate a one-time installation command:

```bash
curl -fsSL 'https://panel.example.com/install.sh?token=<one-time-token>' | sudo sh
```

The installer downloads the binary for the detected architecture, verifies its SHA-256 checksum, installs `/usr/local/bin/xekipanel-agent`, writes `/etc/xekipanel/agent.toml` (`0600`) and registers the agent with the node's init system — the `xekipanel-agent.service` systemd unit, or `/etc/init.d/xekipanel-agent` on OpenRC systems (such as Alpine), logging to `/var/log/xekipanel-agent.log`. On systems without sudo, run the command directly from a root shell. After registration, the one-time token is cleared from the config and the node credentials are stored in `/var/lib/xekipanel-agent/credentials.toml` (`0600`).

> Set `server.public_url` in `config/master.toml` (or `XEKIPANEL_MASTER_PUBLIC_URL`) to the HTTPS address reachable by browsers and managed nodes. In production, put a TLS reverse proxy in front of Master and forward `/socket.io/` with WebSocket upgrade support.

## Configuration Examples

### Master: `config/master.toml`

Relative paths are resolved against the directory containing the TOML file. Unknown keys and out-of-range values are rejected at startup.

```toml
[server]
host = "0.0.0.0"
port = 8080
# Public URL used in install commands and links. Empty derives it from the request Host.
public_url = "https://panel.example.com"
web_dir = "../apps/web/dist"
trust_proxy = false
cors_origins = []

[security]
# Empty auto-generates and persists a secret in SQLite. Override with XEKIPANEL_MASTER_JWT_SECRET.
jwt_secret = ""
token_ttl_hours = 12
login_rate_limit_max = 10
login_rate_limit_window_minutes = 5

[database]
driver = "sqlite"
path = "../data/xekipanel.db"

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
binary_dir = "../apps/master/agent-dist"

[tasks]
scheduler_interval_seconds = 15
execution_history_limit = 200

[apps]
# "remote" fetches a single JSON catalog from remote_url; "local" reads local_path directly.
source = "remote"
remote_url = "https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/catalog/apps.json"
local_path = "../catalog/apps.json"
timeout_seconds = 10
cache_ttl_seconds = 300

[certificates]
# Use the ACME staging directory while testing:
# https://acme-staging-v02.api.letsencrypt.org/directory
directory_url = "https://acme-v02.api.letsencrypt.org/directory"
email = ""
renew_before_days = 30
check_interval_hours = 12
propagation_timeout_seconds = 120
propagation_poll_seconds = 5

[alerts]
# Alert evaluation is disabled by default.
enabled = false
evaluation_interval_seconds = 5

[log]
level = "info"
```

Key environment variables:

| Variable | Description |
| --- | --- |
| `XEKIPANEL_MASTER_CONFIG` | Path to the Master TOML config (default `config/master.toml`) |
| `XEKIPANEL_MASTER_JWT_SECRET` | JWT secret override (≥ 32 characters) |
| `XEKIPANEL_MASTER_PUBLIC_URL` | Public URL override used in install commands |
| `XEKIPANEL_APPS_SOURCE` | `remote` or `local` app catalog source |
| `XEKIPANEL_APPS_LOCAL_PATH` | Local app catalog path when source is `local` |
| `XEKIPANEL_ADMIN_USERNAME` / `XEKIPANEL_ADMIN_PASSWORD` | Bootstrap an admin at startup if it does not exist |

### Agent: `/etc/xekipanel/agent.toml`

Generated by the install script; keep this file root-owned with mode `0600`:

```toml
[server]
url = "https://panel.example.com"
insecure_skip_verify = false

[agent]
name = ""
data_dir = "/var/lib/xekipanel-agent"
heartbeat_interval_seconds = 15
telemetry_interval_seconds = 1

[pty]
enabled = true
shell = "/bin/bash"
max_sessions = 8

[files]
root = "/"
max_edit_bytes = 2097152
trash_dir = "/var/lib/xekipanel-agent/trash"

[docker]
enabled = true
socket = "unix:///var/run/docker.sock"
compose_dir = "/var/lib/xekipanel-agent/compose"
command_timeout_seconds = 300

[sites]
enabled = true
engine = "nginx" # nginx | openresty | caddy
data_dir = "/var/lib/xekipanel-agent/sites"
http_port = 80
https_port = 443
nginx_image = "nginx:1.27-alpine"
openresty_image = "openresty/openresty:alpine"
caddy_image = "caddy:2-alpine"

[databases]
enabled = true
backup_dir = "/var/lib/xekipanel-agent/db-backups"

[ssh]
enabled = true
config_path = "/etc/ssh/sshd_config"
dropin_dir = "/etc/ssh/sshd_config.d"

[services]
enabled = true
command_timeout_seconds = 60

[log]
level = "info"

[auth]
registration_token = ""
```

### Docker Compose `.env`

```dotenv
XEKIPANEL_PORT=8080
XEKIPANEL_ADMIN_USERNAME=admin
XEKIPANEL_ADMIN_PASSWORD=change-this-to-a-long-password
XEKIPANEL_MASTER_PUBLIC_URL=https://panel.example.com
XEKIPANEL_MASTER_JWT_SECRET=
```

## Testing & Verification

```bash
pnpm verify                  # typecheck + protocol/master tests + Go tests + builds
pnpm test                    # protocol + master + agent tests
pnpm e2e                     # build and run Master + real Agent E2E smoke test
E2E_SKIP_BUILD=1 pnpm e2e    # reuse existing build artifacts
```

## Uninstall

```bash
# Uninstall the panel (systemd units + Docker stack/container; data volumes preserved)
sudo bash scripts/uninstall-panel.sh

# Also remove Docker volumes/images and the systemd install/data directories
sudo bash scripts/uninstall-panel.sh --purge --install-dir /opt/xekipanel --data-dir /var/lib/xekipanel

# Uninstall an Agent (also cleans Docker resources created by it; use --keep-containers to keep them)
sudo sh scripts/uninstall-agent.sh

# Preview without changing the system
bash scripts/uninstall-panel.sh --dry-run --purge
bash scripts/uninstall-agent.sh --dry-run
```

`/uninstall.sh` served by Master runs the Agent uninstall flow directly. See `scripts/uninstall-panel.sh --help` and `scripts/uninstall-agent.sh --help` for all options.

## Security Notes

- Change the default admin password immediately and use HTTPS with `server.public_url`.
- Secrets (JWT secret, TOTP secrets, alert channel configs, backup S3 keys, certificate private keys) are stored in the Master SQLite database. Protect `data/xekipanel.db` and backups accordingly.
- Alert evaluation is off by default. Enable it in `[alerts]` and configure channels before expecting notifications.
- Firewall/SSH changes can interrupt active access. Keep an out-of-band console available when changing SSH authentication settings or enabling a firewall.
- Some features require root on the node (websites, SSH hardening, database/app store Docker operations).

## License

[MIT](LICENSE)
