package config

import (
	"bytes"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/BurntSushi/toml"
)

type ServerConfig struct {
	URL                string `toml:"url"`
	InsecureSkipVerify bool   `toml:"insecure_skip_verify"`
}

type AgentOptions struct {
	Name                    string `toml:"name"`
	DataDir                 string `toml:"data_dir"`
	HeartbeatIntervalSecond int    `toml:"heartbeat_interval_seconds"`
	TelemetryIntervalSecond int    `toml:"telemetry_interval_seconds"`
}

type PTYConfig struct {
	Enabled     bool   `toml:"enabled"`
	Shell       string `toml:"shell"`
	MaxSessions int    `toml:"max_sessions"`
}

type AuthConfig struct {
	RegistrationToken string `toml:"registration_token"`
}

type LogConfig struct {
	Level string `toml:"level"`
}

type FilesConfig struct {
	Root         string `toml:"root"`
	MaxEditBytes int64  `toml:"max_edit_bytes"`
	TrashDir     string `toml:"trash_dir"`
}

type DockerConfig struct {
	Enabled            bool   `toml:"enabled"`
	Socket             string `toml:"socket"`
	ComposeDir         string `toml:"compose_dir"`
	CommandTimeoutSecs int    `toml:"command_timeout_seconds"`
}

type SitesConfig struct {
	Enabled        bool   `toml:"enabled"`
	Engine         string `toml:"engine"`
	DataDir        string `toml:"data_dir"`
	HttpPort       int    `toml:"http_port"`
	HttpsPort      int    `toml:"https_port"`
	NginxImage     string `toml:"nginx_image"`
	OpenrestyImage string `toml:"openresty_image"`
	CaddyImage     string `toml:"caddy_image"`
}

type DatabasesConfig struct {
	Enabled   bool   `toml:"enabled"`
	BackupDir string `toml:"backup_dir"`
}

type SSHConfig struct {
	Enabled    bool   `toml:"enabled"`
	ConfigPath string `toml:"config_path"`
	DropinDir  string `toml:"dropin_dir"`
}

type ServicesConfig struct {
	Enabled            bool `toml:"enabled"`
	CommandTimeoutSecs int  `toml:"command_timeout_seconds"`
}

type FileConfig struct {
	Server    ServerConfig    `toml:"server"`
	Agent     AgentOptions    `toml:"agent"`
	PTY       PTYConfig       `toml:"pty"`
	Files     FilesConfig     `toml:"files"`
	Docker    DockerConfig    `toml:"docker"`
	Sites     SitesConfig     `toml:"sites"`
	Databases DatabasesConfig `toml:"databases"`
	SSH       SSHConfig       `toml:"ssh"`
	Services  ServicesConfig  `toml:"services"`
	Auth      AuthConfig      `toml:"auth"`
	Log       LogConfig       `toml:"log"`
}

type Credentials struct {
	NodeID string `toml:"node_id"`
	Secret string `toml:"secret"`
}

type Config struct {
	FileConfig
	ConfigPath      string
	CredentialsPath string
	Credentials     *Credentials
}

func defaultFileConfig() FileConfig {
	return FileConfig{
		Agent: AgentOptions{
			DataDir:                 "/var/lib/xekipanel-agent",
			HeartbeatIntervalSecond: 15,
			TelemetryIntervalSecond: 1,
		},
		PTY: PTYConfig{
			Enabled:     true,
			Shell:       "/bin/bash",
			MaxSessions: 8,
		},
		Files: FilesConfig{
			Root:         "/",
			MaxEditBytes: 2 * 1024 * 1024,
		},
		Docker: DockerConfig{
			Enabled:            true,
			Socket:             "unix:///var/run/docker.sock",
			CommandTimeoutSecs: 300,
		},
		Sites: SitesConfig{
			Enabled:        true,
			Engine:         "nginx",
			HttpPort:       80,
			HttpsPort:      443,
			NginxImage:     "nginx:1.27-alpine",
			OpenrestyImage: "openresty/openresty:alpine",
			CaddyImage:     "caddy:2-alpine",
		},
		Databases: DatabasesConfig{Enabled: true},
		SSH: SSHConfig{
			Enabled:    true,
			ConfigPath: "/etc/ssh/sshd_config",
			DropinDir:  "/etc/ssh/sshd_config.d",
		},
		Services: ServicesConfig{
			Enabled:            true,
			CommandTimeoutSecs: 60,
		},
		Log: LogConfig{Level: "info"},
	}
}

