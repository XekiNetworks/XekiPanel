#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(node -p "require('${ROOT}/package.json').version")"
OUT_DIR="${ROOT}/apps/master/agent-dist"

mkdir -p "${OUT_DIR}"
cd "${ROOT}/apps/agent"

for ARCH in amd64 arm64; do
  TARGET="${OUT_DIR}/xekipanel-agent-linux-${ARCH}"
  echo "building ${TARGET} (version ${VERSION})"
  CGO_ENABLED=0 GOOS=linux GOARCH="${ARCH}" \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
    -o "${TARGET}" ./cmd/xekipanel-agent
  (cd "${OUT_DIR}" && sha256sum "xekipanel-agent-linux-${ARCH}" | awk '{print $1}' > "xekipanel-agent-linux-${ARCH}.sha256")
done

ls -lh "${OUT_DIR}"/xekipanel-agent-linux-* "${OUT_DIR}"/*.sha256
