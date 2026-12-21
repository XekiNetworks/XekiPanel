# XekiPanel

**Master–Agent 架构的 Linux 服务器管理面板。**

[English](README.md) | 简体中文

XekiPanel 是一个自托管的分布式 Linux 服务器运维面板。部署一个 Master（API + Web UI），并在每台被管服务器安装轻量级 Go Agent。Agent 通过 Socket.IO v4 主动向外建立连接，被管节点无需为面板开放任何入站端口。

## Features / 功能特性

- **节点与监控** — 一行命令安装 Agent（`amd64`/`arm64`），主动出站连接，实时遥测、历史趋势、进程与端口查看。
- **终端与文件** — 多标签 PTY 终端、Monaco 编辑器、流式上传/下载、压缩解压、回收站、chmod/chown；支持多选批量下载/压缩/改权限/改所有者/移入回收站。
- **Docker 与任务** — 容器、镜像、网络、数据卷与 Compose 项目管理；Cron Shell/URL 计划任务与执行历史。
- **网站与 SSL** — Docker 化 Nginx/OpenResty/Caddy 运行时，静态站点/反向代理与配置校验回滚；ACME HTTP-01、DNS-01（Cloudflare/阿里云/DNSPod）、手动 DNS、上传、自动续期与分发；删除运行时保留站点数据。
- **数据库** — Docker MySQL/MariaDB/PostgreSQL/Redis 与外部连接；数据库/用户管理与备份。
- **应用商店** — 单一 JSON 目录（`remote`/`local`）、参数化 Compose 模板与按节点安装/卸载。
- **权限与安全** — `admin`/`operator`/`viewer` RBAC、TOTP 两步验证、审计日志、`ufw`/`firewalld` 规则与带校验回滚的 SSH 加固。
- **告警** — 默认关闭；支持阈值、持续秒数、静默窗口、事件，Webhook（HMAC）、钉钉、飞书、企业微信与邮件渠道。
- **备份与批量操作** — S3 兼容存储库归档节点目录；多节点批量执行与文件分发（≤ 5 MB）。
- **Agent 生命周期** — 带 SHA-256 校验的远程热更新，以及面板/Agent 独立卸载脚本。
- **守护服务（OpenRC）** — 管理现有 OpenRC 服务（状态、启停/重启、运行级别），并可定义自定义守护进程生成 `xekipanel-*` OpenRC 服务托管，支持自动重启与独立日志。

## 快速开始

环境要求：默认的脚本化 Docker 部署需要 Docker Engine 与 Compose 插件；本地开发或 systemd 脚本模式还需要 Node.js ≥ 22.12、pnpm 12 与 Go ≥ 1.26。

### 本地开发

```bash
pnpm install
pnpm build:protocol

# 方式一：启动时通过环境变量初始化管理员
XEKIPANEL_ADMIN_USERNAME=admin XEKIPANEL_ADMIN_PASSWORD='ChangeMe-Admin-123' pnpm dev

# 方式二：先创建管理员，再启动
pnpm admin:create -- admin 'ChangeMe-Admin-123'
pnpm dev
```

`pnpm dev` 会启动：

- Master API / Socket.IO：`http://127.0.0.1:8080`
- Web 开发服务器：`http://127.0.0.1:5173`

### 生产部署（安装脚本）

生产环境直接从 GitHub raw 拉取独立安装脚本执行，无需预先 `git clone`。脚本会在 `/opt/xekipanel` 创建托管部署目录，拉取预构建的 GHCR 多架构镜像（`ghcr.io/xekinetworks/xekipanel:latest`，含 `amd64` + `arm64`），再通过 Docker Compose 启动——安装机上不构建镜像。脚本会等待 `/api/health` 健康检查通过并输出面板地址；镜像内已内置两个架构的 Agent 二进制（`xekipanel-agent-linux-amd64` / `xekipanel-agent-linux-arm64` 及 SHA-256 文件），无需额外提供预编译文件：

```bash
curl -fsSL https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/scripts/install-panel.sh \
  | sudo bash -s -- \
    --public-url https://panel.example.com \
    --admin-password 'ChangeMe-Admin-123'
```

使用 systemd 模式部署（源码构建、`xekipanel.service` 服务、配置位于 `/etc/xekipanel-panel/master.toml`、数据位于 `/var/lib/xekipanel`）：

