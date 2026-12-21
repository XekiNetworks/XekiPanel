package services

import (
	"encoding/json"
	"fmt"
	"os"
	osuser "os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type Definition struct {
	Name                string            `json:"name"`
	Description         string            `json:"description"`
	Command             string            `json:"command"`
	Args                []string          `json:"args"`
	WorkingDirectory    string            `json:"workingDirectory"`
	User                string            `json:"user"`
	Environment         map[string]string `json:"environment"`
	AutoRestart         bool              `json:"autoRestart"`
	RestartDelaySeconds int               `json:"restartDelaySeconds"`
}

type CustomResult struct {
	Definition  Definition `json:"definition"`
	ServiceName string     `json:"serviceName"`
	LogPath     string     `json:"logPath"`
}

type CustomLogs struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Content   string `json:"content"`
	SizeBytes int64  `json:"sizeBytes"`
	Truncated bool   `json:"truncated"`
}

func (m *Manager) serviceDir(name string) string { return filepath.Join(m.root, name) }
func (m *Manager) definitionPath(name string) string {
	return filepath.Join(m.serviceDir(name), "definition.json")
}
func (m *Manager) runPath(name string) string { return filepath.Join(m.serviceDir(name), "run") }
func (m *Manager) logPath(name string) string {
	return filepath.Join(m.serviceDir(name), "service.log")
}
func (m *Manager) initPath(serviceName string) string { return filepath.Join(m.initDir, serviceName) }

func (m *Manager) resultFor(def Definition) CustomResult {
	return CustomResult{
		Definition:  def,
		ServiceName: customPrefix + def.Name,
		LogPath:     m.logPath(def.Name),
	}
}

