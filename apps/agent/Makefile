VERSION ?= 0.1.0
LDFLAGS := -s -w -X main.version=$(VERSION)

.PHONY: build build-amd64 build-arm64 test

build: build-amd64 build-arm64

build-amd64:
	mkdir -p bin
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/xekipanel-agent-linux-amd64 ./cmd/xekipanel-agent
	sha256sum bin/xekipanel-agent-linux-amd64 | awk '{print $$1}' > bin/xekipanel-agent-linux-amd64.sha256

build-arm64:
	mkdir -p bin
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/xekipanel-agent-linux-arm64 ./cmd/xekipanel-agent
	sha256sum bin/xekipanel-agent-linux-arm64 | awk '{print $$1}' > bin/xekipanel-agent-linux-arm64.sha256

test:
	go test ./...
