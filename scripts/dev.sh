#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"

pnpm build:protocol

if [ ! -f config/master.toml ]; then
  cp config/master.example.toml config/master.toml
fi

echo "master: http://127.0.0.1:8080  |  web: http://127.0.0.1:5173"
echo "create an admin first if needed: pnpm admin:create -- admin '<password>'"

MASTER_PID=""
WEB_PID=""
cleanup() {
  [ -n "${MASTER_PID}" ] && kill "${MASTER_PID}" 2>/dev/null || true
  [ -n "${WEB_PID}" ] && kill "${WEB_PID}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

pnpm --filter @xekipanel/master dev &
MASTER_PID=$!
pnpm --filter @xekipanel/web dev &
WEB_PID=$!

wait -n "${MASTER_PID}" "${WEB_PID}"
