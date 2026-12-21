package services

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	osuser "os/user"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

const (
	BackendOpenRC   = "openrc"
	BackendNone     = "none"
	SelfServiceName = "xekipanel-agent"
	customPrefix    = "xekipanel-"
	managedMarker   = "# xekipanel-managed: "
)

const maxCommandOutput = 64 * 1024

var (
	serviceNamePattern = regexp.MustCompile(`^[A-Za-z0-9_.@][A-Za-z0-9_.@-]*$`)
	customNamePattern  = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
	usernamePattern    = regexp.MustCompile(`^[a-z_][a-z0-9_-]*$`)
	envKeyPattern      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

var editableRunlevels = []string{"boot", "default", "nonetwork", "single"}
var knownRunlevels = map[string]bool{
	"sysinit": true, "boot": true, "default": true, "nonetwork": true,
	"single": true, "shutdown": true, "hotplugged": true, "manual": true,
}

type ServiceItem struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Status      string   `json:"status"`
	Source      string   `json:"source"`
	Runlevels   []string `json:"runlevels"`
	CustomName  *string  `json:"customName"`
}

type Overview struct {
	Backend         string        `json:"backend"`
	Available       bool          `json:"available"`
	Reason          string        `json:"reason"`
	SuperviseDaemon bool          `json:"superviseDaemon"`
	Services        []ServiceItem `json:"services"`
	Total           int           `json:"total"`
}

type ActionResult struct {
	OK     bool   `json:"ok"`
	Name   string `json:"name"`
	Action string `json:"action"`
	Output string `json:"output"`
}

type RunlevelsResult struct {
	OK        bool     `json:"ok"`
	Name      string   `json:"name"`
	Runlevels []string `json:"runlevels"`
	Output    string   `json:"output"`
}

type limitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.limit - b.buf.Len()
	if remaining > 0 {
		if len(p) > remaining {
			b.buf.Write(p[:remaining])
			b.truncated = true
		} else {
			b.buf.Write(p)
		}
	} else if len(p) > 0 {
		b.truncated = true
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type Manager struct {
	cfg        config.ServicesConfig
	dataDir    string
	root       string
	initDir    string
	logger     *slog.Logger
	timeout    time.Duration
	runCmd     func(ctx context.Context, name string, args ...string) (string, error)
	lookPath   func(file string) (string, error)
	userExists func(username string) bool
	isOpenRC   func() bool
	mu         sync.Mutex
}

func NewManager(cfg config.ServicesConfig, dataDir string, logger *slog.Logger) *Manager {
	timeoutSecs := cfg.CommandTimeoutSecs
	if timeoutSecs <= 0 {
		timeoutSecs = 60
	}
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	return &Manager{
		cfg:        cfg,
		dataDir:    dataDir,
		root:       dataDir + "/services",
		initDir:    "/etc/init.d",
		logger:     logger,
		timeout:    time.Duration(timeoutSecs) * time.Second,
		runCmd:     defaultRun,
		lookPath:   exec.LookPath,
		userExists: func(username string) bool { _, err := osuser.Lookup(username); return err == nil },
		isOpenRC:   defaultIsOpenRC,
	}
}

func defaultIsOpenRC() bool {
	if _, err := os.Stat("/run/openrc/softlevel"); err == nil {
		return true
	}
	if info, err := os.Stat("/run/openrc"); err == nil && info.IsDir() {
		if _, err := os.Stat("/sbin/openrc-run"); err == nil {
			return true
		}
	}
	if data, err := os.ReadFile("/proc/1/comm"); err == nil {
		comm := strings.TrimSpace(string(data))
		if comm == "openrc-init" || comm == "openrc" {
			return true
		}
	}
	return false
}

func defaultRun(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C", "LANG=C")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 5 * time.Second
	output := &limitedBuffer{limit: maxCommandOutput}
	cmd.Stdout = output
	cmd.Stderr = output
	err := cmd.Run()
	if ctxErr := ctx.Err(); ctxErr != nil {
		return output.String(), ctxErr
	}
	return output.String(), err
}

func (m *Manager) runWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return m.runCmd(ctx, name, args...)
}

