package sites

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

type SiteSpec struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Domains  []string `json:"domains"`
	Type     string   `json:"type"`
	Root     string   `json:"root"`
	Upstream string   `json:"upstream"`
	SSL      bool     `json:"ssl"`
}

type CertificatePayload struct {
	ID      string `json:"id"`
	CertPem string `json:"certPem"`
	KeyPem  string `json:"keyPem"`
}

type ApplyRequest struct {
	Site        SiteSpec            `json:"site"`
	Certificate *CertificatePayload `json:"certificate"`
}

type PreviewRequest struct {
	Site          SiteSpec `json:"site"`
	CertificateID string   `json:"certificateId"`
}

type ConfigPreview struct {
	Engine  string `json:"engine"`
	Content string `json:"content"`
}

type ApplyConfigRequest struct {
	ID          string              `json:"id"`
	Content     string              `json:"content"`
	Certificate *CertificatePayload `json:"certificate"`
}

const maxConfigBytes = 256 * 1024

type RuntimeStatus struct {
	Engine    string `json:"engine"`
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	HttpPort  int    `json:"httpPort"`
	HttpsPort int    `json:"httpsPort"`
	Image     string `json:"image"`
}

type ActionResult struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
}

type Manager struct {
	cfg        config.SitesConfig
	dockerHost string
	logger     *slog.Logger

	dataDir    string
	wwwDir     string
	acmeDir    string
	confDir    string
	certsDir   string
	runtimeDir string

	// runDocker is swapped in tests so config rendering and rollback paths can be exercised without a Docker daemon.
	runDocker func(ctx context.Context, args ...string) (string, error)
}

func NewManager(cfg config.SitesConfig, dockerSocket string, logger *slog.Logger) *Manager {
	if strings.TrimSpace(dockerSocket) == "" {
		dockerSocket = "unix:///var/run/docker.sock"
	}
	m := &Manager{
		cfg:        cfg,
		dockerHost: dockerSocket,
		logger:     logger,
		dataDir:    cfg.DataDir,
		wwwDir:     filepath.Join(cfg.DataDir, "www"),
		acmeDir:    filepath.Join(cfg.DataDir, "acme"),
		confDir:    filepath.Join(cfg.DataDir, "conf"),
		certsDir:   filepath.Join(cfg.DataDir, "certs"),
		runtimeDir: filepath.Join(cfg.DataDir, "runtime"),
	}
	m.runDocker = m.execDocker
	return m
}

