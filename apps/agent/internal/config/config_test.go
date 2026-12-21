package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeConfig(t *testing.T, dir, body string) string {
	t.Helper()
	path := filepath.Join(dir, "agent.toml")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}
	return path
}

func baseConfig(dataDir, token string) string {
	return `
[server]
url = "https://panel.example.com/"

[agent]
data_dir = "` + dataDir + `"
heartbeat_interval_seconds = 15
telemetry_interval_seconds = 1

[pty]
enabled = true
shell = "/bin/bash"
max_sessions = 8

[log]
level = "info"

[auth]
registration_token = "` + token + `"
`
}

func TestLoadWithRegistrationTokenThenCredentials(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "state")
	path := writeConfig(t, dir, baseConfig(dataDir, "one-time-token-value"))
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Server.URL != "https://panel.example.com" {
		t.Fatalf("URL not normalized: %q", cfg.Server.URL)
	}
	if cfg.Credentials != nil || cfg.Auth.RegistrationToken != "one-time-token-value" {
		t.Fatalf("unexpected initial auth state: %+v", cfg.Auth)
	}

	if err := cfg.SaveCredentials("node-1", "super-secret-node-key"); err != nil {
		t.Fatalf("SaveCredentials: %v", err)
	}
	info, err := os.Stat(cfg.CredentialsPath)
	if err != nil {
		t.Fatalf("stat credentials: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("credentials permissions = %o, want 600", info.Mode().Perm())
	}
	if err := cfg.ClearRegistrationToken(); err != nil {
		t.Fatalf("ClearRegistrationToken: %v", err)
	}

	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), "one-time-token-value") {
		t.Fatalf("registration token still present in config after clearing")
	}

	reloaded, err := Load(path)
	if err != nil {
		t.Fatalf("Load reloaded: %v", err)
	}
	if reloaded.Credentials == nil || reloaded.Credentials.NodeID != "node-1" || reloaded.Credentials.Secret != "super-secret-node-key" {
		t.Fatalf("credentials not restored: %+v", reloaded.Credentials)
	}
}

func TestCredentialsTakePrecedenceOverStaleToken(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "state")
	path := writeConfig(t, dir, baseConfig(dataDir, "stale-token-value"))
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := cfg.SaveCredentials("node-2", "persisted-secret-key"); err != nil {
		t.Fatalf("SaveCredentials: %v", err)
	}
	reloaded, err := Load(path)
	if err != nil {
		t.Fatalf("Load reloaded: %v", err)
	}
	if reloaded.Credentials == nil || reloaded.Credentials.NodeID != "node-2" {
		t.Fatalf("expected persisted credentials to win over registration token")
	}
}

func TestLoadRejectsInvalidConfig(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "state")
	cases := map[string]string{
		"bad interval": strings.Replace(baseConfig(dataDir, "token-value-123456"), "telemetry_interval_seconds = 1", "telemetry_interval_seconds = 3", 1),
		"bad scheme":   strings.Replace(baseConfig(dataDir, "token-value-123456"), "https://panel.example.com/", "ftp://panel.example.com", 1),
		"unknown key":  baseConfig(dataDir, "token-value-123456") + "\nextra_key = true\n",
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			path := writeConfig(t, t.TempDir(), body)
			if _, err := Load(path); err == nil {
				t.Fatalf("expected Load to fail")
			}
		})
	}

	path := writeConfig(t, t.TempDir(), baseConfig(dataDir, ""))
	if _, err := Load(path); err == nil {
		t.Fatalf("expected failure without credentials or registration token")
	}
}

func TestServicesDefaultsAndValidation(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "state")
	path := writeConfig(t, dir, baseConfig(dataDir, "token-value-123456"))
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !cfg.Services.Enabled || cfg.Services.CommandTimeoutSecs != 60 {
		t.Fatalf("unexpected services defaults: %+v", cfg.Services)
	}

	bad := baseConfig(dataDir, "token-value-123456") + "\n[services]\nenabled = true\ncommand_timeout_seconds = 999\n"
	badPath := writeConfig(t, t.TempDir(), bad)
	if _, err := Load(badPath); err == nil {
		t.Fatalf("expected failure for out-of-range services timeout")
	}
}

func TestLoadRejectsMalformedTOML(t *testing.T) {
	path := writeConfig(t, t.TempDir(), "[server\nurl = ")
	if _, err := Load(path); err == nil {
		t.Fatalf("expected parse error")
	}
}