func (m *Manager) runRaw(name string, args ...string) (string, error) {
	return m.runWithTimeout(m.timeout, name, args...)
}

func truncateText(value string, max int) string {
	value = strings.TrimSpace(value)
	if len(value) <= max {
		return value
	}
	return value[:max] + "…"
}

func (m *Manager) runOK(name string, args ...string) (string, error) {
	out, err := m.runRaw(name, args...)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return out, apperr.New("command_timeout", fmt.Sprintf("命令执行超时（%s）", m.timeout))
		}
		message := truncateText(out, 600)
		if message == "" {
			message = err.Error()
		}
		return out, apperr.New("command_failed", "命令执行失败: "+message)
	}
	return out, nil
}

func (m *Manager) superviseAvailable() bool {
	_, err := m.lookPath("supervise-daemon")
	return err == nil
}

// backendReason reports why OpenRC control is unavailable, or "" when usable.
func (m *Manager) backendReason() string {
	if !m.cfg.Enabled {
		return "服务管理已在 Agent 配置中禁用"
	}
	for _, command := range []string{"rc-service", "rc-update", "rc-status"} {
		if _, err := m.lookPath(command); err != nil {
			return "节点未安装 OpenRC 命令（缺少 " + command + "）"
		}
	}
	if !m.isOpenRC() {
		return "节点未运行 OpenRC，本功能不可用"
	}
	return ""
}

func (m *Manager) requireBackend() (bool, error) {
	if reason := m.backendReason(); reason != "" {
		return false, apperr.New("backend_unavailable", reason)
	}
	return m.superviseAvailable(), nil
}

func validServiceName(name string) bool {
	return len(name) >= 1 && len(name) <= 128 && !strings.Contains(name, "..") && serviceNamePattern.MatchString(name)
}

func validCustomName(name string) bool {
	return customNamePattern.MatchString(name) && !strings.HasSuffix(name, "-") && name != "agent"
}

func rejectSelf(name string) error {
	if name == SelfServiceName {
		return apperr.New("permission_denied", "不能通过面板控制 Agent 自身的服务")
	}
	return nil
}

func parseServiceList(output string) []string {
	seen := map[string]bool{}
	var names []string
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimSpace(strings.TrimPrefix(line, "*"))
		fields := strings.Fields(line)
		if len(fields) != 1 {
			continue
		}
		name := fields[0]
		if !validServiceName(name) || seen[name] {
			continue
		}
		seen[name] = true
		names = append(names, name)
	}
	return names
}

func (m *Manager) runlevelsMap() (map[string][]string, error) {
	out, err := m.runOK("rc-update", "show", "-v")
	if err != nil {
		return nil, err
	}
	return parseRunlevelsShow(out), nil
}

func parseRunlevelsShow(output string) map[string][]string {
	result := map[string][]string{}
	add := func(service, level string) {
		if !validServiceName(service) || !knownRunlevels[level] {
			return
		}
		for _, existing := range result[service] {
			if existing == level {
				return
			}
		}
		result[service] = append(result[service], level)
	}
	for _, rawLine := range strings.Split(output, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if strings.Contains(line, "|") {
			left, right, _ := strings.Cut(line, "|")
			leftFields := strings.Fields(strings.TrimSuffix(strings.TrimSpace(left), ":"))
			rightFields := strings.Fields(strings.TrimSpace(right))
			if len(leftFields) == 1 && knownRunlevels[leftFields[0]] {
				for _, svc := range rightFields {
					add(svc, leftFields[0])
				}
				continue
			}
			if len(leftFields) == 1 && validServiceName(leftFields[0]) {
				for _, level := range rightFields {
					add(leftFields[0], strings.TrimSuffix(level, ":"))
				}
				continue
			}
			continue
		}
		if idx := strings.Index(line, ":"); idx >= 0 {
			levelFields := strings.Fields(strings.TrimSpace(line[:idx]))
			if len(levelFields) == 0 {
				continue
			}
			level := levelFields[len(levelFields)-1]
			if !knownRunlevels[level] {
				continue
			}
			for _, svc := range strings.Fields(strings.TrimSpace(line[idx+1:])) {
				if svc == "|" {
					continue
				}
				add(svc, level)
			}
			continue
		}
		fields := strings.Fields(line)
		if len(fields) >= 2 && knownRunlevels[fields[0]] {
			for _, svc := range fields[1:] {
				add(svc, fields[0])
			}
		}
	}
	return result
}