func (m *Manager) validateDefinition(def Definition) (Definition, error) {
	def.Name = strings.TrimSpace(def.Name)
	def.Description = strings.TrimSpace(def.Description)
	def.Command = strings.TrimSpace(def.Command)
	def.WorkingDirectory = strings.TrimSpace(def.WorkingDirectory)
	def.User = strings.TrimSpace(def.User)
	if def.Args == nil {
		def.Args = []string{}
	}
	if def.Environment == nil {
		def.Environment = map[string]string{}
	}
	if def.User == "" {
		def.User = "root"
	}
	if def.RestartDelaySeconds == 0 {
		def.RestartDelaySeconds = 2
	}

	invalid := func(message string) (Definition, error) {
		return Definition{}, apperr.New("invalid_params", message)
	}
	if !validCustomName(def.Name) {
		return invalid("自定义服务名称无效（小写字母开头，仅含小写字母、数字和连字符）")
	}
	if len([]rune(def.Description)) > 200 || strings.ContainsAny(def.Description, "\n\r\x00") {
		return invalid("服务描述无效")
	}
	if !filepath.IsAbs(def.Command) {
		return invalid("启动命令必须是绝对路径")
	}
	def.Command = filepath.Clean(def.Command)
	info, err := os.Stat(def.Command)
	if err != nil || info.IsDir() || info.Mode().Perm()&0o111 == 0 {
		return invalid("启动命令不存在、不是文件或不可执行: " + def.Command)
	}
	if len(def.Args) > 64 {
		return invalid("启动参数过多")
	}
	for _, arg := range def.Args {
		if len(arg) > 1024 || strings.ContainsAny(arg, "\x00\n\r") {
			return invalid("启动参数无效")
		}
	}
	if def.WorkingDirectory != "" {
		if !filepath.IsAbs(def.WorkingDirectory) {
			return invalid("工作目录必须是绝对路径")
		}
		def.WorkingDirectory = filepath.Clean(def.WorkingDirectory)
		wdInfo, err := os.Stat(def.WorkingDirectory)
		if err != nil || !wdInfo.IsDir() {
			return invalid("工作目录不存在或不是目录: " + def.WorkingDirectory)
		}
	}
	if !usernamePattern.MatchString(def.User) || len(def.User) > 32 {
		return invalid("运行用户名称无效")
	}
	if m.userExists != nil && !m.userExists(def.User) {
		return invalid("运行用户不存在: " + def.User)
	}
	if len(def.Environment) > 32 {
		return invalid("环境变量过多")
	}
	for key, value := range def.Environment {
		if !envKeyPattern.MatchString(key) {
			return invalid("环境变量名称无效: " + key)
		}
		if len(value) > 1024 || strings.ContainsAny(value, "\x00\n\r") {
			return invalid("环境变量值无效: " + key)
		}
	}
	if def.RestartDelaySeconds < 1 || def.RestartDelaySeconds > 60 {
		return invalid("重启延迟必须在 1–60 秒之间")
	}
	if def.AutoRestart && !m.superviseAvailable() {
		return Definition{}, apperr.New("supervise_unavailable", "节点缺少 supervise-daemon，无法启用自动重启；请关闭自动重启后重试")
	}
	return def, nil
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

func renderRun(def Definition) string {
	var b strings.Builder
	b.WriteString("#!/bin/sh\n")
	b.WriteString("# Managed by XekiPanel. Do not edit manually.\n")
	if def.WorkingDirectory != "" {
		b.WriteString("cd " + shellQuote(def.WorkingDirectory) + " || exit 1\n")
	}
	keys := make([]string, 0, len(def.Environment))
	for key := range def.Environment {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		b.WriteString("export " + key + "=" + shellQuote(def.Environment[key]) + "\n")
	}
	b.WriteString("exec " + shellQuote(def.Command))
	for _, arg := range def.Args {
		b.WriteString(" " + shellQuote(arg))
	}
	b.WriteString("\n")
	return b.String()
}

func (m *Manager) renderInit(def Definition, useSupervise bool) string {
	serviceName := customPrefix + def.Name
	description := def.Description
	if description == "" {
		description = serviceName
	}
	var b strings.Builder
	b.WriteString("#!/sbin/openrc-run\n")
	b.WriteString("# Managed by XekiPanel. Do not edit manually.\n")
	b.WriteString(managedMarker + def.Name + "\n")
	b.WriteString("name=" + shellQuote(serviceName) + "\n")
	b.WriteString("description=" + shellQuote(description) + "\n")
	if useSupervise {
		b.WriteString("supervisor=\"supervise-daemon\"\n")
		b.WriteString("respawn_delay=" + strconv.Itoa(def.RestartDelaySeconds) + "\n")
	} else {
		b.WriteString("command_background=\"true\"\n")
	}
	b.WriteString("command=" + shellQuote(m.runPath(def.Name)) + "\n")
	b.WriteString("command_args=\"\"\n")
	b.WriteString("command_user=" + shellQuote(def.User) + "\n")
	if def.WorkingDirectory != "" {
		b.WriteString("directory=" + shellQuote(def.WorkingDirectory) + "\n")
	}
	b.WriteString("output_log=" + shellQuote(m.logPath(def.Name)) + "\n")
	b.WriteString("error_log=" + shellQuote(m.logPath(def.Name)) + "\n")
	b.WriteString("pidfile=" + shellQuote("/run/"+serviceName+".pid") + "\n")
	b.WriteString("retry=\"TERM/5/KILL/5\"\n")
	b.WriteString("start_pre() {\n    touch " + shellQuote(m.logPath(def.Name)) + "\n}\n")
	b.WriteString("depend() {\n    after net\n}\n")
	return b.String()
}

func writeAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".xekipanel-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func (m *Manager) loadDefinition(name string) (Definition, error) {
	data, err := os.ReadFile(m.definitionPath(name))
	if err != nil {
		if os.IsNotExist(err) {
			return Definition{}, apperr.New("not_found", "自定义守护进程不存在")
		}
		return Definition{}, err
	}
	var def Definition
	if err := json.Unmarshal(data, &def); err != nil {
		return Definition{}, apperr.New("invalid_definition", "自定义守护进程定义损坏: "+name)
	}
	if def.Name != name {
		return Definition{}, apperr.New("invalid_definition", "自定义守护进程定义与目录不一致: "+name)
	}
	if def.Args == nil {
		def.Args = []string{}
	}
	if def.Environment == nil {
		def.Environment = map[string]string{}
	}
	return def, nil
}

func (m *Manager) loadCustoms() map[string]Definition {
	result := map[string]Definition{}
	entries, err := os.ReadDir(m.root)
	if err != nil {
		return result
	}
	for _, entry := range entries {
		if !entry.IsDir() || !validCustomName(entry.Name()) {
			continue
		}
		if def, err := m.loadDefinition(entry.Name()); err == nil {
			result[entry.Name()] = def
		}
	}
	return result
}

func (m *Manager) verifyManagedInit(serviceName, suffix string) error {
	data, err := os.ReadFile(m.initPath(serviceName))
	if err != nil {
		if os.IsNotExist(err) {
			// A missing generated script is treated as drift and may be recreated or cleaned up.
			return nil
		}
		return err
	}
	if !strings.Contains(string(data), managedMarker+suffix) {
		return apperr.New("not_managed", "该 OpenRC 脚本不是由 XekiPanel 管理，拒绝修改或删除")
	}
	return nil
}

