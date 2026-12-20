package docker

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/api/types/container"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

var composeNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)

type ComposeService struct {
	Name        string `json:"name"`
	ContainerID string `json:"containerId"`
	State       string `json:"state"`
	Status      string `json:"status"`
}

type ComposeProject struct {
	Name       string           `json:"name"`
	Status     string           `json:"status"`
	Services   []ComposeService `json:"services"`
	ConfigFile string           `json:"configFile"`
	WorkingDir string           `json:"workingDir"`
}

type ComposeResult struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
}

type cappedOutput struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *cappedOutput) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.limit <= 0 {
		c.limit = 1024 * 1024
	}
	remaining := c.limit - c.buf.Len()
	if remaining > 0 {
		if len(p) > remaining {
			c.buf.Write(p[:remaining])
			c.truncated = true
		} else {
			c.buf.Write(p)
		}
	} else if len(p) > 0 {
		c.truncated = true
	}
	return len(p), nil
}

func (c *cappedOutput) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

func (m *Manager) managedComposeFile(name string) string {
	return filepath.Join(m.cfg.ComposeDir, name, "docker-compose.yml")
}

func (m *Manager) ListComposeProjects() ([]ComposeProject, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return nil, err
	}
	summaries, err := cli.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return nil, m.mapError(err)
	}
	projects := make(map[string]*ComposeProject)
	for _, summary := range summaries {
		project := summary.Labels[composeProjectLabel]
		if project == "" {
			continue
		}
		item, exists := projects[project]
		if !exists {
			item = &ComposeProject{Name: project, Services: []ComposeService{}}
			if files := strings.TrimSpace(summary.Labels[composeFilesLabel]); files != "" {
				item.ConfigFile = strings.TrimSpace(strings.Split(files, ",")[0])
			}
			item.WorkingDir = summary.Labels[composeDirLabel]
			projects[project] = item
		}
		serviceName := summary.Labels[composeServiceLabel]
		if serviceName == "" {
			serviceName = containerName(summary)
		}
		item.Services = append(item.Services, ComposeService{
			Name:        serviceName,
			ContainerID: summary.ID,
			State:       string(summary.State),
			Status:      summary.Status,
		})
	}

	// Projects previously deployed from the panel remain listed after `down` removed their containers.
	if entries, readErr := os.ReadDir(m.cfg.ComposeDir); readErr == nil {
		for _, entry := range entries {
			if !entry.IsDir() || !composeNamePattern.MatchString(entry.Name()) {
				continue
			}
			name := entry.Name()
			file := m.managedComposeFile(name)
			if _, statErr := os.Stat(file); statErr != nil {
				continue
			}
			item, exists := projects[name]
			if !exists {
				item = &ComposeProject{Name: name, Services: []ComposeService{}, WorkingDir: filepath.Dir(file)}
				projects[name] = item
			}
			item.ConfigFile = file
			item.WorkingDir = filepath.Dir(file)
		}
	}

	items := make([]ComposeProject, 0, len(projects))
	for _, project := range projects {
		running := 0
		for _, service := range project.Services {
			if service.State == "running" {
				running++
			}
		}
		switch {
		case len(project.Services) > 0 && running == len(project.Services):
			project.Status = "running"
		case running > 0:
			project.Status = "partial"
		default:
			project.Status = "stopped"
		}
		sort.SliceStable(project.Services, func(i, j int) bool { return project.Services[i].Name < project.Services[j].Name })
		items = append(items, *project)
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

func validComposeName(name string) error {
	if !composeNamePattern.MatchString(name) {
		return apperr.New("invalid_params", "Compose 项目名仅允许小写字母、数字、下划线和短横线")
	}
	return nil
}

func (m *Manager) resolveComposeFile(name string) (string, error) {
	managed := m.managedComposeFile(name)
	if info, err := os.Stat(managed); err == nil && info.Mode().IsRegular() {
		return managed, nil
	}
	projects, err := m.ListComposeProjects()
	if err != nil {
		return "", err
	}
	for _, project := range projects {
		if project.Name == name && project.ConfigFile != "" {
			if info, statErr := os.Stat(project.ConfigFile); statErr == nil && info.Mode().IsRegular() {
				return project.ConfigFile, nil
			}
		}
	}
	return "", apperr.New("not_found", "未找到 Compose 项目文件")
}

func (m *Manager) ReadComposeFile(name string) (string, error) {
	if err := validComposeName(name); err != nil {
		return "", err
	}
	file, err := m.resolveComposeFile(name)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(file)
	if err != nil {
		return "", apperr.New("not_found", "未找到 Compose 文件")
	}
	if info.Size() > 256*1024 {
		return "", apperr.New("file_too_large", "Compose 文件过大")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return "", apperr.New("filesystem_error", "无法读取 Compose 文件")
	}
	return string(raw), nil
}

func lastOutput(output string, max int) string {
	output = strings.TrimSpace(output)
	if len(output) <= max {
		return output
	}
	return "…" + output[len(output)-max:]
}

func (m *Manager) runCompose(name string, args ...string) (ComposeResult, error) {
	if err := validComposeName(name); err != nil {
		return ComposeResult{}, err
	}
	file, err := m.resolveComposeFile(name)
	if err != nil {
		return ComposeResult{}, err
	}
	dockerBin, err := exec.LookPath("docker")
	if err != nil {
		return ComposeResult{}, apperr.New("compose_unavailable", "节点未安装 docker compose 插件或 docker 命令")
	}
	timeout := time.Duration(m.cfg.CommandTimeoutSecs) * time.Second
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	commandArgs := append([]string{"compose", "-p", name, "-f", file}, args...)
	cmd := exec.CommandContext(ctx, dockerBin, commandArgs...)
	cmd.Env = append(os.Environ(), "DOCKER_HOST="+m.cfg.Socket)
	output := &cappedOutput{limit: 1024 * 1024}
	cmd.Stdout = output
	cmd.Stderr = output
	err = cmd.Run()
	text := output.String()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ComposeResult{}, apperr.New("compose_timeout", "Compose 执行超时: "+lastOutput(text, 800))
	}
	if err != nil {
		message := lastOutput(text, 1000)
		if message == "" {
			message = err.Error()
		}
		return ComposeResult{}, apperr.New("compose_failed", "Compose 执行失败: "+message)
	}
	if output.truncated {
		text += "\n[xekipanel] 输出过长，已截断"
	}
	return ComposeResult{OK: true, Output: lastOutput(text, 8000)}, nil
}

