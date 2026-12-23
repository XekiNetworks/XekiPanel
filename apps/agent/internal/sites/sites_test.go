package sites

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

func newTestManager(t *testing.T, engine string) (*Manager, *[]string) {
	t.Helper()
	cfg := config.SitesConfig{
		Enabled:        true,
		Engine:         engine,
		DataDir:        t.TempDir(),
		HttpPort:       80,
		HttpsPort:      443,
		NginxImage:     "nginx:1.27-alpine",
		OpenrestyImage: "openresty/openresty:alpine",
		CaddyImage:     "caddy:2-alpine",
	}
	m := NewManager(cfg, "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	var calls []string
	m.runDocker = func(_ context.Context, args ...string) (string, error) {
		calls = append(calls, strings.Join(args, " "))
		if len(args) >= 2 && args[0] == "container" && args[1] == "inspect" {
			return "running", nil
		}
		return "", nil
	}
	return m, &calls
}

func selfSigned(t *testing.T) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "example.com"},
		DNSNames:     []string{"example.com"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDer, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPem := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDer})
	return string(cert), string(keyPem)
}

func TestRenderNginxAndCaddy(t *testing.T) {
	static := SiteSpec{ID: "site-00000001", Name: "web", Domains: []string{"example.com", "www.example.com"}, Type: "static", Root: "/var/www/web"}
	out, err := renderSite("nginx", static, "")
	if err != nil {
		t.Fatalf("render nginx static: %v", err)
	}
	for _, want := range []string{"listen 80;", "server_name example.com www.example.com;", "root /var/www/web;", "location ^~ /.well-known/acme-challenge/", "root /var/www/acme;"} {
		if !strings.Contains(out, want) {
			t.Fatalf("nginx static output missing %q:\n%s", want, out)
		}
	}

	proxy := SiteSpec{ID: "site-00000002", Name: "api", Domains: []string{"api.example.com"}, Type: "proxy", Upstream: "http://127.0.0.1:8080/app"}
	out, err = renderSite("nginx", proxy, "")
	if err != nil {
		t.Fatalf("render nginx proxy: %v", err)
	}
	if !strings.Contains(out, "proxy_pass http://host.docker.internal:8080/app;") {
		t.Fatalf("loopback upstream not translated:\n%s", out)
	}
	if !strings.Contains(out, "proxy_set_header Connection $xekipanel_connection_upgrade;") {
		t.Fatalf("websocket header missing:\n%s", out)
	}

	ssl := SiteSpec{ID: "site-00000003", Name: "secure", Domains: []string{"secure.example.com"}, Type: "static", Root: "/var/www/secure", SSL: true}
	out, err = renderSite("nginx", ssl, "cert-00000001")
	if err != nil {
		t.Fatalf("render nginx ssl: %v", err)
	}
	for _, want := range []string{"listen 443 ssl;", "ssl_certificate /etc/nginx/certs/cert-00000001/fullchain.pem;", "return 301 https://$host$request_uri;"} {
		if !strings.Contains(out, want) {
			t.Fatalf("nginx ssl output missing %q:\n%s", want, out)
		}
	}

	out, err = renderSite("caddy", proxy, "")
	if err != nil {
		t.Fatalf("render caddy: %v", err)
	}
	for _, want := range []string{"http://api.example.com {", "reverse_proxy http://host.docker.internal:8080/app", "handle /.well-known/acme-challenge/*"} {
		if !strings.Contains(out, want) {
			t.Fatalf("caddy output missing %q:\n%s", want, out)
		}
	}

	out, err = renderSite("caddy", ssl, "cert-00000001")
	if err != nil {
		t.Fatalf("render caddy ssl: %v", err)
	}
	if !strings.Contains(out, "tls /etc/caddy/certs/cert-00000001/fullchain.pem /etc/caddy/certs/cert-00000001/privkey.pem") ||
		!strings.Contains(out, "redir https://{host}{uri} permanent") {
		t.Fatalf("caddy ssl output unexpected:\n%s", out)
	}

	if _, err := renderSite("nginx", SiteSpec{ID: "bad", Name: "x", Domains: []string{"example.com"}, Type: "static", Root: "/etc"}, ""); err == nil {
		t.Fatalf("expected root outside /var/www to be rejected")
	}
	if _, err := renderSite("nginx", SiteSpec{ID: "site-00000001", Name: "x", Domains: []string{"example.com; include /etc/passwd"}, Type: "static", Root: "/var/www"}, ""); err == nil {
		t.Fatalf("expected invalid domain to be rejected")
	}
}

