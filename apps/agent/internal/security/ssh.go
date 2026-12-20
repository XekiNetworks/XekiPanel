package security

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type SshHardening struct {
	PermitRootLogin        string `json:"permitRootLogin"`
	PasswordAuthentication bool   `json:"passwordAuthentication"`
	PubkeyAuthentication   bool   `json:"pubkeyAuthentication"`
	PermitEmptyPasswords   bool   `json:"permitEmptyPasswords"`
	MaxAuthTries           int    `json:"maxAuthTries"`
	LoginGraceTime         int    `json:"loginGraceTime"`
	X11Forwarding          bool   `json:"x11Forwarding"`
}

type SshStatus struct {
	Available  bool          `json:"available"`
	Applied    bool          `json:"applied"`
	ConfigPath string        `json:"configPath"`
	Settings   *SshHardening `json:"settings"`
	Output     string        `json:"output"`
}

type SshApplyResult struct {
	OK       bool         `json:"ok"`
	Output   string       `json:"output"`
	Settings SshHardening `json:"settings"`
}

const sshManagedHeader = "# managed by xekipanel"

func (m *Manager) sshDropinFile() string {
	return filepath.Join(m.sshCfg.DropinDir, "00-xekipanel.conf")
}

func (m *Manager) sshAvailable() bool {
	if _, err := m.lookPath("sshd"); err != nil {
		return false
	}
	if _, err := os.Stat(m.sshCfg.ConfigPath); err != nil {
		return false
	}
	return true
}

func sshOutputToSettings(output string) (SshHardening, error) {
	values := map[string]string{}
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) >= 2 {
			values[strings.ToLower(fields[0])] = fields[1]
		}
	}
	settings := SshHardening{}
	root := strings.ToLower(values["permitrootlogin"])
	switch root {
	case "yes", "no", "prohibit-password", "forced-commands-only":
		settings.PermitRootLogin = root
	case "without-password":
		settings.PermitRootLogin = "prohibit-password"
	default:
		settings.PermitRootLogin = "prohibit-password"
	}
	settings.PasswordAuthentication = strings.ToLower(values["passwordauthentication"]) != "no"
	settings.PubkeyAuthentication = strings.ToLower(values["pubkeyauthentication"]) != "no"
	settings.PermitEmptyPasswords = strings.ToLower(values["permitemptypasswords"]) == "yes"
	settings.MaxAuthTries = atoiDefault(values["maxauthtries"], 6)
	settings.LoginGraceTime = atoiDefault(values["logingracetime"], 120)
	settings.X11Forwarding = strings.ToLower(values["x11forwarding"]) == "yes"
	return settings, nil
}

func atoiDefault(raw string, fallback int) int {
	if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && n > 0 {
		return n
	}
	return fallback
}

func (m *Manager) validateSshSettings(s SshHardening) error {
	switch s.PermitRootLogin {
	case "yes", "no", "prohibit-password", "forced-commands-only":
	default:
		return apperr.New("invalid_params", "PermitRootLogin 取值无效")
	}
	if s.MaxAuthTries < 1 || s.MaxAuthTries > 10 {
		return apperr.New("invalid_params", "MaxAuthTries 必须在 1-10 之间")
	}
	if s.LoginGraceTime < 10 || s.LoginGraceTime > 600 {
		return apperr.New("invalid_params", "LoginGraceTime 必须在 10-600 秒之间")
	}
	return nil
}

func (m *Manager) SshStatus() (SshStatus, error) {
	status := SshStatus{ConfigPath: m.sshCfg.ConfigPath}
	if !m.sshCfg.Enabled {
		status.Output = "SSH 管理未启用"
		return status, nil
	}
	if !m.sshAvailable() {
		status.Output = "节点未找到 sshd 或配置文件"
		return status, nil
	}
	status.Available = true
	if _, err := os.Stat(m.sshDropinFile()); err == nil {
		if raw, readErr := os.ReadFile(m.sshDropinFile()); readErr == nil && strings.Contains(string(raw), sshManagedHeader) {
			status.Applied = true
		}
	}
	out, err := m.run("sshd", "-T", "-f", m.sshCfg.ConfigPath)
	if err != nil {
		status.Output = "读取 sshd 有效配置失败: " + strings.TrimSpace(out)
		return status, nil
	}
	settings, parseErr := sshOutputToSettings(out)
	if parseErr != nil {
		return status, parseErr
	}
	status.Settings = &settings
	status.Output = ""
	return status, nil
}

