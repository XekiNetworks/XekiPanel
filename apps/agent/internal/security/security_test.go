package security

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xekipanel/xekipanel/agent/internal/config"
)

type fakeRunner struct {
	calls   [][]string
	handler func(name string, args []string) (string, error)
}

func (f *fakeRunner) run(_ context.Context, name string, args ...string) (string, error) {
	f.calls = append(f.calls, append([]string{name}, args...))
	if f.handler != nil {
		return f.handler(name, args)
	}
	return "", nil
}

func newSecurityManager(t *testing.T, runner *fakeRunner, bins map[string]bool) (*Manager, string, string) {
	t.Helper()
	dir := t.TempDir()
	main := filepath.Join(dir, "sshd_config")
	dropin := filepath.Join(dir, "sshd_config.d")
	if err := os.WriteFile(main, []byte("Port 22\nPasswordAuthentication yes\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := NewManager(config.SSHConfig{Enabled: true, ConfigPath: main, DropinDir: dropin}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	m.runCmd = runner.run
	m.lookPath = func(file string) (string, error) {
		if bins[file] {
			return "/usr/bin/" + file, nil
		}
		return "", errors.New("not found")
	}
	return m, main, dropin
}

func TestFirewallUfwParsingAndRules(t *testing.T) {
	runner := &fakeRunner{}
	runner.handler = func(name string, args []string) (string, error) {
		if name == "ufw" && len(args) >= 2 && args[0] == "status" && args[1] == "verbose" {
			return "Status: active\nLogging: on (low)\nDefault: deny (incoming), allow (outgoing), disabled (routed)\n", nil
		}
		if name == "ufw" && len(args) >= 2 && args[0] == "status" && args[1] == "numbered" {
			return "     To                         Action      From\n     --                         ------      ----\n[ 1] 22/tcp                     ALLOW IN    Anywhere\n[ 2] 80/tcp (v6)                ALLOW IN    Anywhere (v6)\n", nil
		}
		return strings.Join(args, " "), nil
	}
	m, _, _ := newSecurityManager(t, runner, map[string]bool{"ufw": true})
	status, err := m.FirewallStatus()
	if err != nil {
		t.Fatalf("FirewallStatus: %v", err)
	}
	if status.Backend != "ufw" || !status.Active || status.DefaultIncoming != "deny" || len(status.Rules) != 2 {
		t.Fatalf("unexpected status: %+v", status)
	}
	if status.Rules[0].Port != "22" || status.Rules[0].Protocol != "tcp" || status.Rules[0].Action != "allow" {
		t.Fatalf("unexpected rule: %+v", status.Rules[0])
	}
	if _, err := m.FirewallAddRule(FirewallRuleInput{Action: "allow", Port: "8080", Protocol: "tcp", From: "10.0.0.0/8"}); err != nil {
		t.Fatalf("FirewallAddRule: %v", err)
	}
	found := false
	for _, call := range runner.calls {
		if len(call) > 4 && call[1] == "allow" && call[2] == "from" && call[3] == "10.0.0.0/8" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected ufw allow from call, got %v", runner.calls)
	}
	if _, err := m.FirewallDeleteRule(99); err == nil {
		t.Fatalf("missing rule should fail")
	}
	if _, err := m.FirewallAddRule(FirewallRuleInput{Action: "allow", Port: "99999", Protocol: "tcp"}); err == nil {
		t.Fatalf("invalid port should fail")
	}
}

func TestSshApplyAndRollback(t *testing.T) {
	runner := &fakeRunner{}
	runner.handler = func(name string, args []string) (string, error) {
		if name == "sshd" && len(args) > 0 && args[0] == "-T" {
			return "permitrootlogin no\npasswordauthentication no\npubkeyauthentication yes\npermitemptypasswords no\nmaxauthtries 3\nlogingracetime 30\nx11forwarding no\n", nil
		}
		return "ok", nil
	}
	m, main, dropin := newSecurityManager(t, runner, map[string]bool{"sshd": true})
	settings := SshHardening{
		PermitRootLogin:        "no",
		PasswordAuthentication: false,
		PubkeyAuthentication:   true,
		PermitEmptyPasswords:   false,
		MaxAuthTries:           3,
		LoginGraceTime:         30,
		X11Forwarding:          false,
	}
	result, err := m.SshApply(settings)
	if err != nil || !result.OK {
		t.Fatalf("SshApply: %v %+v", err, result)
	}
	mainRaw, _ := os.ReadFile(main)
	if !strings.HasPrefix(string(mainRaw), "Include "+dropin+"/*.conf\n") {
		t.Fatalf("include line not prepended: %q", string(mainRaw))
	}
	dropinRaw, _ := os.ReadFile(filepath.Join(dropin, "00-xekipanel.conf"))
	if !strings.Contains(string(dropinRaw), "PasswordAuthentication no") || !strings.Contains(string(dropinRaw), "MaxAuthTries 3") {
		t.Fatalf("unexpected dropin: %s", dropinRaw)
	}
	if _, err := os.Stat(filepath.Join(dropin, "00-xekipanel.conf")); err != nil {
		t.Fatalf("drop-in missing: %v", err)
	}

	// The second apply should not duplicate the Include line and should succeed.
	if _, err := m.SshApply(settings); err != nil {
		t.Fatalf("second SshApply: %v", err)
	}
	mainRaw, _ = os.ReadFile(main)
	if strings.Count(string(mainRaw), "Include "+dropin) != 1 {
		t.Fatalf("Include duplicated: %q", string(mainRaw))
	}

	status, err := m.SshStatus()
	if err != nil || !status.Available || !status.Applied || status.Settings == nil {
		t.Fatalf("SshStatus: %v %+v", err, status)
	}
	if status.Settings.MaxAuthTries != 3 || status.Settings.PasswordAuthentication {
		t.Fatalf("unexpected parsed settings: %+v", status.Settings)
	}

	// Validation failure must roll back the drop-in and main config.
	runner.handler = func(name string, args []string) (string, error) {
		if name == "sshd" && len(args) > 0 && args[0] == "-t" {
			return "bad configuration option", errors.New("exit status 1")
		}
		return "ok", nil
	}
	bad := settings
	bad.MaxAuthTries = 9
	if _, err := m.SshApply(bad); err == nil {
		t.Fatalf("expected validation failure")
	}
	dropinRaw, _ = os.ReadFile(filepath.Join(dropin, "00-xekipanel.conf"))
	if !strings.Contains(string(dropinRaw), "MaxAuthTries 3") {
		t.Fatalf("drop-in not rolled back: %s", dropinRaw)
	}
}