func TestApplySiteRollsBackOnValidationFailure(t *testing.T) {
	m, calls := newTestManager(t, "nginx")
	cert, key := selfSigned(t)
	spec := SiteSpec{ID: "site-00000001", Name: "web", Domains: []string{"example.com"}, Type: "proxy", Upstream: "http://127.0.0.1:8080", SSL: true}
	req := ApplyRequest{Site: spec, Certificate: &CertificatePayload{ID: "cert-00000001", CertPem: cert, KeyPem: key}}

	if _, err := m.ApplySite(req); err != nil {
		t.Fatalf("first apply: %v", err)
	}
	finalPath := filepath.Join(m.confDir, "site-00000001.conf")
	original, err := os.ReadFile(finalPath)
	if err != nil {
		t.Fatalf("site config not written: %v", err)
	}
	keyInfo, err := os.Stat(filepath.Join(m.certsDir, "cert-00000001", "privkey.pem"))
	if err != nil || keyInfo.Mode().Perm() != 0o600 {
		t.Fatalf("private key missing or wrong mode: %v %v", keyInfo, err)
	}

	// Next apply fails validation; the resolved config and certificate files must stay untouched.
	m.runDocker = func(_ context.Context, args ...string) (string, error) {
		*calls = append(*calls, strings.Join(args, " "))
		if len(args) >= 2 && args[0] == "container" && args[1] == "inspect" {
			return "running", nil
		}
		if len(args) >= 2 && args[0] == "exec" && args[len(args)-1] == "-t" {
			return "nginx: [emerg] invalid upstream", errors.New("exit status 1")
		}
		return "", nil
	}
	bad := req
	bad.Site.Upstream = "http://127.0.0.1:9999"
	_, err = m.ApplySite(bad)
	if err == nil {
		t.Fatalf("expected validation failure")
	}
	if appErr, ok := apperr.From(err); !ok || appErr.Code != "config_invalid" {
		t.Fatalf("expected config_invalid, got %v", err)
	}
	after, _ := os.ReadFile(finalPath)
	if string(after) != string(original) {
		t.Fatalf("config changed after failed validation")
	}
	if _, statErr := os.Stat(filepath.Join(m.confDir, "site-00000001.candidate.conf")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("candidate config left behind")
	}
}