func (m *Manager) execDocker(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Env = append(os.Environ(), "DOCKER_HOST="+m.dockerHost)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func (m *Manager) enabled() error {
	if !m.cfg.Enabled {
		return apperr.New("sites_unavailable", "节点未启用网站管理")
	}
	return nil
}

func (m *Manager) spec() engineSpec {
	switch m.cfg.Engine {
	case "openresty":
		return engineSpec{
			image:      m.cfg.OpenrestyImage,
			confMount:  "/usr/local/openresty/nginx/conf/conf.d",
			certsMount: "/etc/nginx/certs",
			testCmd:    []string{"/usr/local/openresty/bin/openresty", "-t"},
			reloadCmd:  []string{"/usr/local/openresty/bin/openresty", "-s", "reload"},
			ext:        ".conf",
		}
	case "caddy":
		return engineSpec{
			image:      m.cfg.CaddyImage,
			confMount:  "/etc/caddy/sites",
			certsMount: "/etc/caddy/certs",
			testCmd:    []string{"caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"},
			reloadCmd:  []string{"caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"},
			ext:        ".caddy",
		}
	default:
		return engineSpec{
			image:      m.cfg.NginxImage,
			confMount:  "/etc/nginx/conf.d",
			certsMount: "/etc/nginx/certs",
			testCmd:    []string{"nginx", "-t"},
			reloadCmd:  []string{"nginx", "-s", "reload"},
			ext:        ".conf",
		}
	}
}

func (m *Manager) siteDir() string {
	if m.cfg.Engine == "caddy" {
		return filepath.Join(m.confDir, "sites")
	}
	return m.confDir
}

func (m *Manager) siteConfigPath(id string) string {
	return filepath.Join(m.siteDir(), id+m.spec().ext)
}

func (m *Manager) devDir() (string, string) {
	if m.cfg.Engine == "caddy" {
		return "/etc/caddy/certs", "/etc/caddy"
	}
	return "/etc/nginx/certs", "/etc/nginx"
}

func (m *Manager) Status() (RuntimeStatus, error) {
	spec := m.spec()
	status := RuntimeStatus{
		Engine:    m.cfg.Engine,
		HttpPort:  m.cfg.HttpPort,
		HttpsPort: m.cfg.HttpsPort,
		Image:     spec.image,
	}
	if !m.cfg.Enabled {
		return status, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := m.runDocker(ctx, "container", "inspect", "--format", "{{.State.Status}}", containerName)
	if err != nil {
		return status, nil
	}
	status.Installed = true
	status.Running = strings.TrimSpace(out) == "running"
	return status, nil
}

func yamlQuote(value string) string {
	return strconv.Quote(value)
}

func (m *Manager) composeFile() string {
	image := m.spec().image
	var b strings.Builder
	b.WriteString("services:\n")
	b.WriteString("  web:\n")
	fmt.Fprintf(&b, "    image: %s\n", yamlQuote(image))
	fmt.Fprintf(&b, "    container_name: %s\n", containerName)
	b.WriteString("    restart: unless-stopped\n")
	b.WriteString("    ports:\n")
	fmt.Fprintf(&b, "      - %s\n", yamlQuote(fmt.Sprintf("%d:%d", m.cfg.HttpPort, containerHTTPPort)))
	fmt.Fprintf(&b, "      - %s\n", yamlQuote(fmt.Sprintf("%d:%d", m.cfg.HttpsPort, containerHTTPSPort)))
	b.WriteString("    extra_hosts:\n")
	b.WriteString("      - \"host.docker.internal:host-gateway\"\n")
	b.WriteString("    volumes:\n")
	fmt.Fprintf(&b, "      - %s\n", yamlQuote(m.wwwDir+":"+wwwContainerDir))
	fmt.Fprintf(&b, "      - %s\n", yamlQuote(m.acmeDir+":"+acmeContainerDir+":ro"))
	if m.cfg.Engine == "caddy" {
		fmt.Fprintf(&b, "      - %s\n", yamlQuote(filepath.Join(m.confDir, "Caddyfile")+":/etc/caddy/Caddyfile:ro"))
		fmt.Fprintf(&b, "      - %s\n", yamlQuote(filepath.Join(m.confDir, "sites")+":"+m.spec().confMount+":ro"))
	} else {
		fmt.Fprintf(&b, "      - %s\n", yamlQuote(m.confDir+":"+m.spec().confMount+":ro"))
	}
	fmt.Fprintf(&b, "      - %s\n", yamlQuote(m.certsDir+":"+m.spec().certsMount+":ro"))
	return b.String()
}

func (m *Manager) writeDefaultConfig() error {
	if m.cfg.Engine == "caddy" {
		caddyfile := `{
    auto_https off
}

:80 {
    handle /.well-known/acme-challenge/* {
        root * /var/www/acme
        file_server
    }
    handle {
        respond 404
    }
}

import /etc/caddy/sites/*.caddy
`
		if err := writeFileAtomic(filepath.Join(m.confDir, "Caddyfile"), []byte(caddyfile), 0o644); err != nil {
			return err
		}
		empty := filepath.Join(m.confDir, "sites", "00-empty.caddy")
		if _, err := os.Stat(empty); errors.Is(err, os.ErrNotExist) {
			return writeFileAtomic(empty, []byte("# managed by xekipanel\n"), 0o644)
		}
		return nil
	}
	defaultConf := `map $http_upgrade $xekipanel_connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/acme;
    }
    location / {
        return 404;
    }
}
`
	return writeFileAtomic(filepath.Join(m.confDir, "00-default.conf"), []byte(defaultConf), 0o644)
}

func (m *Manager) Install() (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	for _, dir := range []string{m.wwwDir, m.acmeDir, m.siteDir(), m.certsDir, m.runtimeDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return ActionResult{}, apperr.New("filesystem_error", "无法创建运行时目录: "+err.Error())
		}
	}
	if err := m.writeDefaultConfig(); err != nil {
		return ActionResult{}, apperr.New("filesystem_error", "无法写入默认配置: "+err.Error())
	}
	composePath := filepath.Join(m.runtimeDir, "compose.yaml")
	if err := writeFileAtomic(composePath, []byte(m.composeFile()), 0o600); err != nil {
		return ActionResult{}, apperr.New("filesystem_error", "无法写入 Compose 文件: "+err.Error())
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	out, err := m.runDocker(ctx, "compose", "-p", containerName, "-f", composePath, "up", "-d")
	if err != nil {
		return ActionResult{}, apperr.New("runtime_install_failed", "部署 Web 运行时失败: "+tail(out, err, 800))
	}
	return ActionResult{OK: true, Output: tailText(out, 4000)}, nil
}

func dockerContainerMissing(text string) bool {
	lower := strings.ToLower(text)
	return strings.Contains(lower, "no such container") || strings.Contains(lower, "no such object")
}

// RemoveRuntime tears down the Docker web runtime and its compose metadata while keeping site data
// (www, conf, certs, acme) so a later Install can bring the configured sites back without data loss.
func (m *Manager) RemoveRuntime() (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	composePath := filepath.Join(m.runtimeDir, "compose.yaml")
	var outputs []string
	if _, err := os.Stat(composePath); err == nil {
		out, downErr := m.runDocker(ctx, "compose", "-p", containerName, "-f", composePath, "down", "--remove-orphans")
		if strings.TrimSpace(out) != "" {
			outputs = append(outputs, out)
		}
		if downErr != nil {
			rmOut, rmErr := m.runDocker(ctx, "rm", "-f", containerName)
			if strings.TrimSpace(rmOut) != "" {
				outputs = append(outputs, rmOut)
			}
			if rmErr != nil && !dockerContainerMissing(out+rmOut+rmErr.Error()) {
				return ActionResult{}, apperr.New("runtime_remove_failed", "删除 Web 运行时失败: "+tail(rmOut, rmErr, 800))
			}
		}
	} else {
		out, rmErr := m.runDocker(ctx, "rm", "-f", containerName)
		if strings.TrimSpace(out) != "" {
			outputs = append(outputs, out)
		}
		if rmErr != nil && !dockerContainerMissing(out+rmErr.Error()) {
			return ActionResult{}, apperr.New("runtime_remove_failed", "删除 Web 运行时失败: "+tail(out, rmErr, 800))
		}
	}
	if err := os.RemoveAll(m.runtimeDir); err != nil {
		return ActionResult{}, apperr.New("filesystem_error", "无法清理运行时文件: "+err.Error())
	}
	return ActionResult{OK: true, Output: tailText(strings.Join(outputs, "\n"), 4000)}, nil
}

func (m *Manager) ensureRunning() error {
	status, err := m.Status()
	if err != nil {
		return err
	}
	if !status.Running {
		return apperr.New("runtime_not_running", "Web 运行时尚未部署或未运行，请先在网站页部署运行时")
	}
	return nil
}

func tail(out string, err error, max int) string {
	text := strings.TrimSpace(out)
	if text == "" && err != nil {
		text = err.Error()
	}
	if len(text) > max {
		text = "…" + text[len(text)-max:]
	}
	return text
}

func tailText(text string, max int) string {
	text = strings.TrimSpace(text)
	if len(text) > max {
		text = "…" + text[len(text)-max:]
	}
	return text
}

func (m *Manager) validateConfig() error {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	args := append([]string{"exec", containerName}, m.spec().testCmd...)
	out, err := m.runDocker(ctx, args...)
	if err != nil {
		return apperr.New("config_invalid", "配置校验失败: "+tail(out, err, 1000))
	}
	return nil
}

func (m *Manager) reloadEngine() error {
	var lastOut string
	var lastErr error
	for attempt := 0; attempt < 6; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		args := append([]string{"exec", containerName}, m.spec().reloadCmd...)
		out, err := m.runDocker(ctx, args...)
		cancel()
		if err == nil {
			return nil
		}
		lastOut, lastErr = out, err
		text := strings.ToLower(out + " " + err.Error())
		if m.cfg.Engine != "caddy" && (strings.Contains(text, "invalid pid") || strings.Contains(text, "no such file")) {
			// nginx -s reload reads the pid file, which can still be empty right after the container starts.
			// The container's main process is always the nginx master (PID 1), so signal it directly.
			hctx, hcancel := context.WithTimeout(context.Background(), 10*time.Second)
			hout, herr := m.runDocker(hctx, "exec", containerName, "kill", "-HUP", "1")
			hcancel()
			if herr == nil {
				return nil
			}
			lastOut = hout
			lastErr = herr
		}
		time.Sleep(time.Duration(250*(attempt+1)) * time.Millisecond)
	}
	return apperr.New("reload_failed", "重载失败: "+tail(lastOut, lastErr, 800))
}

func (m *Manager) Reload() (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	if err := m.ensureRunning(); err != nil {
		return ActionResult{}, err
	}
	if err := m.validateConfig(); err != nil {
		return ActionResult{}, err
	}
	if err := m.reloadEngine(); err != nil {
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Output: "reloaded"}, nil
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// writeCertificatePair validates the key pair, writes it under certs/<id>, and returns a rollback.
func (m *Manager) writeCertificatePair(id, certPem, keyPem string) (func(), error) {
	if !certIDPattern.MatchString(id) {
		return nil, apperr.New("invalid_params", "证书 ID 无效")
	}
	if _, err := tls.X509KeyPair([]byte(certPem), []byte(keyPem)); err != nil {
		return nil, apperr.New("invalid_certificate", "证书与私钥不匹配或格式无效")
	}
	dir := filepath.Join(m.certsDir, id)
	certPath := filepath.Join(dir, "fullchain.pem")
	keyPath := filepath.Join(dir, "privkey.pem")
	oldCert, certErr := os.ReadFile(certPath)
	oldKey, keyErr := os.ReadFile(keyPath)
	restore := func() {
		if certErr == nil && keyErr == nil {
			_ = writeFileAtomic(certPath, oldCert, 0o644)
			_ = writeFileAtomic(keyPath, oldKey, 0o600)
		} else {
			_ = os.Remove(certPath)
			_ = os.Remove(keyPath)
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, apperr.New("filesystem_error", "无法创建证书目录")
	}
	if err := writeFileAtomic(certPath, []byte(strings.TrimSpace(certPem)+"\n"), 0o644); err != nil {
		return nil, apperr.New("filesystem_error", "无法写入证书文件")
	}
	if err := writeFileAtomic(keyPath, []byte(strings.TrimSpace(keyPem)+"\n"), 0o600); err != nil {
		restore()
		return nil, apperr.New("filesystem_error", "无法写入私钥文件")
	}
	return restore, nil
}

func validateConfigContent(content string) error {
	if !utf8.ValidString(content) {
		return apperr.New("invalid_params", "配置内容必须是有效的 UTF-8 文本")
	}
	if strings.ContainsRune(content, '\x00') {
		return apperr.New("invalid_params", "配置内容不能包含 NUL 字符")
	}
	if strings.TrimSpace(content) == "" {
		return apperr.New("invalid_params", "配置内容不能为空")
	}
	if len(content) > maxConfigBytes {
		return apperr.New("invalid_params", "配置内容不能超过 256 KiB")
	}
	return nil
}

func (m *Manager) PreviewConfig(req PreviewRequest) (ConfigPreview, error) {
	if err := m.enabled(); err != nil {
		return ConfigPreview{}, err
	}
	certificateID := ""
	if req.Site.SSL {
		if !certIDPattern.MatchString(req.CertificateID) {
			return ConfigPreview{}, apperr.New("invalid_params", "证书 ID 无效")
		}
		certificateID = req.CertificateID
	}
	content, err := renderSite(m.cfg.Engine, req.Site, certificateID)
	if err != nil {
		return ConfigPreview{}, err
	}
	return ConfigPreview{Engine: m.cfg.Engine, Content: content}, nil
}

func (m *Manager) ApplyConfig(req ApplyConfigRequest) (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	if !siteIDPattern.MatchString(req.ID) {
		return ActionResult{}, apperr.New("invalid_params", "站点 ID 无效")
	}
	if err := validateConfigContent(req.Content); err != nil {
		return ActionResult{}, err
	}
	if err := m.ensureRunning(); err != nil {
		return ActionResult{}, err
	}
	restoreCert := func() {}
	if req.Certificate != nil {
		restore, err := m.writeCertificatePair(req.Certificate.ID, req.Certificate.CertPem, req.Certificate.KeyPem)
		if err != nil {
			return ActionResult{}, err
		}
		restoreCert = restore
	}
	output, err := m.applyConfig(req.ID, req.Content)
	if err != nil {
		restoreCert()
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Output: output}, nil
}

func (m *Manager) ApplySite(req ApplyRequest) (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	spec := req.Site
	if err := spec.validate(); err != nil {
		return ActionResult{}, err
	}
	certificateID := ""
	if spec.SSL {
		if req.Certificate == nil {
			return ActionResult{}, apperr.New("invalid_params", "开启 HTTPS 需要提供证书")
		}
		if !certIDPattern.MatchString(req.Certificate.ID) {
			return ActionResult{}, apperr.New("invalid_params", "证书 ID 无效")
		}
		certificateID = req.Certificate.ID
	}
	content, err := renderSite(m.cfg.Engine, spec, certificateID)
	if err != nil {
		return ActionResult{}, err
	}
	if err := m.ensureRunning(); err != nil {
		return ActionResult{}, err
	}
	restoreCert := func() {}
	if spec.SSL {
		restoreCert, err = m.writeCertificatePair(certificateID, req.Certificate.CertPem, req.Certificate.KeyPem)
		if err != nil {
			return ActionResult{}, err
		}
	}
	if spec.Type == "static" {
		rel := strings.TrimPrefix(spec.Root, "/var/www")
		rel = strings.TrimPrefix(rel, "/")
		if rel != "" {
			if err := os.MkdirAll(filepath.Join(m.wwwDir, rel), 0o755); err != nil {
				restoreCert()
				return ActionResult{}, apperr.New("filesystem_error", "无法创建站点目录")
			}
		}
	}
	output, err := m.applyConfig(spec.ID, content)
	if err != nil {
		restoreCert()
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Output: output}, nil
}

func (m *Manager) applyConfig(id, content string) (string, error) {
	dir := m.siteDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", apperr.New("filesystem_error", "无法创建配置目录")
	}
	finalPath := m.siteConfigPath(id)
	oldContent, oldErr := os.ReadFile(finalPath)
	ext := m.spec().ext
	candidate := filepath.Join(dir, id+".candidate"+ext)
	if err := writeFileAtomic(candidate, []byte(content), 0o644); err != nil {
		return "", apperr.New("filesystem_error", "无法写入站点配置")
	}
	restoreOld := func() {
		if oldErr == nil {
			_ = writeFileAtomic(finalPath, oldContent, 0o644)
		} else {
			_ = os.Remove(finalPath)
		}
	}
	if err := m.validateConfig(); err != nil {
		_ = os.Remove(candidate)
		return "", err
	}
	if err := os.Rename(candidate, finalPath); err != nil {
		_ = os.Remove(candidate)
		return "", apperr.New("filesystem_error", "无法保存站点配置")
	}
	if err := m.reloadEngine(); err != nil {
		restoreOld()
		_ = m.reloadEngine()
		return "", err
	}
	return "ok", nil
}

func (m *Manager) RemoveSite(id string) (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	if !siteIDPattern.MatchString(id) {
		return ActionResult{}, apperr.New("invalid_params", "站点 ID 无效")
	}
	finalPath := m.siteConfigPath(id)
	oldContent, err := os.ReadFile(finalPath)
	if errors.Is(err, os.ErrNotExist) {
		return ActionResult{OK: true, Output: ""}, nil
	}
	if err != nil {
		return ActionResult{}, apperr.New("filesystem_error", "无法读取站点配置")
	}
	status, _ := m.Status()
	if !status.Running {
		if err := os.Remove(finalPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return ActionResult{}, apperr.New("filesystem_error", "无法删除站点配置")
		}
		return ActionResult{OK: true, Output: ""}, nil
	}
	if err := os.Remove(finalPath); err != nil {
		return ActionResult{}, apperr.New("filesystem_error", "无法删除站点配置")
	}
	if err := m.validateConfig(); err != nil {
		_ = writeFileAtomic(finalPath, oldContent, 0o644)
		return ActionResult{}, err
	}
	if err := m.reloadEngine(); err != nil {
		_ = writeFileAtomic(finalPath, oldContent, 0o644)
		_ = m.reloadEngine()
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Output: "ok"}, nil
}

func (m *Manager) DeployCertificate(id, certPem, keyPem string) (ActionResult, error) {
	if err := m.enabled(); err != nil {
		return ActionResult{}, err
	}
	restore, err := m.writeCertificatePair(id, certPem, keyPem)
	if err != nil {
		return ActionResult{}, err
	}
	status, _ := m.Status()
	if !status.Running {
		return ActionResult{OK: true, Output: "已写入证书文件，运行时启动后生效"}, nil
	}
	if err := m.validateConfig(); err != nil {
		restore()
		return ActionResult{}, err
	}
	if err := m.reloadEngine(); err != nil {
		restore()
		_ = m.reloadEngine()
		return ActionResult{}, err
	}
	return ActionResult{OK: true, Output: "ok"}, nil
}

func (m *Manager) WriteAcme(token, keyAuthorization string) error {
	if !acmeTokenPattern.MatchString(token) || !acmeKeyAuthPattern.MatchString(keyAuthorization) {
		return apperr.New("invalid_params", "ACME 验证参数无效")
	}
	dir := filepath.Join(m.acmeDir, ".well-known", "acme-challenge")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return apperr.New("filesystem_error", "无法创建 ACME 验证目录")
	}
	if err := writeFileAtomic(filepath.Join(dir, token), []byte(keyAuthorization), 0o644); err != nil {
		return apperr.New("filesystem_error", "无法写入 ACME 验证文件")
	}
	return nil
}

func (m *Manager) RemoveAcme(token string) error {
	if !acmeTokenPattern.MatchString(token) {
		return apperr.New("invalid_params", "ACME 验证参数无效")
	}
	err := os.Remove(filepath.Join(m.acmeDir, ".well-known", "acme-challenge", token))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return apperr.New("filesystem_error", "无法删除 ACME 验证文件")
	}
	return nil
}