func sshBool(value bool) string {
	if value {
		return "yes"
	}
	return "no"
}

func (m *Manager) renderDropin(s SshHardening) string {
	var b strings.Builder
	b.WriteString(sshManagedHeader + "\n")
	b.WriteString("PermitRootLogin " + s.PermitRootLogin + "\n")
	b.WriteString("PasswordAuthentication " + sshBool(s.PasswordAuthentication) + "\n")
	b.WriteString("PubkeyAuthentication " + sshBool(s.PubkeyAuthentication) + "\n")
	b.WriteString("PermitEmptyPasswords " + sshBool(s.PermitEmptyPasswords) + "\n")
	b.WriteString("MaxAuthTries " + strconv.Itoa(s.MaxAuthTries) + "\n")
	b.WriteString("LoginGraceTime " + strconv.Itoa(s.LoginGraceTime) + "\n")
	b.WriteString("X11Forwarding " + sshBool(s.X11Forwarding) + "\n")
	return b.String()
}

func writeSshFile(path string, content []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".xekipanel-tmp"
	if err := os.WriteFile(tmp, content, mode); err != nil {
		return err
	}
	if err := os.Chmod(tmp, mode); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (m *Manager) SshApply(input SshHardening) (SshApplyResult, error) {
	if !m.sshCfg.Enabled {
		return SshApplyResult{}, apperr.New("ssh_unavailable", "节点未启用 SSH 管理")
	}
	if err := m.validateSshSettings(input); err != nil {
		return SshApplyResult{}, err
	}
	if !m.sshAvailable() {
		return SshApplyResult{}, apperr.New("ssh_unavailable", "节点未找到 sshd 或配置文件")
	}
	mainRaw, err := os.ReadFile(m.sshCfg.ConfigPath)
	if err != nil {
		return SshApplyResult{}, apperr.New("filesystem_error", "无法读取 sshd 配置文件")
	}
	mainInfo, _ := os.Stat(m.sshCfg.ConfigPath)
	mainMode := os.FileMode(0o644)
	if mainInfo != nil {
		mainMode = mainInfo.Mode().Perm()
	}
	dropinPath := m.sshDropinFile()
	oldDropin, dropinErr := os.ReadFile(dropinPath)
	newDropin := m.renderDropin(input)

	includeLine := "Include " + strings.TrimRight(m.sshCfg.DropinDir, "/") + "/*.conf"
	includePresent := false
	for _, line := range strings.Split(string(mainRaw), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(strings.ToLower(trimmed), "include ") && strings.Contains(trimmed, "*.conf") {
			if strings.Contains(trimmed, strings.TrimRight(m.sshCfg.DropinDir, "/")) {
				includePresent = true
				break
			}
		}
	}
	newMain := mainRaw
	if !includePresent {
		newMain = []byte(includeLine + "\n" + string(mainRaw))
	}
	restore := func() {
		_ = writeSshFile(m.sshCfg.ConfigPath, mainRaw, mainMode)
		if dropinErr == nil {
			_ = writeSshFile(dropinPath, oldDropin, 0o644)
		} else {
			_ = os.Remove(dropinPath)
		}
	}
	if !includePresent {
		if err := writeSshFile(m.sshCfg.ConfigPath, newMain, mainMode); err != nil {
			return SshApplyResult{}, apperr.New("filesystem_error", "无法更新 sshd 主配置")
		}
	}
	if err := writeSshFile(dropinPath, []byte(newDropin), 0o644); err != nil {
		restore()
		return SshApplyResult{}, apperr.New("filesystem_error", "无法写入 SSH 加固配置")
	}
	out, testErr := m.run("sshd", "-t", "-f", m.sshCfg.ConfigPath)
	if testErr != nil {
		restore()
		message := strings.TrimSpace(out)
		if message == "" {
			message = testErr.Error()
		}
		return SshApplyResult{}, apperr.New("config_invalid", "sshd 配置校验失败: "+message)
	}
	reloadOut, reloadErr := m.run("systemctl", "try-reload-or-restart", "ssh")
	if reloadErr != nil {
		reloadOut, reloadErr = m.run("systemctl", "try-reload-or-restart", "sshd")
	}
	if reloadErr != nil {
		// Rolling back keeps the running sshd and on-disk configuration consistent when reload is impossible.
		restore()
		return SshApplyResult{}, apperr.New("reload_failed", "重载 SSH 服务失败: "+strings.TrimSpace(reloadOut))
	}
	return SshApplyResult{OK: true, Output: strings.TrimSpace(reloadOut), Settings: input}, nil
}