```bash
curl -fsSL https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/scripts/install-panel.sh \
  | sudo bash -s -- \
    --mode systemd \
    --public-url https://panel.example.com \
    --admin-password 'ChangeMe-Admin-123'
```

常用选项：

- `--mode docker|systemd` — Docker Compose（默认）或从源码构建并安装为 `xekipanel.service` systemd 服务。
- `--port 8080` — Docker 映射的宿主机端口，或 systemd 模式下 Master 的监听端口。
- `--public-url https://panel.example.com` — 生成 Agent 安装命令时使用的公网地址。
- `--admin-username admin` / `--admin-password ...` — 初始管理员；在交互终端未传密码时会安全提示输入。
- `--install-dir /opt/xekipanel` — 托管部署目录。Docker 模式在此目录写入 Compose 文件并拉取 GHCR 镜像，不下载或构建源码镜像。
- `--image ghcr.io/xekinetworks/xekipanel:latest` / `--image-tag TAG` — 覆盖 Docker 模式使用的 GHCR 镜像或标签。默认映射：`--ref main` → `latest`，`vX.Y.Z` → `X.Y.Z`，其他 ref → 净化后的标签（完整 commit SHA → `sha-<short>`）。
- `--data-dir /var/lib/xekipanel` — systemd 模式的 SQLite 数据目录。
- `--ref main` — 要下载的分支或标签归档。
- `-y, --yes` — 自动安装缺失的 Docker/Compose（Docker 模式）或 Node.js ≥ 22.12、pnpm、Go ≥ 1.26、curl/tar 与系统工具（systemd 模式），不再询问。
- `--dry-run` — 仅预览将执行的操作，不修改系统。

Docker 模式缺少 Docker（或 Compose 插件），或 systemd 模式缺少/版本过低的构建环境时，安装脚本会列出缺失项并询问是否自动安装；非交互环境请传入 `--yes`（或设置 `XEKIPANEL_AUTO_INSTALL=1`）。

安装脚本可重复执行以调整配置并重新构建已有部署：Docker 模式会保留 `deploy/.env` 中已有的值（仅显式传入的选项覆盖）；systemd 模式会保留已有的 `/etc/xekipanel-panel/master.toml`。在本地源码仓库中也可以直接执行 `sudo bash scripts/install-panel.sh` 或传入 `--source-dir .` 使用本地源码而不下载归档。

### 生产构建（手动）

源码手动构建备选方式——安装脚本的 systemd 模式已自动完成此构建与服务注册：

```bash
pnpm build:all
pnpm admin:create -- admin 'ChangeMe-Admin-123'
node apps/master/dist/main.js
```

Master 会从 `apps/web/dist` 托管构建后的 Web UI，从 `apps/master/agent-dist` 提供 Agent 二进制，并暴露 `/install.sh` 与 `/uninstall.sh` 安装/卸载脚本。

### Docker Compose

```bash
cd deploy
cp .env.example .env
# 编辑 deploy/.env：至少设置 XEKIPANEL_ADMIN_PASSWORD 与 XEKIPANEL_MASTER_PUBLIC_URL
docker compose up -d --build
```

## 添加节点

在 Web UI 的节点总览点击 **添加节点**，生成一次性安装命令：

```bash
curl -fsSL 'https://panel.example.com/install.sh?token=<one-time-token>' | sudo sh
```

安装脚本会识别架构并下载二进制、校验 SHA-256、安装 `/usr/local/bin/xekipanel-agent`、写入 `/etc/xekipanel/agent.toml`（`0600`），并按节点初始化系统注册 Agent：systemd 主机注册 `xekipanel-agent.service`，OpenRC 主机（如 Alpine）注册 `/etc/init.d/xekipanel-agent`，日志写入 `/var/log/xekipanel-agent.log`。没有 sudo 的环境可在 root shell 中直接执行上述命令。注册完成后一次性令牌会从配置中清除，节点凭证保存在 `/var/lib/xekipanel-agent/credentials.toml`（`0600`）。

> 请将 `config/master.toml` 的 `server.public_url`（或 `XEKIPANEL_MASTER_PUBLIC_URL`）设置为浏览器与被管节点都能访问的 HTTPS 地址。生产环境建议在 Master 前置 TLS 反向代理，并为 `/socket.io/` 转发 WebSocket Upgrade 与长连接超时。

## 配置示例

### Master：`config/master.toml`

