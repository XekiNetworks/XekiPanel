package docker

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

type logSession struct {
	cancel context.CancelFunc
	close  func() error
}

type execSession struct {
	execID string
	conn   net.Conn
	close  func()
	closed bool
}

type Manager struct {
	cfg     config.DockerConfig
	logger  *slog.Logger
	initErr error
	cli     *client.Client

	statsMu   sync.Mutex
	statsPrev map[string]cpuSnapshot

	logsMu sync.Mutex
	logs   map[string]*logSession

	execMu sync.Mutex
	execs  map[string]*execSession
}

type cpuSnapshot struct {
	cpuTotal uint64
	system   uint64
}

func NewManager(cfg config.DockerConfig, logger *slog.Logger) *Manager {
	m := &Manager{
		cfg:       cfg,
		logger:    logger,
		statsPrev: make(map[string]cpuSnapshot),
		logs:      make(map[string]*logSession),
		execs:     make(map[string]*execSession),
	}
	if !cfg.Enabled {
		m.initErr = apperr.New("docker_unavailable", "节点未启用 Docker 管理")
		return m
	}
	cli, err := client.NewClientWithOpts(client.WithHost(cfg.Socket), client.WithAPIVersionNegotiation())
	if err != nil {
		m.initErr = apperr.New("docker_unavailable", "无法初始化 Docker 客户端: "+err.Error())
		return m
	}
	m.cli = cli
	return m
}

func (m *Manager) client() (*client.Client, error) {
	if m.cli == nil {
		if m.initErr != nil {
			return nil, m.initErr
		}
		return nil, apperr.New("docker_unavailable", "Docker 服务不可用")
	}
	return m.cli, nil
}

func (m *Manager) quickContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 20*time.Second)
}

func (m *Manager) mapError(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	switch {
	case errdefs.IsNotFound(err):
		return apperr.New("not_found", "Docker 资源不存在")
	case errdefs.IsConflict(err):
		return apperr.New("docker_conflict", cleanDockerMessage(err))
	case errdefs.IsInvalidParameter(err):
		return apperr.New("invalid_params", cleanDockerMessage(err))
	case errdefs.IsUnauthorized(err), errdefs.IsForbidden(err):
		return apperr.New("permission_denied", "Docker 权限不足")
	case errdefs.IsUnavailable(err), isConnectionError(err):
		return apperr.New("docker_unavailable", "Docker 服务不可用，请确认 Docker 已启动且 Agent 有权访问 Socket")
	default:
		message := cleanDockerMessage(err)
		if message == "" {
			message = "Docker 操作失败"
		}
		return apperr.New("docker_error", message)
	}
}

func isConnectionError(err error) bool {
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	if errors.Is(err, os.ErrNotExist) {
		return true
	}
	message := strings.ToLower(err.Error())
	for _, fragment := range []string{
		"cannot connect to the docker daemon",
		"connection refused",
		"no such file or directory",
		"dial unix",
		"error during connect",
		"client is newer than server",
	} {
		if strings.Contains(message, fragment) {
			return true
		}
	}
	return false
}

func cleanDockerMessage(err error) string {
	if err == nil {
		return ""
	}
	text := strings.TrimSpace(err.Error())
	// Docker client errors are wrapped like "Error response from daemon: ..."; keep the actionable tail.
	text = strings.TrimPrefix(text, "Error response from daemon: ")
	if len(text) > 500 {
		text = text[:500] + "…"
	}
	return text
}

func (m *Manager) Close() {
	m.closeLogs()
	m.closeExecs()
	if m.cli != nil {
		_ = m.cli.Close()
	}
}

func (m *Manager) Socket() string { return m.cfg.Socket }
