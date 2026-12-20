package sites

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

var (
	siteIDPattern      = regexp.MustCompile(`^[a-z0-9-]{8,64}$`)
	certIDPattern      = regexp.MustCompile(`^[a-z0-9-]{8,64}$`)
	domainPattern      = regexp.MustCompile(`^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	rootPattern        = regexp.MustCompile(`^/var/www(/[A-Za-z0-9._-]+)*$`)
	upstreamPattern    = regexp.MustCompile(`^https?://[A-Za-z0-9.\-_[\]@:]+(/[A-Za-z0-9._~\-/%!$&'()*+,;=:@]*)?$`)
	acmeTokenPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{8,128}$`)
	acmeKeyAuthPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`)
	containerName      = "xekipanel-web"
	containerHTTPPort  = 80
	containerHTTPSPort = 443
	acmeContainerDir   = "/var/www/acme"
	wwwContainerDir    = "/var/www"
)

type engineSpec struct {
	image      string
	confMount  string
	certsMount string
	testCmd    []string
	reloadCmd  []string
	ext        string
}

func (s SiteSpec) validate() error {
	if !siteIDPattern.MatchString(s.ID) {
		return apperr.New("invalid_params", "站点 ID 无效")
	}
	if len(s.Domains) == 0 || len(s.Domains) > 50 {
		return apperr.New("invalid_params", "站点域名数量无效")
	}
	for _, domain := range s.Domains {
		if !domainPattern.MatchString(domain) {
			return apperr.New("invalid_params", "域名格式无效: "+domain)
		}
	}
	switch s.Type {
	case "static":
		if !rootPattern.MatchString(s.Root) {
			return apperr.New("invalid_params", "静态目录必须位于 /var/www 下")
		}
	case "proxy":
		if _, err := normalizeUpstream(s.Upstream); err != nil {
			return err
		}
	default:
		return apperr.New("invalid_params", "不支持的站点类型")
	}
	return nil
}

func normalizeUpstream(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if !upstreamPattern.MatchString(raw) {
		return "", apperr.New("invalid_params", "上游地址必须是有效的 http(s) URL")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", apperr.New("invalid_params", "上游地址必须是有效的 http(s) URL")
	}
	host := parsed.Hostname()
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		hostPort := "host.docker.internal"
		if port := parsed.Port(); port != "" {
			hostPort += ":" + port
		}
		parsed.Host = hostPort
	}
	return parsed.String(), nil
}

func renderNginx(spec SiteSpec, certificateID string, certsMount string) (string, error) {
	var b strings.Builder
	domains := strings.Join(spec.Domains, " ")
	if spec.SSL {
		certPath := certsMount + "/" + certificateID + "/fullchain.pem"
		keyPath := certsMount + "/" + certificateID + "/privkey.pem"
		fmt.Fprintf(&b, "server {\n")
		fmt.Fprintf(&b, "    listen 80;\n    listen [::]:80;\n")
		fmt.Fprintf(&b, "    server_name %s;\n", domains)
		fmt.Fprintf(&b, "    location ^~ /.well-known/acme-challenge/ {\n        root %s;\n    }\n", acmeContainerDir)
		fmt.Fprintf(&b, "    location / {\n        return 301 https://$host$request_uri;\n    }\n}\n\n")
		fmt.Fprintf(&b, "server {\n")
		fmt.Fprintf(&b, "    listen 443 ssl;\n    listen [::]:443 ssl;\n")
		fmt.Fprintf(&b, "    server_name %s;\n", domains)
		fmt.Fprintf(&b, "    ssl_certificate %s;\n    ssl_certificate_key %s;\n", certPath, keyPath)
		fmt.Fprintf(&b, "    ssl_protocols TLSv1.2 TLSv1.3;\n")
		writeNginxLocation(&b, spec)
		b.WriteString("}\n")
		return b.String(), nil
	}
	b.WriteString("server {\n")
	b.WriteString("    listen 80;\n    listen [::]:80;\n")
	fmt.Fprintf(&b, "    server_name %s;\n", domains)
	fmt.Fprintf(&b, "    location ^~ /.well-known/acme-challenge/ {\n        root %s;\n    }\n", acmeContainerDir)
	writeNginxLocation(&b, spec)
	b.WriteString("}\n")
	return b.String(), nil
}

func writeNginxLocation(b *strings.Builder, spec SiteSpec) {
	if spec.Type == "static" {
		fmt.Fprintf(b, "    root %s;\n    index index.html index.htm;\n", spec.Root)
		b.WriteString("    location / {\n        try_files $uri $uri/ =404;\n    }\n")
		return
	}
	upstream, _ := normalizeUpstream(spec.Upstream)
	b.WriteString("    location / {\n")
	fmt.Fprintf(b, "        proxy_pass %s;\n", upstream)
	b.WriteString("        proxy_http_version 1.1;\n")
	b.WriteString("        proxy_set_header Host $host;\n")
	b.WriteString("        proxy_set_header X-Real-IP $remote_addr;\n")
	b.WriteString("        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
	b.WriteString("        proxy_set_header X-Forwarded-Proto $scheme;\n")
	b.WriteString("        proxy_set_header Upgrade $http_upgrade;\n")
	b.WriteString("        proxy_set_header Connection $xekipanel_connection_upgrade;\n")
	b.WriteString("        proxy_read_timeout 60s;\n")
	b.WriteString("    }\n")
}

func writeCaddyHandler(b *strings.Builder, domain string, spec SiteSpec, ssl bool, certificateID string, certsMount string) {
	address := "http://" + domain
	if ssl {
		address = "https://" + domain
	}
	fmt.Fprintf(b, "%s {\n", address)
	if ssl {
		certPath := certsMount + "/" + certificateID + "/fullchain.pem"
		keyPath := certsMount + "/" + certificateID + "/privkey.pem"
		fmt.Fprintf(b, "    tls %s %s\n", certPath, keyPath)
	}
	fmt.Fprintf(b, "    handle /.well-known/acme-challenge/* {\n        root * %s\n        file_server\n    }\n", acmeContainerDir)
	b.WriteString("    handle {\n")
	if spec.Type == "static" {
		fmt.Fprintf(b, "        root * %s\n        file_server\n", spec.Root)
	} else {
		upstream, _ := normalizeUpstream(spec.Upstream)
		fmt.Fprintf(b, "        reverse_proxy %s\n", upstream)
	}
	b.WriteString("    }\n}\n")
}

func renderCaddy(spec SiteSpec, certificateID string, certsMount string) (string, error) {
	var b strings.Builder
	for _, domain := range spec.Domains {
		if spec.SSL {
			fmt.Fprintf(&b, "http://%s {\n", domain)
			fmt.Fprintf(&b, "    handle /.well-known/acme-challenge/* {\n        root * %s\n        file_server\n    }\n", acmeContainerDir)
			b.WriteString("    handle {\n        redir https://{host}{uri} permanent\n    }\n}\n\n")
		}
		writeCaddyHandler(&b, domain, spec, spec.SSL, certificateID, certsMount)
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n") + "\n", nil
}

func renderSite(engine string, spec SiteSpec, certificateID string) (string, error) {
	if err := spec.validate(); err != nil {
		return "", err
	}
	switch engine {
	case "nginx":
		return renderNginx(spec, certificateID, "/etc/nginx/certs")
	case "openresty":
		return renderNginx(spec, certificateID, "/etc/nginx/certs")
	case "caddy":
		return renderCaddy(spec, certificateID, "/etc/caddy/certs")
	default:
		return "", apperr.New("sites_unavailable", "不支持的 Web 引擎")
	}
}
