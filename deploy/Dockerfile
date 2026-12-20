# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:24-bookworm-slim
ARG GO_IMAGE=golang:1.26-bookworm

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS agent-builder
ARG VERSION=0.1.0
WORKDIR /src/apps/agent
COPY apps/agent/go.mod apps/agent/go.sum ./
RUN go mod download
COPY apps/agent/ ./
RUN set -eu; \
    mkdir -p /out; \
    for arch in amd64 arm64; do \
      CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath \
        -ldflags "-s -w -X main.version=${VERSION}" \
        -o "/out/xekipanel-agent-linux-${arch}" ./cmd/xekipanel-agent; \
      (cd /out && sha256sum "xekipanel-agent-linux-${arch}" | awk '{print $1}' > "xekipanel-agent-linux-${arch}.sha256"); \
    done

FROM ${NODE_IMAGE} AS node-builder
ARG VERSION=0.1.0
WORKDIR /src
RUN npm install -g pnpm@12.28.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/master/package.json apps/master/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/protocol/package.json packages/protocol/package.json
RUN pnpm install --frozen-lockfile
COPY packages/protocol packages/protocol
COPY apps/master apps/master
COPY apps/web apps/web
RUN pnpm --filter @xekipanel/protocol build \
    && pnpm --filter @xekipanel/master build \
    && pnpm --filter @xekipanel/web build

# Install only master + protocol production dependencies into an isolated tree.
RUN mkdir -p /prod/apps/master /prod/packages/protocol \
    && cp package.json pnpm-lock.yaml pnpm-workspace.yaml /prod/ \
    && cp apps/master/package.json /prod/apps/master/package.json \
    && cp packages/protocol/package.json /prod/packages/protocol/package.json \
    && cd /prod && pnpm install --prod --filter @xekipanel/master... --frozen-lockfile

FROM ${NODE_IMAGE} AS runtime
ARG VERSION=0.1.0
ENV NODE_ENV=production \
    XEKIPANEL_MASTER_CONFIG=/app/config/master.toml
WORKDIR /app

COPY --from=node-builder /prod/node_modules ./node_modules
COPY --from=node-builder /prod/apps/master/node_modules ./apps/master/node_modules
COPY --from=node-builder /prod/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=node-builder /src/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=node-builder /src/packages/protocol/dist ./packages/protocol/dist
COPY --from=node-builder /src/apps/master/package.json ./apps/master/package.json
COPY --from=node-builder /src/apps/master/dist ./apps/master/dist
COPY --from=node-builder /src/apps/web/dist ./web
COPY --from=agent-builder /out/ ./agent-dist/
COPY catalog/apps.json ./catalog/apps.json
COPY deploy/config/master.toml ./config/master.toml

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 8080
VOLUME ["/app/data"]

HEALTHCHECK --interval=15s --timeout=4s --start-period=15s --retries=4 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/master/dist/main.js"]