func (m *Manager) prepareLogFile(name, user string) error {
	file, err := os.OpenFile(m.logPath(name), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if user != "" && user != "root" {
		if lookedUp, err := osuser.Lookup(user); err == nil {
			uid, uidErr := strconv.Atoi(lookedUp.Uid)
			gid, gidErr := strconv.Atoi(lookedUp.Gid)
			if uidErr == nil && gidErr == nil {
				_ = os.Chown(m.logPath(name), uid, gid)
			}
		}
	}
	return nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func (m *Manager) CreateCustom(def Definition) (CustomResult, error) {
	if _, err := m.requireBackend(); err != nil {
		return CustomResult{}, err
	}
	normalized, err := m.validateDefinition(def)
	if err != nil {
		return CustomResult{}, err
	}
	def = normalized

	m.mu.Lock()
	defer m.mu.Unlock()

	serviceName := customPrefix + def.Name
	if fileExists(m.definitionPath(def.Name)) {
		return CustomResult{}, apperr.New("already_exists", "自定义守护进程已存在: "+def.Name)
	}
	if fileExists(m.initPath(serviceName)) {
		return CustomResult{}, apperr.New("already_exists", "OpenRC 服务名冲突: "+serviceName)
	}
	if err := os.MkdirAll(m.root, 0o755); err != nil {
		return CustomResult{}, err
	}
	_ = os.Chmod(m.root, 0o755)
	if err := os.MkdirAll(m.serviceDir(def.Name), 0o755); err != nil {
		return CustomResult{}, err
	}
	_ = os.Chmod(m.serviceDir(def.Name), 0o755)

	definitionData, err := json.MarshalIndent(def, "", "  ")
	if err != nil {
		return CustomResult{}, err
	}
	if err := writeAtomic(m.definitionPath(def.Name), append(definitionData, '\n'), 0o600); err != nil {
		return CustomResult{}, err
	}
	if err := writeAtomic(m.runPath(def.Name), []byte(renderRun(def)), 0o755); err != nil {
		return CustomResult{}, err
	}
	if err := m.prepareLogFile(def.Name, def.User); err != nil {
		return CustomResult{}, err
	}
	useSupervise := def.AutoRestart && m.superviseAvailable()
	if err := writeAtomic(m.initPath(serviceName), []byte(m.renderInit(def, useSupervise)), 0o755); err != nil {
		_ = os.RemoveAll(m.serviceDir(def.Name))
		return CustomResult{}, err
	}
	cleanup := func() {
		_, _ = m.runRaw("rc-service", serviceName, "stop")
		_, _ = m.runRaw("rc-update", "delete", serviceName, "default")
		_ = os.Remove(m.initPath(serviceName))
		_ = os.RemoveAll(m.serviceDir(def.Name))
	}
	if _, err := m.runOK("rc-update", "add", serviceName, "default"); err != nil {
		cleanup()
		return CustomResult{}, err
	}
	if _, err := m.runOK("rc-service", serviceName, "start"); err != nil {
		cleanup()
		return CustomResult{}, err
	}
	return m.resultFor(def), nil
}

func (m *Manager) GetCustom(name string) (CustomResult, error) {
	if !m.cfg.Enabled {
		return CustomResult{}, apperr.New("backend_unavailable", "服务管理已在 Agent 配置中禁用")
	}
	if !validCustomName(name) {
		return CustomResult{}, apperr.New("invalid_params", "自定义服务名称无效")
	}
	def, err := m.loadDefinition(name)
	if err != nil {
		return CustomResult{}, err
	}
	return m.resultFor(def), nil
}

type fileSnapshot struct {
	data   []byte
	exists bool
	perm   os.FileMode
}

func snapshotFile(path string, perm os.FileMode) fileSnapshot {
	data, err := os.ReadFile(path)
	if err != nil {
		return fileSnapshot{exists: false, perm: perm}
	}
	return fileSnapshot{data: data, exists: true, perm: perm}
}

func restoreSnapshot(path string, snapshot fileSnapshot) {
	if snapshot.exists {
		_ = writeAtomic(path, snapshot.data, snapshot.perm)
	} else {
		_ = os.Remove(path)
	}
}

func (m *Manager) UpdateCustom(name string, def Definition) (CustomResult, error) {
	if _, err := m.requireBackend(); err != nil {
		return CustomResult{}, err
	}
	if def.Name == "" {
		def.Name = name
	}
	normalized, err := m.validateDefinition(def)
	if err != nil {
		return CustomResult{}, err
	}
	def = normalized
	if def.Name != name {
		return CustomResult{}, apperr.New("invalid_params", "服务名称不能在编辑时更改")
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if _, err := m.loadDefinition(name); err != nil {
		return CustomResult{}, err
	}
	serviceName := customPrefix + name
	if err := m.verifyManagedInit(serviceName, name); err != nil {
		return CustomResult{}, err
	}

	paths := map[string]fileSnapshot{
		m.definitionPath(name):  snapshotFile(m.definitionPath(name), 0o600),
		m.runPath(name):         snapshotFile(m.runPath(name), 0o755),
		m.initPath(serviceName): snapshotFile(m.initPath(serviceName), 0o755),
	}
	restoreAll := func() {
		for path, snapshot := range paths {
			restoreSnapshot(path, snapshot)
		}
	}

	definitionData, err := json.MarshalIndent(def, "", "  ")
	if err != nil {
		return CustomResult{}, err
	}
	useSupervise := def.AutoRestart && m.superviseAvailable()
	writes := []struct {
		path string
		data []byte
		perm os.FileMode
	}{
		{m.definitionPath(name), append(definitionData, '\n'), 0o600},
		{m.runPath(name), []byte(renderRun(def)), 0o755},
		{m.initPath(serviceName), []byte(m.renderInit(def, useSupervise)), 0o755},
	}
	for _, write := range writes {
		if err := writeAtomic(write.path, write.data, write.perm); err != nil {
			restoreAll()
			return CustomResult{}, err
		}
	}
	if err := m.prepareLogFile(name, def.User); err != nil {
		restoreAll()
		return CustomResult{}, err
	}

	status := m.serviceStatus(serviceName)
	if status == "started" || status == "starting" || status == "crashed" {
		if _, err := m.runOK("rc-service", serviceName, "restart"); err != nil {
			return CustomResult{}, err
		}
	}
	return m.resultFor(def), nil
}

func (m *Manager) DeleteCustom(name string) error {
	if _, err := m.requireBackend(); err != nil {
		return err
	}
	if !validCustomName(name) {
		return apperr.New("invalid_params", "自定义服务名称无效")
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if _, err := m.loadDefinition(name); err != nil {
		return err
	}
	serviceName := customPrefix + name
	if err := m.verifyManagedInit(serviceName, name); err != nil {
		return err
	}

	status := m.serviceStatus(serviceName)
	if status == "started" || status == "starting" || status == "crashed" {
		if _, err := m.runOK("rc-service", serviceName, "stop"); err != nil {
			return err
		}
	}
	levelsMap, err := m.runlevelsMap()
	if err != nil {
		return err
	}
	for _, level := range levelsMap[serviceName] {
		if _, err := m.runOK("rc-update", "delete", serviceName, level); err != nil {
			return err
		}
	}
	if err := os.Remove(m.initPath(serviceName)); err != nil && !os.IsNotExist(err) {
		return apperr.New("system_error", fmt.Sprintf("删除 OpenRC 服务脚本失败: %v", err))
	}
	if err := os.RemoveAll(m.serviceDir(name)); err != nil {
		return apperr.New("system_error", fmt.Sprintf("删除自定义服务数据失败: %v", err))
	}
	return nil
}

func (m *Manager) CustomLogs(name string, lines int) (CustomLogs, error) {
	if !m.cfg.Enabled {
		return CustomLogs{}, apperr.New("backend_unavailable", "服务管理已在 Agent 配置中禁用")
	}
	if !validCustomName(name) {
		return CustomLogs{}, apperr.New("invalid_params", "自定义服务名称无效")
	}
	if _, err := m.loadDefinition(name); err != nil {
		return CustomLogs{}, err
	}
	if lines <= 0 {
		lines = 200
	}
	if lines > 2000 {
		lines = 2000
	}
	path := m.logPath(name)
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return CustomLogs{Name: name, Path: path, Content: "", SizeBytes: 0, Truncated: false}, nil
		}
		return CustomLogs{}, err
	}

	const maxTailBytes = 512 * 1024
	file, err := os.Open(path)
	if err != nil {
		return CustomLogs{}, err
	}
	defer file.Close()
	offset := int64(0)
	truncated := false
	if info.Size() > maxTailBytes {
		offset = info.Size() - maxTailBytes
		truncated = true
	}
	if _, err := file.Seek(offset, 0); err != nil {
		return CustomLogs{}, err
	}
	data := make([]byte, info.Size()-offset)
	readTotal := 0
	for readTotal < len(data) {
		n, readErr := file.Read(data[readTotal:])
		readTotal += n
		if readErr != nil {
			break
		}
		if n == 0 {
			break
		}
	}
	content := string(data[:readTotal])
	hadTrailingNewline := strings.HasSuffix(content, "\n")
	content = strings.TrimSuffix(content, "\n")
	var selected []string
	if content != "" {
		allLines := strings.Split(content, "\n")
		if len(allLines) > lines {
			truncated = true
			allLines = allLines[len(allLines)-lines:]
		}
		selected = allLines
	}
	resultContent := strings.Join(selected, "\n")
	if hadTrailingNewline && resultContent != "" {
		resultContent += "\n"
	}
	if len(resultContent) > 600_000 {
		resultContent = resultContent[:600_000]
		truncated = true
	}
	return CustomLogs{
		Name: name, Path: path, Content: resultContent,
		SizeBytes: info.Size(), Truncated: truncated,
	}, nil
}