func TestInstallWritesComposeAndDefaultConfig(t *testing.T) {
	m, calls := newTestManager(t, "caddy")
	if _, err := m.Install(); err != nil {
		t.Fatalf("install: %v", err)
	}
	compose, err := os.ReadFile(filepath.Join(m.runtimeDir, "compose.yaml"))
	if err != nil {
		t.Fatalf("compose missing: %v", err)
	}
	for _, want := range []string{"image: \"caddy:2-alpine\"", "container_name: xekipanel-web", "\"80:80\"", "\"443:443\"", "host.docker.internal:host-gateway"} {
		if !strings.Contains(string(compose), want) {
			t.Fatalf("compose missing %q:\n%s", want, compose)
		}
	}
	if _, err := os.Stat(filepath.Join(m.confDir, "Caddyfile")); err != nil {
		t.Fatalf("Caddyfile missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(m.confDir, "sites", "00-empty.caddy")); err != nil {
		t.Fatalf("caddy placeholder missing: %v", err)
	}
	found := false
	for _, c := range *calls {
		if strings.Contains(c, "compose -p xekipanel-web") && strings.Contains(c, "up -d") {
			found = true
		}
	}
	if !found {
		t.Fatalf("docker compose up was not invoked: %v", *calls)
	}
}

func TestRemoveRuntimeCleansContainerAndComposeButKeepsSiteData(t *testing.T) {
	m, calls := newTestManager(t, "nginx")
	if _, err := m.Install(); err != nil {
		t.Fatalf("install: %v", err)
	}
	marker := filepath.Join(m.wwwDir, "keep.txt")
	if err := os.WriteFile(marker, []byte("site-data"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	result, err := m.RemoveRuntime()
	if err != nil || !result.OK {
		t.Fatalf("RemoveRuntime: %+v err=%v", result, err)
	}
	if _, err := os.Stat(m.runtimeDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("runtime directory should be removed")
	}
	if content, err := os.ReadFile(marker); err != nil || string(content) != "site-data" {
		t.Fatalf("site data should be preserved: %q err=%v", content, err)
	}
	foundComposeDown := false
	for _, call := range *calls {
		if strings.Contains(call, "compose -p xekipanel-web") && strings.Contains(call, "down --remove-orphans") {
			foundComposeDown = true
		}
	}
	if !foundComposeDown {
		t.Fatalf("expected docker compose down, got %v", *calls)
	}

	// Without a compose file the container is removed directly.
	*calls = nil
	if _, err := m.RemoveRuntime(); err != nil {
		t.Fatalf("second RemoveRuntime: %v", err)
	}
	if len(*calls) == 0 || !strings.Contains((*calls)[0], "rm -f xekipanel-web") {
		t.Fatalf("expected direct container removal, got %v", *calls)
	}

	// Real Docker failures must surface instead of silently pretending the environment is gone.
	m.runDocker = func(_ context.Context, args ...string) (string, error) {
		return "Cannot connect to the Docker daemon", errors.New("exit status 1")
	}
	_, err = m.RemoveRuntime()
	if err == nil {
		t.Fatalf("expected runtime_remove_failed")
	}
	if appErr, ok := apperr.From(err); !ok || appErr.Code != "runtime_remove_failed" {
		t.Fatalf("expected runtime_remove_failed, got %v", err)
	}
}

func TestAcmeFilesAndCertificateDeploy(t *testing.T) {
	m, _ := newTestManager(t, "nginx")
	if err := m.WriteAcme("token_123456", "token_123456.thumbprint"); err != nil {
		t.Fatalf("write acme: %v", err)
	}
	path := filepath.Join(m.acmeDir, ".well-known", "acme-challenge", "token_123456")
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "token_123456.thumbprint" {
		t.Fatalf("acme challenge file unexpected: %v %q", err, data)
	}
	if err := m.RemoveAcme("token_123456"); err != nil {
		t.Fatalf("remove acme: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("acme challenge file not removed")
	}
	if err := m.WriteAcme("../escape", "a.b"); err == nil {
		t.Fatalf("expected invalid token to be rejected")
	}

	cert, key := selfSigned(t)
	if _, err := m.DeployCertificate("cert-00000002", cert, key); err != nil {
		t.Fatalf("deploy cert: %v", err)
	}
	if _, err := m.DeployCertificate("cert-00000002", cert, strings.Replace(key, "EC PRIVATE", "RSA PRIVATE", 1)); err == nil {
		t.Fatalf("expected mismatched key to be rejected")
	}
}

func TestPreviewAndApplyCustomConfigAcrossEngines(t *testing.T) {
	cases := []struct {
		engine      string
		configPath  func(m *Manager, id string) string
		containsCmd string
	}{
		{"nginx", func(m *Manager, id string) string { return filepath.Join(m.confDir, id+".conf") }, "nginx -t"},
		{"openresty", func(m *Manager, id string) string { return filepath.Join(m.confDir, id+".conf") }, "/usr/local/openresty/bin/openresty -t"},
		{"caddy", func(m *Manager, id string) string { return filepath.Join(m.confDir, "sites", id+".caddy") }, "caddy validate"},
	}
	spec := SiteSpec{ID: "site-00000011", Name: "web", Domains: []string{"example.com"}, Type: "static", Root: "/var/www/web"}

	for _, tc := range cases {
		t.Run(tc.engine, func(t *testing.T) {
			m, calls := newTestManager(t, tc.engine)
			preview, err := m.PreviewConfig(PreviewRequest{Site: spec})
			if err != nil {
				t.Fatalf("preview: %v", err)
			}
			if preview.Engine != tc.engine || !strings.Contains(preview.Content, "example.com") ||
				(tc.engine == "caddy" && !strings.Contains(preview.Content, "file_server")) ||
				(tc.engine != "caddy" && !strings.Contains(preview.Content, "listen 80;")) {
				t.Fatalf("unexpected preview: %+v", preview)
			}
			if _, err := os.Stat(tc.configPath(m, spec.ID)); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("preview must not write config file")
			}

			custom := "# custom prefix\n" + preview.Content + "# custom suffix\n"
			if _, err := m.ApplyConfig(ApplyConfigRequest{ID: spec.ID, Content: custom}); err != nil {
				t.Fatalf("apply custom config: %v", err)
			}
			data, err := os.ReadFile(tc.configPath(m, spec.ID))
			if err != nil || string(data) != custom {
				t.Fatalf("custom config not preserved verbatim: %q err=%v", data, err)
			}
			foundValidate := false
			for _, call := range *calls {
				if strings.Contains(call, tc.containsCmd) {
					foundValidate = true
				}
			}
			if !foundValidate {
				t.Fatalf("expected engine validation command %q, got %v", tc.containsCmd, *calls)
			}

			m.runDocker = func(_ context.Context, args ...string) (string, error) {
				*calls = append(*calls, strings.Join(args, " "))
				if len(args) >= 2 && args[0] == "container" && args[1] == "inspect" {
					return "running", nil
				}
				if len(args) >= 2 && args[0] == "exec" {
					return "invalid config", errors.New("exit status 1")
				}
				return "", nil
			}
			if _, err := m.ApplyConfig(ApplyConfigRequest{ID: spec.ID, Content: "# broken\n"}); err == nil {
				t.Fatalf("expected validation failure")
			}
			after, _ := os.ReadFile(tc.configPath(m, spec.ID))
			if string(after) != custom {
				t.Fatalf("failed validation changed the live config")
			}
			if _, err := os.Stat(tc.configPath(m, spec.ID)); err != nil {
				t.Fatalf("live config disappeared: %v", err)
			}
			candidate := filepath.Join(filepath.Dir(tc.configPath(m, spec.ID)), spec.ID+".candidate"+m.spec().ext)
			if _, err := os.Stat(candidate); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("candidate config left behind")
			}
		})
	}
}

func TestApplyCustomConfigRejectsInvalidInput(t *testing.T) {
	m, _ := newTestManager(t, "nginx")
	badContents := []string{"", "   \n", "bad\x00config", strings.Repeat("x", maxConfigBytes+1)}
	for _, content := range badContents {
		if _, err := m.ApplyConfig(ApplyConfigRequest{ID: "site-00000011", Content: content}); err == nil {
			t.Fatalf("expected invalid content to be rejected")
		}
	}
	if _, err := m.ApplyConfig(ApplyConfigRequest{ID: "../escape", Content: "server {}"}); err == nil {
		t.Fatalf("expected invalid site id to be rejected")
	}
	if _, err := m.PreviewConfig(PreviewRequest{Site: SiteSpec{ID: "site-00000011", Name: "ssl", Domains: []string{"example.com"}, Type: "static", Root: "/var/www", SSL: true}}); err == nil {
		t.Fatalf("expected SSL preview without certificate id to be rejected")
	}
}