相对路径以配置文件所在目录为基准解析；未知字段与越界值会在启动时直接报错。

```toml
[server]
host = "0.0.0.0"
port = 8080
# 安装命令与链接使用的公网地址；留空时根据请求 Host 推导。
public_url = "https://panel.example.com"
web_dir = "../apps/web/dist"
trust_proxy = false
cors_origins = []

[security]
# 留空则自动生成并持久化到 SQLite；可用 XEKIPANEL_MASTER_JWT_SECRET 覆盖。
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
# "remote" 从 remote_url 拉取单一 JSON 目录；"local" 直接读取 local_path。
source = "remote"
remote_url = "https://raw.githubusercontent.com/XekiNetworks/XekiPanel/main/catalog/apps.json"
local_path = "../catalog/apps.json"
timeout_seconds = 10
cache_ttl_seconds = 300

[certificates]
# 联调阶段可使用 ACME staging 目录：
# https://acme-staging-v02.api.letsencrypt.org/directory
directory_url = "https://acme-v02.api.letsencrypt.org/directory"
email = ""
renew_before_days = 30
check_interval_hours = 12
propagation_timeout_seconds = 120
propagation_poll_seconds = 5

[alerts]
# 告警评估默认关闭。
enabled = false
evaluation_interval_seconds = 5

[log]
level = "info"
```

常用环境变量：

| 变量 | 说明 |
| --- | --- |
| `XEKIPANEL_MASTER_CONFIG` | Master TOML 配置文件路径（默认 `config/master.toml`） |
| `XEKIPANEL_MASTER_JWT_SECRET` | JWT 密钥覆盖（至少 32 个字符） |
| `XEKIPANEL_MASTER_PUBLIC_URL` | 安装命令使用的公网地址覆盖 |
| `XEKIPANEL_APPS_SOURCE` | 应用目录来源：`remote` 或 `local` |
| `XEKIPANEL_APPS_LOCAL_PATH` | 来源为 `local` 时的本地目录路径 |
| `XEKIPANEL_ADMIN_USERNAME` / `XEKIPANEL_ADMIN_PASSWORD` | 启动时若管理员不存在则自动创建 |

### Agent：`/etc/xekipanel/agent.toml`

由安装脚本生成，建议保持 root 所有、权限 `0600`：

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

## 测试与验证

```bash
pnpm verify                  # 类型检查 + protocol/master 单测 + Go 单测 + 构建
pnpm test                    # protocol + master + agent 测试
pnpm e2e                     # 构建并运行真实 Master + Agent 端到端冒烟测试
E2E_SKIP_BUILD=1 pnpm e2e    # 复用已有构建产物
```

## 卸载

```bash
# 卸载面板（停止/移除 systemd 单元与 Docker 栈/容器，默认保留数据卷）
sudo bash scripts/uninstall-panel.sh

# 同时清理 Docker 数据卷/镜像，并删除 systemd 模式的安装目录与数据目录
sudo bash scripts/uninstall-panel.sh --purge --install-dir /opt/xekipanel --data-dir /var/lib/xekipanel

# 卸载 Agent（同时清理其创建的 Docker 资源；--keep-containers 可保留）
sudo sh scripts/uninstall-agent.sh

# 仅预览操作，不修改系统
bash scripts/uninstall-panel.sh --dry-run --purge
bash scripts/uninstall-agent.sh --dry-run
```

Master 提供的 `/uninstall.sh` 直接执行 Agent 卸载流程。完整参数请查看 `scripts/uninstall-panel.sh --help` 与 `scripts/uninstall-agent.sh --help`。

## 安全说明

- 首次登录后立即修改默认管理员密码，并使用 HTTPS 与 `server.public_url`。
- JWT 密钥、TOTP 密钥、告警渠道配置、S3 备份密钥、证书私钥等敏感信息保存在 Master SQLite 数据库中，请妥善保护 `data/xekipanel.db` 及其备份。
- 告警评估默认关闭，需在 `[alerts]` 中启用并配置通知渠道后才会发送告警。
- 防火墙与 SSH 配置变更可能影响当前连接；修改 SSH 登录策略或启用防火墙时，请确保保留可用的带外控制台。
- 部分功能需要节点上的 root 权限（网站运行时、SSH 加固、数据库/应用商店 Docker 操作）。

## 许可证

[MIT](LICENSE)