func Load(path string) (*Config, error) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve config path: %w", err)
	}
	fileCfg := defaultFileConfig()
	meta, err := toml.DecodeFile(absPath, &fileCfg)
	if err != nil {
		return nil, fmt.Errorf("load config %s: %w", absPath, err)
	}
	if undecoded := meta.Undecoded(); len(undecoded) > 0 {
		return nil, fmt.Errorf("unknown config keys: %v", undecoded)
	}
	if strings.TrimSpace(fileCfg.Files.TrashDir) == "" {
		fileCfg.Files.TrashDir = filepath.Join(fileCfg.Agent.DataDir, "trash")
	}
	if strings.TrimSpace(fileCfg.Docker.ComposeDir) == "" {
		fileCfg.Docker.ComposeDir = filepath.Join(fileCfg.Agent.DataDir, "compose")
	}
	if strings.TrimSpace(fileCfg.Sites.DataDir) == "" {
		fileCfg.Sites.DataDir = filepath.Join(fileCfg.Agent.DataDir, "sites")
	}
	if strings.TrimSpace(fileCfg.Databases.BackupDir) == "" {
		fileCfg.Databases.BackupDir = filepath.Join(fileCfg.Agent.DataDir, "db-backups")
	}
	fileCfg.Sites.Engine = strings.ToLower(strings.TrimSpace(fileCfg.Sites.Engine))
	if err := validate(&fileCfg); err != nil {
		return nil, err
	}
	fileCfg.Server.URL = strings.TrimRight(fileCfg.Server.URL, "/")

	cfg := &Config{
		FileConfig:      fileCfg,
		ConfigPath:      absPath,
		CredentialsPath: filepath.Join(fileCfg.Agent.DataDir, "credentials.toml"),
	}

	creds, err := loadCredentials(cfg.CredentialsPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("load credentials: %w", err)
		}
	} else if creds.NodeID != "" && creds.Secret != "" {
		cfg.Credentials = creds
	}

	if cfg.Credentials == nil && strings.TrimSpace(fileCfg.Auth.RegistrationToken) == "" {
		return nil, errors.New("agent is not registered: credentials file and registration token are both missing")
	}
	return cfg, nil
}

