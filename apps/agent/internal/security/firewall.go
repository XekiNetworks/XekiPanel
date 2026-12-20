package security

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type FirewallRule struct {
	Number   int    `json:"number"`
	Action   string `json:"action"`
	Port     string `json:"port"`
	Protocol string `json:"protocol"`
	From     string `json:"from"`
	Raw      string `json:"raw"`
}

type FirewallStatus struct {
	Backend         string         `json:"backend"`
	Available       bool           `json:"available"`
	Active          bool           `json:"active"`
	DefaultIncoming string         `json:"defaultIncoming"`
	Rules           []FirewallRule `json:"rules"`
	Output          string         `json:"output"`
}

type FirewallRuleInput struct {
	Action   string `json:"action"`
	Port     string `json:"port"`
	Protocol string `json:"protocol"`
	From     string `json:"from"`
}

var ufwRulePattern = regexp.MustCompile(`^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT)(?:\s+IN)?\s+(.+)$`)
var portPattern = regexp.MustCompile(`^[0-9]{1,5}(:[0-9]{1,5})?$`)

func (m *Manager) firewallBackend() string {
	if _, err := m.lookPath("ufw"); err == nil {
		return "ufw"
	}
	if _, err := m.lookPath("firewall-cmd"); err == nil {
		return "firewalld"
	}
	return "none"
}

func (m *Manager) FirewallStatus() (FirewallStatus, error) {
	backend := m.firewallBackend()
	status := FirewallStatus{Backend: backend, Rules: []FirewallRule{}}
	switch backend {
	case "none":
		return status, nil
	case "ufw":
		verbose, err := m.run("ufw", "status", "verbose")
		if err != nil {
			return status, apperr.New("firewall_error", "无法读取 ufw 状态: "+strings.TrimSpace(verbose))
		}
		status.Available = true
		status.Output = verbose
		for _, line := range strings.Split(verbose, "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "Status:") {
				status.Active = strings.Contains(strings.ToLower(line), "active") && !strings.Contains(strings.ToLower(line), "inactive")
			}
			if strings.HasPrefix(line, "Default:") {
				rest := strings.TrimSpace(strings.TrimPrefix(line, "Default:"))
				if idx := strings.Index(rest, " (incoming)"); idx > 0 {
					status.DefaultIncoming = strings.TrimSpace(rest[:idx])
				}
			}
		}
		numbered, err := m.run("ufw", "status", "numbered")
		if err != nil {
			return status, apperr.New("firewall_error", "无法读取 ufw 规则: "+strings.TrimSpace(numbered))
		}
		for _, line := range strings.Split(numbered, "\n") {
			match := ufwRulePattern.FindStringSubmatch(strings.TrimSpace(line))
			if match == nil {
				continue
			}
			number, _ := strconv.Atoi(match[1])
			to := strings.TrimSpace(match[2])
			action := strings.ToLower(match[3])
			if action != "allow" {
				action = "deny"
			}
			from := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(match[4]), "(v6)"))
			to = strings.TrimSpace(strings.TrimSuffix(to, "(v6)"))
			port := to
			protocol := "any"
			if idx := strings.Index(to, " "); idx > 0 {
				port = to[:idx]
			}
			if idx := strings.Index(port, "/"); idx > 0 {
				protocol = port[idx+1:]
				port = port[:idx]
			}
			status.Rules = append(status.Rules, FirewallRule{
				Number:   number,
				Action:   action,
				Port:     port,
				Protocol: protocol,
				From:     from,
				Raw:      strings.TrimSpace(line),
			})
		}
		return status, nil
	default:
		state, err := m.run("firewall-cmd", "--state")
		if err != nil {
			return status, nil
		}
		status.Available = true
		status.Active = strings.TrimSpace(state) == "running"
		status.Output = state
		zone, err := m.run("firewall-cmd", "--get-default-zone")
		if err != nil {
			return status, nil
		}
		zone = strings.TrimSpace(zone)
		list, err := m.run("firewall-cmd", "--list-all", "--zone="+zone)
		if err != nil {
			return status, nil
		}
		status.Output = strings.TrimSpace(zone + "\n" + list)
		number := 0
		for _, line := range strings.Split(list, "\n") {
			line = strings.TrimSpace(line)
			switch {
			case strings.HasPrefix(line, "ports:"):
				for _, port := range strings.Fields(strings.TrimSpace(strings.TrimPrefix(line, "ports:"))) {
					number++
					proto := "tcp"
					p := port
					if idx := strings.Index(port, "/"); idx > 0 {
						proto = port[idx+1:]
						p = port[:idx]
					}
					status.Rules = append(status.Rules, FirewallRule{Number: number, Action: "allow", Port: p, Protocol: proto, From: "Anywhere", Raw: line})
				}
			case strings.HasPrefix(line, "rich rules:"):
				for _, rule := range splitFirewalldRichRules(strings.TrimSpace(strings.TrimPrefix(line, "rich rules:"))) {
					number++
					status.Rules = append(status.Rules, parseFirewalldRichRule(number, rule))
				}
			}
		}
		return status, nil
	}
}