var rcStatusLinePattern = regexp.MustCompile(`^\s*(\S+)\s+\[\s*([A-Za-z]+)\s*\]\s*$`)

func normalizeStatusToken(token string) string {
	switch strings.ToLower(token) {
	case "started", "stopped", "starting", "stopping", "inactive", "crashed":
		return strings.ToLower(token)
	default:
		return "unknown"
	}
}

func normalizeStatusOutput(output string) string {
	lower := strings.ToLower(output)
	switch {
	case strings.Contains(lower, "status: stopping"):
		return "stopping"
	case strings.Contains(lower, "status: starting"):
		return "starting"
	case strings.Contains(lower, "status: crashed"), strings.Contains(lower, "status: unsupervised"):
		return "crashed"
	case strings.Contains(lower, "status: inactive"):
		return "inactive"
	case strings.Contains(lower, "status: started"):
		return "started"
	case strings.Contains(lower, "status: stopped"):
		return "stopped"
	default:
		return "unknown"
	}
}

func (m *Manager) serviceStatus(name string) string {
	out, _ := m.runWithTimeout(min(m.timeout, 10*time.Second), "rc-service", name, "status")
	return normalizeStatusOutput(out)
}

// serviceStatuses fetches all service states with a single rc-status call and only
// falls back to per-service checks for services missing from the batch output.
func (m *Manager) serviceStatuses(names []string) map[string]string {
	statuses := make(map[string]string, len(names))
	known := make(map[string]bool, len(names))
	for _, name := range names {
		known[name] = true
	}
	if out, err := m.runWithTimeout(min(m.timeout, 10*time.Second), "rc-status", "--all", "--servicelist"); err == nil {
		for _, line := range strings.Split(out, "\n") {
			match := rcStatusLinePattern.FindStringSubmatch(strings.TrimSpace(line))
			if match == nil {
				continue
			}
			name := match[1]
			name = strings.TrimSuffix(name, ":")
			if !known[name] {
				continue
			}
			statuses[name] = normalizeStatusToken(match[2])
		}
	}
	for _, name := range names {
		if _, ok := statuses[name]; !ok {
			statuses[name] = m.serviceStatus(name)
		}
	}
	return statuses
}

func (m *Manager) List() (Overview, error) {
	if reason := m.backendReason(); reason != "" {
		return Overview{
			Backend: BackendNone, Available: false, Reason: reason,
			SuperviseDaemon: false, Services: []ServiceItem{}, Total: 0,
		}, nil
	}
	out, err := m.runOK("rc-service", "--list")
	if err != nil {
		return Overview{}, err
	}
	levels, err := m.runlevelsMap()
	if err != nil {
		return Overview{}, err
	}
	customs := m.loadCustoms()
	namesSet := map[string]bool{}
	for _, name := range parseServiceList(out) {
		namesSet[name] = true
	}
	for suffix := range customs {
		namesSet[customPrefix+suffix] = true
	}
	names := make([]string, 0, len(namesSet))
	for name := range namesSet {
		names = append(names, name)
	}
	sort.Strings(names)
	statuses := m.serviceStatuses(names)

	items := make([]ServiceItem, 0, len(names))
	for _, name := range names {
		item := ServiceItem{
			Name:       name,
			Status:     statuses[name],
			Source:     "system",
			Runlevels:  levels[name],
			CustomName: nil,
		}
		if item.Runlevels == nil {
			item.Runlevels = []string{}
		}
		if strings.HasPrefix(name, customPrefix) {
			if def, ok := customs[strings.TrimPrefix(name, customPrefix)]; ok {
				item.Source = "custom"
				suffix := def.Name
				item.CustomName = &suffix
				item.Description = def.Description
			}
		}
		items = append(items, item)
	}
	return Overview{
		Backend: BackendOpenRC, Available: true, Reason: "",
		SuperviseDaemon: m.superviseAvailable(), Services: items, Total: len(items),
	}, nil
}

