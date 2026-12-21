package services

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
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

func (f *fakeRunner) hasCall(want ...string) bool {
	for _, call := range f.calls {
		if len(call) != len(want) {
			continue
		}
		match := true
		for i := range want {
			if call[i] != want[i] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

type fakeOpenRC struct {
	started    map[string]bool
	failAddFor map[string]bool
}

func (f *fakeOpenRC) handler(name string, args []string) (string, error) {
	joined := strings.Join(args, " ")
	switch name {
	case "rc-service":
		if len(args) == 1 && args[0] == "--list" {
			return "nginx\nsshd\nxekipanel-agent\n", nil
		}
		if len(args) == 2 && args[1] == "status" {
			if f.started[args[0]] {
				return " * status: started\n", nil
			}
			return " * status: stopped\n", errors.New("exit status 3")
		}
		return "ok", nil
	case "rc-update":
		if joined == "show -v" {
			return "sysinit: | udev\nboot: | bootmisc\ndefault: | nginx sshd xekipanel-agent xekipanel-worker\nnonetwork: | nginx\nsingle:\nshutdown: |\n", nil
		}
		if len(args) == 3 && args[0] == "add" && f.failAddFor[args[2]] {
			return " * ERROR: cannot add\n", errors.New("exit status 1")
		}
		return "ok", nil
	}
	return "ok", nil
}

func newTestManager(t *testing.T, runner *fakeRunner, supervise bool) *Manager {
	t.Helper()
	dataDir := t.TempDir()
	initDir := filepath.Join(dataDir, "init.d")
	if err := os.MkdirAll(initDir, 0o755); err != nil {
		t.Fatal(err)
	}
	bins := map[string]bool{"rc-service": true, "rc-update": true, "rc-status": true}
	if supervise {
		bins["supervise-daemon"] = true
	}
	m := NewManager(config.ServicesConfig{Enabled: true, CommandTimeoutSecs: 5}, dataDir, slog.New(slog.NewTextHandler(io.Discard, nil)))
	m.initDir = initDir
	m.runCmd = runner.run
	m.lookPath = func(file string) (string, error) {
		if bins[file] {
			return "/sbin/" + file, nil
		}
		return "", errors.New("not found")
	}
	m.isOpenRC = func() bool { return true }
	m.userExists = func(username string) bool { return username == "root" || username == "nobody" }
	return m
}

func writeExecutable(t *testing.T, dir, name string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexec true\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func sampleDefinition(command string) Definition {
	return Definition{
		Name:                "worker",
		Description:         "test worker",
		Command:             command,
		Args:                []string{"--flag", "a b"},
		WorkingDirectory:    "",
		User:                "root",
		Environment:         map[string]string{"APP_ENV": "prod"},
		AutoRestart:         true,
		RestartDelaySeconds: 3,
	}
}

func TestParseRunlevelsShowFormats(t *testing.T) {
	colon := parseRunlevelsShow("default: | nginx sshd\nboot: udev\nsingle:\n")
	if got := colon["nginx"]; len(got) != 1 || got[0] != "default" {
		t.Fatalf("colon format nginx levels = %v", got)
	}
	if got := colon["udev"]; len(got) != 1 || got[0] != "boot" {
		t.Fatalf("colon format udev levels = %v", got)
	}
	pipe := parseRunlevelsShow("nginx | default boot\nsshd | default\n")
	if got := pipe["nginx"]; len(got) != 2 {
		t.Fatalf("pipe format nginx levels = %v", got)
	}
	leftLevel := parseRunlevelsShow("default: | nginx\n")
	if got := leftLevel["nginx"]; len(got) != 1 || got[0] != "default" {
		t.Fatalf("left level format = %v", got)
	}
}

func TestParseRcStatusServiceList(t *testing.T) {
	out := "Runlevel: default\n nginx [ started ]\n sshd [ stopped ]\n xekipanel-worker [ crashed ]\n"
	statuses := map[string]string{}
	for _, line := range strings.Split(out, "\n") {
		match := rcStatusLinePattern.FindStringSubmatch(strings.TrimSpace(line))
		if match == nil {
			continue
		}
		statuses[match[1]] = normalizeStatusToken(match[2])
	}
	if statuses["nginx"] != "started" || statuses["sshd"] != "stopped" || statuses["xekipanel-worker"] != "crashed" {
		t.Fatalf("unexpected statuses: %+v", statuses)
	}
	if normalizeStatusOutput(" * status: unsupervised\n") != "crashed" {
		t.Fatalf("unsupervised should map to crashed")
	}
}

func TestListUsesBatchStatuses(t *testing.T) {
	runner := &fakeRunner{}
	runner.handler = func(name string, args []string) (string, error) {
		switch name {
		case "rc-service":
			if len(args) == 1 && args[0] == "--list" {
				return "nginx\nsshd\n", nil
			}
			return " * status: stopped\n", errors.New("exit status 3")
		case "rc-update":
			return "nginx | default\nsshd | boot default\n", nil
		case "rc-status":
			return "Runlevel: default\n nginx [ started ]\n sshd [ crashed ]\n", nil
		}
		return "", nil
	}
	m := newTestManager(t, runner, true)
	overview, err := m.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	byName := map[string]string{}
	for _, item := range overview.Services {
		byName[item.Name] = item.Status
	}
	if byName["nginx"] != "started" || byName["sshd"] != "crashed" {
		t.Fatalf("batch statuses not applied: %+v", byName)
	}
	for _, call := range runner.calls {
		if len(call) == 3 && call[0] == "rc-service" && call[2] == "status" {
			t.Fatalf("unexpected per-service status fallback when rc-status covered all services: %v", call)
		}
	}
}

func TestBackendUnavailable(t *testing.T) {
	runner := &fakeRunner{}
	m := newTestManager(t, runner, false)
	m.lookPath = func(file string) (string, error) { return "", errors.New("missing") }
	overview, err := m.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if overview.Available || overview.Backend != BackendNone || !strings.Contains(overview.Reason, "rc-service") {
		t.Fatalf("unexpected overview: %+v", overview)
	}
	if _, err := m.Action("nginx", "start"); err == nil {
		t.Fatalf("expected backend error")
	} else if appErr, ok := apperr.From(err); !ok || appErr.Code != "backend_unavailable" {
		t.Fatalf("expected backend_unavailable, got %v", err)
	}
}

func TestListMergesCustomServices(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{"nginx": true}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)

	dir := m.serviceDir("worker")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(sampleDefinition("/bin/true"))
	if err := os.WriteFile(m.definitionPath("worker"), data, 0o600); err != nil {
		t.Fatal(err)
	}

	overview, err := m.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if !overview.Available || overview.Backend != BackendOpenRC || !overview.SuperviseDaemon {
		t.Fatalf("unexpected overview: %+v", overview)
	}
	var worker *ServiceItem
	for i := range overview.Services {
		if overview.Services[i].Name == "xekipanel-worker" {
			worker = &overview.Services[i]
		}
	}
	if worker == nil || worker.Source != "custom" || worker.CustomName == nil || *worker.CustomName != "worker" {
		t.Fatalf("custom service missing or wrong: %+v (all: %+v)", worker, overview.Services)
	}
	if len(worker.Runlevels) != 1 || worker.Runlevels[0] != "default" {
		t.Fatalf("worker runlevels = %v", worker.Runlevels)
	}
}

func TestActionGuardsAndExecution(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)

	if _, err := m.Action("xekipanel-agent", "stop"); err == nil {
		t.Fatalf("self service must be rejected")
	} else if appErr, ok := apperr.From(err); !ok || appErr.Code != "permission_denied" {
		t.Fatalf("expected permission_denied, got %v", err)
	}
	if _, err := m.Action("../etc/passwd", "start"); err == nil {
		t.Fatalf("path traversal name must be rejected")
	}
	if _, err := m.Action("nginx", "zap"); err == nil {
		t.Fatalf("unknown action must be rejected")
	}
	result, err := m.Action("nginx", "restart")
	if err != nil || !result.OK {
		t.Fatalf("Action: %v %+v", err, result)
	}
	if !runner.hasCall("rc-service", "nginx", "restart") {
		t.Fatalf("expected rc-service restart call, got %v", runner.calls)
	}
}

func TestSetRunlevelsDiffAndRollback(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}, failAddFor: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)

	if _, err := m.SetRunlevels("nginx", []string{"boot"}); err != nil {
		t.Fatalf("SetRunlevels: %v (calls %v)", err, runner.calls)
	}
	if !runner.hasCall("rc-update", "add", "nginx", "boot") {
		t.Fatalf("expected add boot, calls %v", runner.calls)
	}
	if !runner.hasCall("rc-update", "delete", "nginx", "default") {
		t.Fatalf("expected delete default, calls %v", runner.calls)
	}

	runner2 := &fakeRunner{}
	fake2 := &fakeOpenRC{started: map[string]bool{}, failAddFor: map[string]bool{"single": true}}
	runner2.handler = fake2.handler
	m2 := newTestManager(t, runner2, true)
	if _, err := m2.SetRunlevels("nginx", []string{"boot", "single"}); err == nil {
		t.Fatalf("expected add failure")
	}
	if !runner2.hasCall("rc-update", "delete", "nginx", "boot") {
		t.Fatalf("expected rollback delete boot, calls %v", runner2.calls)
	}
}