func splitFirewalldRichRules(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	re := regexp.MustCompile(`rule family="[^"]+"[^\n]*?(?:accept|reject|drop)`)
	return re.FindAllString(raw, -1)
}

var richSourcePattern = regexp.MustCompile(`source address="([^"]+)"`)
var richPortPattern = regexp.MustCompile(`port port="([^"]+)" protocol="([^"]+)"`)

func parseFirewalldRichRule(number int, raw string) FirewallRule {
	rule := FirewallRule{Number: number, Action: "allow", Port: "", Protocol: "tcp", From: "", Raw: raw}
	if strings.Contains(raw, "reject") || strings.Contains(raw, "drop") {
		rule.Action = "deny"
	}
	if match := richSourcePattern.FindStringSubmatch(raw); match != nil {
		rule.From = match[1]
	}
	if match := richPortPattern.FindStringSubmatch(raw); match != nil {
		rule.Port = match[1]
		rule.Protocol = match[2]
	}
	return rule
}

func validateFirewallRule(input FirewallRuleInput) error {
	if input.Action != "allow" && input.Action != "deny" {
		return apperr.New("invalid_params", "规则动作无效")
	}
	if !portPattern.MatchString(input.Port) {
		return apperr.New("invalid_params", "端口格式无效")
	}
	if input.Protocol != "tcp" && input.Protocol != "udp" {
		return apperr.New("invalid_params", "协议仅支持 tcp 或 udp")
	}
	for _, part := range strings.Split(input.Port, ":") {
		n, err := strconv.Atoi(part)
		if err != nil || n < 1 || n > 65535 {
			return apperr.New("invalid_params", "端口必须在 1-65535 之间")
		}
	}
	return nil
}

func (m *Manager) FirewallAddRule(input FirewallRuleInput) (FirewallStatus, error) {
	if err := validateFirewallRule(input); err != nil {
		return FirewallStatus{}, err
	}
	backend := m.firewallBackend()
	switch backend {
	case "none":
		return FirewallStatus{}, apperr.New("firewall_unavailable", "节点未安装 ufw 或 firewalld")
	case "ufw":
		args := []string{input.Action}
		if strings.TrimSpace(input.From) != "" {
			args = append(args, "from", strings.TrimSpace(input.From), "to", "any", "port", input.Port, "proto", input.Protocol)
		} else {
			args = append(args, input.Port+"/"+input.Protocol)
		}
		if _, err := m.commandOutput("ufw", args...); err != nil {
			return FirewallStatus{}, err
		}
	default:
		spec, err := firewalldSpec(input)
		if err != nil {
			return FirewallStatus{}, err
		}
		if _, err := m.commandOutput("firewall-cmd", "--permanent", spec); err != nil {
			return FirewallStatus{}, err
		}
		if _, err := m.commandOutput("firewall-cmd", "--reload"); err != nil {
			return FirewallStatus{}, err
		}
	}
	return m.FirewallStatus()
}