func (m *Manager) Action(name, action string) (ActionResult, error) {
	if !validServiceName(name) {
		return ActionResult{}, apperr.New("invalid_params", "服务名称无效")
	}
	switch action {
	case "start", "stop", "restart":
	default:
		return ActionResult{}, apperr.New("invalid_params", "不支持的服务操作")
	}
	if err := rejectSelf(name); err != nil {
		return ActionResult{}, err
	}
	if _, err := m.requireBackend(); err != nil {
		return ActionResult{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	out, err := m.runOK("rc-service", name, action)
	if err != nil {
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Name: name, Action: action, Output: truncateText(out, 8000)}, nil
}

func (m *Manager) SetRunlevels(name string, desiredLevels []string) (RunlevelsResult, error) {
	if !validServiceName(name) {
		return RunlevelsResult{}, apperr.New("invalid_params", "服务名称无效")
	}
	if err := rejectSelf(name); err != nil {
		return RunlevelsResult{}, err
	}
	desired := map[string]bool{}
	for _, level := range desiredLevels {
		allowed := false
		for _, editable := range editableRunlevels {
			if level == editable {
				allowed = true
				break
			}
		}
		if !allowed {
			return RunlevelsResult{}, apperr.New("invalid_params", "不可修改该运行级别: "+level)
		}
		desired[level] = true
	}
	if _, err := m.requireBackend(); err != nil {
		return RunlevelsResult{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	levelsMap, err := m.runlevelsMap()
	if err != nil {
		return RunlevelsResult{}, err
	}
	current := levelsMap[name]
	currentEditable := map[string]bool{}
	for _, level := range current {
		for _, editable := range editableRunlevels {
			if level == editable {
				currentEditable[level] = true
			}
		}
	}

	var output strings.Builder
	var added []string
	rollback := func() {
		for _, level := range added {
			_, _ = m.runRaw("rc-update", "delete", name, level)
		}
	}
	for _, level := range editableRunlevels {
		if desired[level] && !currentEditable[level] {
			out, err := m.runOK("rc-update", "add", name, level)
			if err != nil {
				rollback()
				return RunlevelsResult{}, err
			}
			added = append(added, level)
			output.WriteString(out)
			output.WriteString("\n")
		}
	}
	var removed []string
	for _, level := range editableRunlevels {
		if !desired[level] && currentEditable[level] {
			out, err := m.runOK("rc-update", "delete", name, level)
			if err != nil {
				for _, done := range removed {
					_, _ = m.runRaw("rc-update", "add", name, done)
				}
				rollback()
				return RunlevelsResult{}, err
			}
			removed = append(removed, level)
			output.WriteString(out)
			output.WriteString("\n")
		}
	}

	newLevels := current
	if updated, err := m.runlevelsMap(); err == nil {
		newLevels = updated[name]
	} else {
		var computed []string
		for _, level := range current {
			editable := false
			for _, e := range editableRunlevels {
				if level == e {
					editable = true
				}
			}
			if !editable {
				computed = append(computed, level)
			}
		}
		for _, level := range editableRunlevels {
			if desired[level] {
				computed = append(computed, level)
			}
		}
		newLevels = computed
	}
	if newLevels == nil {
		newLevels = []string{}
	}
	return RunlevelsResult{
		OK: true, Name: name, Runlevels: newLevels,
		Output: truncateText(output.String(), 8000),
	}, nil
}