func TestCreateCustomService(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)
	command := writeExecutable(t, t.TempDir(), "app")

	result, err := m.CreateCustom(sampleDefinition(command))
	if err != nil {
		t.Fatalf("CreateCustom: %v", err)
	}
	if result.ServiceName != "xekipanel-worker" {
		t.Fatalf("service name = %q", result.ServiceName)
	}
	if !runner.hasCall("rc-update", "add", "xekipanel-worker", "default") || !runner.hasCall("rc-service", "xekipanel-worker", "start") {
		t.Fatalf("expected enable+start calls, got %v", runner.calls)
	}
	info, err := os.Stat(m.definitionPath("worker"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("definition perm = %o, want 600", info.Mode().Perm())
	}
	runData, _ := os.ReadFile(m.runPath("worker"))
	if !strings.Contains(string(runData), "exec '"+command+"' '--flag' 'a b'") {
		t.Fatalf("run script unexpected: %s", runData)
	}
	if !strings.Contains(string(runData), "export APP_ENV='prod'") {
		t.Fatalf("run script missing env: %s", runData)
	}
	initData, _ := os.ReadFile(m.initPath("xekipanel-worker"))
	for _, want := range []string{"#!/sbin/openrc-run", managedMarker + "worker", `supervisor="supervise-daemon"`, "respawn_delay=3"} {
		if !strings.Contains(string(initData), want) {
			t.Fatalf("init script missing %q:\n%s", want, initData)
		}
	}
	if _, err := exec.LookPath("sh"); err == nil {
		for _, script := range []string{m.runPath("worker"), m.initPath("xekipanel-worker")} {
			cmd := exec.Command("sh", "-n", script)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("sh -n %s: %v\n%s", script, err, out)
			}
		}
	}
	if _, err := m.CreateCustom(sampleDefinition(command)); err == nil {
		t.Fatalf("duplicate create must fail")
	} else if appErr, ok := apperr.From(err); !ok || appErr.Code != "already_exists" {
		t.Fatalf("expected already_exists, got %v", err)
	}
}