func validate(cfg *FileConfig) error {
	parsed, err := url.Parse(strings.TrimSpace(cfg.Server.URL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return errors.New("server.url must be an absolute http(s) URL")
	}
	if cfg.Agent.TelemetryIntervalSecond < 1 || cfg.Agent.TelemetryIntervalSecond > 2 {
		return errors.New("agent.telemetry_interval_seconds must be 1 or 2")
	}
	if cfg.Agent.HeartbeatIntervalSecond < 5 || cfg.Agent.HeartbeatIntervalSecond > 300 {
		return errors.New("agent.heartbeat_interval_seconds must be between 5 and 300")
	}
	if strings.TrimSpace(cfg.Agent.DataDir) == "" {
		return errors.New("agent.data_dir is required")
	}
	if cfg.PTY.MaxSessions < 1 || cfg.PTY.MaxSessions > 64 {
		return errors.New("pty.max_sessions must be between 1 and 64")
	}
	if cfg.PTY.Enabled && strings.TrimSpace(cfg.PTY.Shell) == "" {
		return errors.New("pty.shell is required when pty is enabled")
	}
	if !filepath.IsAbs(cfg.Files.Root) {
		return errors.New("files.root must be an absolute path")
	}
	if !filepath.IsAbs(cfg.Files.TrashDir) {
		return errors.New("files.trash_dir must be an absolute path")
	}
	if cfg.Files.MaxEditBytes < 1024 || cfg.Files.MaxEditBytes > 16*1024*1024 {
		return errors.New("files.max_edit_bytes must be between 1024 and 16777216")
	}
	if cfg.Docker.CommandTimeoutSecs < 5 || cfg.Docker.CommandTimeoutSecs > 3600 {
		return errors.New("docker.command_timeout_seconds must be between 5 and 3600")
	}
	if cfg.Docker.Enabled {
		validSocket := false
		for _, prefix := range []string{"unix://", "tcp://", "http://", "https://"} {
			if strings.HasPrefix(cfg.Docker.Socket, prefix) && len(cfg.Docker.Socket) > len(prefix) {
				validSocket = true
				break
			}
		}
		if !validSocket {
			return errors.New("docker.socket must be a unix://, tcp://, http:// or https:// address")
		}
		if !filepath.IsAbs(cfg.Docker.ComposeDir) {
			return errors.New("docker.compose_dir must be an absolute path")
		}
	}
	switch cfg.Sites.Engine {
	case "nginx", "openresty", "caddy":
	default:
		return errors.New("sites.engine must be nginx, openresty or caddy")
	}
	if cfg.Sites.HttpPort < 1 || cfg.Sites.HttpPort > 65535 || cfg.Sites.HttpsPort < 1 || cfg.Sites.HttpsPort > 65535 {
		return errors.New("sites.http_port and sites.https_port must be between 1 and 65535")
	}
	if cfg.Sites.HttpPort == cfg.Sites.HttpsPort {
		return errors.New("sites.http_port and sites.https_port must differ")
	}
	if cfg.Sites.Enabled {
		if !filepath.IsAbs(cfg.Sites.DataDir) {
			return errors.New("sites.data_dir must be an absolute path")
		}
		if strings.TrimSpace(cfg.Sites.NginxImage) == "" || strings.TrimSpace(cfg.Sites.OpenrestyImage) == "" || strings.TrimSpace(cfg.Sites.CaddyImage) == "" {
			return errors.New("sites images must not be empty")
		}
	}
	if !filepath.IsAbs(cfg.Databases.BackupDir) {
		return errors.New("databases.backup_dir must be an absolute path")
	}
	if cfg.SSH.Enabled {
		if !filepath.IsAbs(cfg.SSH.ConfigPath) || !filepath.IsAbs(cfg.SSH.DropinDir) {
			return errors.New("ssh.config_path and ssh.dropin_dir must be absolute paths")
		}
	}
	if cfg.Services.CommandTimeoutSecs < 5 || cfg.Services.CommandTimeoutSecs > 120 {
		return errors.New("services.command_timeout_seconds must be between 5 and 120")
	}
	switch strings.ToLower(cfg.Log.Level) {
	case "debug", "info", "warn", "error":
	default:
		return errors.New("log.level must be debug, info, warn or error")
	}
	cfg.Log.Level = strings.ToLower(cfg.Log.Level)
	return nil
}

func loadCredentials(path string) (*Credentials, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var creds Credentials
	if _, err := toml.Decode(string(data), &creds); err != nil {
		return nil, err
	}
	return &creds, nil
}

func writeTOMLAtomic(path string, value any) error {
	var buf bytes.Buffer
	if err := toml.NewEncoder(&buf).Encode(value); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, buf.Bytes(), 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (c *Config) SaveCredentials(nodeID, secret string) error {
	creds := &Credentials{NodeID: nodeID, Secret: secret}
	if err := os.MkdirAll(filepath.Dir(c.CredentialsPath), 0o700); err != nil {
		return err
	}
	if err := writeTOMLAtomic(c.CredentialsPath, creds); err != nil {
		return err
	}
	c.Credentials = creds
	return nil
}

// ClearRegistrationToken is best-effort cleanup: credentials take precedence on the next start.
func (c *Config) ClearRegistrationToken() error {
	if c.Auth.RegistrationToken == "" {
		return nil
	}
	c.Auth.RegistrationToken = ""
	return writeTOMLAtomic(c.ConfigPath, c.FileConfig)
}
