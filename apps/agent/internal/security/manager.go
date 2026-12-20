package security

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

type Manager struct {
	sshCfg   config.SSHConfig
	logger   *slog.Logger
	runCmd   func(ctx context.Context, name string, args ...string) (string, error)
	lookPath func(file string) (string, error)
}

func NewManager(cfg config.SSHConfig, logger *slog.Logger) *Manager {
	return &Manager{
		sshCfg:   cfg,
		logger:   logger,
		runCmd:   defaultRun,
		lookPath: exec.LookPath,
	}
}

func defaultRun(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C", "LANG=C")
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func (m *Manager) run(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return m.runCmd(ctx, name, args...)
}

func (m *Manager) commandOutput(name string, args ...string) (string, error) {
	out, err := m.run(name, args...)
	if err != nil {
		message := strings.TrimSpace(out)
		if message == "" {
			message = err.Error()
		}
		if len(message) > 600 {
			message = message[:600] + "…"
		}
		return out, apperr.New("command_failed", "命令执行失败: "+message)
	}
	return out, nil
}