func TestCreateCustomRollsBackWhenStartFails(t *testing.T) {
	runner := &fakeRunner{}
	runner.handler = func(name string, args []string) (string, error) {
		if name == "rc-service" && len(args) == 2 && args[1] == "start" {
			return " * ERROR: failed to start\n", errors.New("exit status 1")
		}
		return "ok", nil
	}
	m := newTestManager(t, runner, true)
	command := writeExecutable(t, t.TempDir(), "app")

	if _, err := m.CreateCustom(sampleDefinition(command)); err == nil {
		t.Fatalf("expected start failure")
	}
	if fileExists(m.initPath("xekipanel-worker")) || fileExists(m.serviceDir("worker")) {
		t.Fatalf("failed create must clean up generated files")
	}
	if !runner.hasCall("rc-update", "delete", "xekipanel-worker", "default") {
		t.Fatalf("failed create must remove default runlevel, calls %v", runner.calls)
	}
}

func TestCreateCustomValidation(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	command := writeExecutable(t, t.TempDir(), "app")

	m := newTestManager(t, runner, true)
	bad := sampleDefinition(command)
	bad.Command = "relative/app"
	if _, err := m.CreateCustom(bad); err == nil {
		t.Fatalf("relative command must fail")
	}
	reserved := sampleDefinition(command)
	reserved.Name = "agent"
	if _, err := m.CreateCustom(reserved); err == nil {
		t.Fatalf("reserved name must fail")
	}
	noSupervise := newTestManager(t, runner, false)
	noSupeDef := sampleDefinition(command)
	if _, err := noSupervise.CreateCustom(noSupeDef); err == nil {
		t.Fatalf("autoRestart without supervise-daemon must fail")
	} else if appErr, ok := apperr.From(err); !ok || appErr.Code != "supervise_unavailable" {
		t.Fatalf("expected supervise_unavailable, got %v", err)
	}

	conflict := newTestManager(t, runner, true)
	if err := os.WriteFile(conflict.initPath("xekipanel-worker"), []byte("#!/sbin/openrc-run\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := conflict.CreateCustom(sampleDefinition(command)); err == nil {
		t.Fatalf("init name conflict must fail")
	}
}

func TestUpdateAndDeleteCustomService(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)
	command := writeExecutable(t, t.TempDir(), "app")

	if _, err := m.CreateCustom(sampleDefinition(command)); err != nil {
		t.Fatalf("create: %v", err)
	}
	fake.started["xekipanel-worker"] = true

	updated := sampleDefinition(command)
	updated.Description = "updated worker"
	updated.Args = []string{"--new"}
	if _, err := m.UpdateCustom("worker", updated); err != nil {
		t.Fatalf("update: %v", err)
	}
	if !runner.hasCall("rc-service", "xekipanel-worker", "restart") {
		t.Fatalf("expected restart after update, calls %v", runner.calls)
	}
	runData, _ := os.ReadFile(m.runPath("worker"))
	if !strings.Contains(string(runData), "'--new'") {
		t.Fatalf("run script not updated: %s", runData)
	}

	if err := m.DeleteCustom("worker"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if !runner.hasCall("rc-service", "xekipanel-worker", "stop") {
		t.Fatalf("expected stop before delete, calls %v", runner.calls)
	}
	if !runner.hasCall("rc-update", "delete", "xekipanel-worker", "default") {
		t.Fatalf("expected runlevel delete, calls %v", runner.calls)
	}
	if fileExists(m.initPath("xekipanel-worker")) || fileExists(m.serviceDir("worker")) {
		t.Fatalf("delete left files behind")
	}
	if err := m.DeleteCustom("worker"); err == nil {
		t.Fatalf("second delete must fail")
	}
}

func TestRepairAndDeleteWhenInitScriptMissing(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)
	command := writeExecutable(t, t.TempDir(), "app")
	if _, err := m.CreateCustom(sampleDefinition(command)); err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := os.Remove(m.initPath("xekipanel-worker")); err != nil {
		t.Fatal(err)
	}
	updated := sampleDefinition(command)
	updated.Description = "repaired"
	if _, err := m.UpdateCustom("worker", updated); err != nil {
		t.Fatalf("update should regenerate missing init script: %v", err)
	}
	if !fileExists(m.initPath("xekipanel-worker")) {
		t.Fatalf("init script not regenerated")
	}
	if err := os.Remove(m.initPath("xekipanel-worker")); err != nil {
		t.Fatal(err)
	}
	if err := m.DeleteCustom("worker"); err != nil {
		t.Fatalf("delete should clean up definition even when init script is missing: %v", err)
	}
	if fileExists(m.serviceDir("worker")) {
		t.Fatalf("definition directory left behind")
	}
}