func firewalldSpec(input FirewallRuleInput) (string, error) {
	from := strings.TrimSpace(input.From)
	action := "accept"
	if input.Action == "deny" {
		action = "reject"
	}
	if from != "" {
		return `--add-rich-rule=rule family="ipv4" source address="` + from + `" port port="` + input.Port + `" protocol="` + input.Protocol + `" ` + action, nil
	}
	if input.Action == "deny" {
		return `--add-rich-rule=rule family="ipv4" port port="` + input.Port + `" protocol="` + input.Protocol + `" reject`, nil
	}
	return "--add-port=" + input.Port + "/" + input.Protocol, nil
}

func (m *Manager) FirewallDeleteRule(number int) (FirewallStatus, error) {
	status, err := m.FirewallStatus()
	if err != nil {
		return FirewallStatus{}, err
	}
	var target *FirewallRule
	for i := range status.Rules {
		if status.Rules[i].Number == number {
			target = &status.Rules[i]
			break
		}
	}
	if target == nil {
		return FirewallStatus{}, apperr.New("not_found", "防火墙规则不存在")
	}
	switch status.Backend {
	case "none":
		return FirewallStatus{}, apperr.New("firewall_unavailable", "节点未安装 ufw 或 firewalld")
	case "ufw":
		if _, err := m.commandOutput("ufw", "--force", "delete", strconv.Itoa(number)); err != nil {
			return FirewallStatus{}, err
		}
	default:
		spec := ""
		if target.From != "" && target.From != "Anywhere" {
			action := "accept"
			if target.Action == "deny" {
				action = "reject"
			}
			spec = `--remove-rich-rule=rule family="ipv4" source address="` + target.From + `" port port="` + target.Port + `" protocol="` + target.Protocol + `" ` + action
		} else if target.Action == "deny" {
			spec = `--remove-rich-rule=rule family="ipv4" port port="` + target.Port + `" protocol="` + target.Protocol + `" reject`
		} else {
			spec = "--remove-port=" + target.Port + "/" + target.Protocol
		}
		if _, err := m.commandOutput("firewall-cmd", "--permanent", spec); err != nil {
			return FirewallStatus{}, err
		}
		if _, err := m.commandOutput("firewall-cmd", "--reload"); err != nil {
			return FirewallStatus{}, err
		}
	}
	return m.FirewallStatus()
}

func (m *Manager) FirewallSetEnabled(enabled bool) (FirewallStatus, error) {
	backend := m.firewallBackend()
	switch backend {
	case "none":
		return FirewallStatus{}, apperr.New("firewall_unavailable", "节点未安装 ufw 或 firewalld")
	case "ufw":
		args := []string{"--force", "enable"}
		if !enabled {
			args = []string{"--force", "disable"}
		}
		if _, err := m.commandOutput("ufw", args...); err != nil {
			return FirewallStatus{}, err
		}
	default:
		args := []string{"enable", "--now", "firewalld"}
		if !enabled {
			args = []string{"disable", "--now", "firewalld"}
		}
		if _, err := m.commandOutput("systemctl", args...); err != nil {
			return FirewallStatus{}, err
		}
	}
	return m.FirewallStatus()
}

func (m *Manager) FirewallReload() (FirewallStatus, error) {
	switch m.firewallBackend() {
	case "none":
		return FirewallStatus{}, apperr.New("firewall_unavailable", "节点未安装 ufw 或 firewalld")
	case "ufw":
		if _, err := m.commandOutput("ufw", "reload"); err != nil {
			return FirewallStatus{}, err
		}
	default:
		if _, err := m.commandOutput("firewall-cmd", "--reload"); err != nil {
			return FirewallStatus{}, err
		}
	}
	return m.FirewallStatus()
}