func (m *Manager) DeployCompose(name, content string) (ComposeResult, error) {
	if err := validComposeName(name); err != nil {
		return ComposeResult{}, err
	}
	if strings.TrimSpace(content) == "" {
		return ComposeResult{}, apperr.New("invalid_params", "Compose 内容不能为空")
	}
	if len(content) > 200*1024 {
		return ComposeResult{}, apperr.New("invalid_params", "Compose 文件过大")
	}
	dir := filepath.Join(m.cfg.ComposeDir, name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return ComposeResult{}, apperr.New("filesystem_error", "无法创建 Compose 项目目录")
	}
	tmp, err := os.CreateTemp(dir, ".compose-*")
	if err != nil {
		return ComposeResult{}, apperr.New("filesystem_error", "无法写入 Compose 文件")
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if _, err := tmp.WriteString(content); err != nil {
		cleanup()
		return ComposeResult{}, apperr.New("filesystem_error", "无法写入 Compose 文件")
	}
	if err := tmp.Chmod(0o600); err != nil {
		cleanup()
		return ComposeResult{}, apperr.New("filesystem_error", "无法设置 Compose 文件权限")
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return ComposeResult{}, apperr.New("filesystem_error", "无法写入 Compose 文件")
	}
	if err := os.Rename(tmpName, m.managedComposeFile(name)); err != nil {
		cleanup()
		return ComposeResult{}, apperr.New("filesystem_error", "无法保存 Compose 文件")
	}
	return m.runCompose(name, "up", "-d", "--remove-orphans")
}

func (m *Manager) UpCompose(name string) (ComposeResult, error) {
	return m.runCompose(name, "up", "-d", "--remove-orphans")
}

func (m *Manager) StopCompose(name string) (ComposeResult, error) {
	return m.runCompose(name, "stop")
}

func (m *Manager) DownCompose(name string) (ComposeResult, error) {
	return m.runCompose(name, "down", "--remove-orphans")
}