func TestDeleteRefusesUnmanagedScript(t *testing.T) {
	runner := &fakeRunner{}
	fake := &fakeOpenRC{started: map[string]bool{}}
	runner.handler = fake.handler
	m := newTestManager(t, runner, true)

	dir := m.serviceDir("worker")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(sampleDefinition("/bin/true"))
	if err := os.WriteFile(m.definitionPath("worker"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.initPath("xekipanel-worker"), []byte("#!/sbin/openrc-run\n# hand written\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	err := m.DeleteCustom("worker")
	if err == nil {
		t.Fatalf("unmanaged script must be protected")
	}
	if appErr, ok := apperr.From(err); !ok || appErr.Code != "not_managed" {
		t.Fatalf("expected not_managed, got %v", err)
	}
	if !fileExists(m.initPath("xekipanel-worker")) {
		t.Fatalf("unmanaged script must remain")
	}
}

func TestCustomLogsTail(t *testing.T) {
	runner := &fakeRunner{}
	m := newTestManager(t, runner, true)
	dir := m.serviceDir("worker")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(sampleDefinition("/bin/true"))
	if err := os.WriteFile(m.definitionPath("worker"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.logPath("worker"), []byte("one\ntwo\nthree\nfour\nfive\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	logs, err := m.CustomLogs("worker", 2)
	if err != nil {
		t.Fatalf("CustomLogs: %v", err)
	}
	if logs.Content != "four\nfive\n" || !logs.Truncated {
		t.Fatalf("unexpected logs: %+v", logs)
	}
	if logs.SizeBytes != int64(len("one\ntwo\nthree\nfour\nfive\n")) {
		t.Fatalf("size = %d", logs.SizeBytes)
	}
}
