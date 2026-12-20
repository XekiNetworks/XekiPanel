package docker

import (
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"

	"github.com/xekipanel/xekipanel/agent/internal/config"
)

func TestPureHelpers(t *testing.T) {
	if got := containerName(container.Summary{Names: []string{"/web"}}); got != "web" {
		t.Fatalf("containerName = %q", got)
	}
	if got := containerName(container.Summary{ID: "0123456789abcdef"}); got != "0123456789ab" {
		t.Fatalf("containerName id fallback = %q", got)
	}
	if clampFloat(-1, 0, 100) != 0 || clampFloat(120, 0, 100) != 100 || clampFloat(42, 0, 100) != 42 {
		t.Fatalf("clampFloat failed")
	}
	if err := validComposeName("my-project_1"); err != nil {
		t.Fatalf("validComposeName rejected valid name: %v", err)
	}
	for _, invalid := range []string{"", "Upper", "../evil", "a b", "-lead", strings.Repeat("a", 64)} {
		if err := validComposeName(invalid); err == nil {
			t.Errorf("validComposeName(%q) should fail", invalid)
		}
	}
	if got := lastOutput("abcdefghij", 4); got != "…ghij" {
		t.Fatalf("lastOutput = %q", got)
	}
	buf := &cappedOutput{limit: 5}
	n, _ := buf.Write([]byte("hello world"))
	if n != 11 || buf.String() != "hello" || !buf.truncated {
		t.Fatalf("cappedOutput unexpected: n=%d value=%q truncated=%v", n, buf.String(), buf.truncated)
	}
}

func TestManagerDisabledReportsUnavailable(t *testing.T) {
	manager := NewManager(config.DockerConfig{Enabled: false}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if _, err := manager.ListContainers(); err == nil || !strings.Contains(err.Error(), "未启用") {
		t.Fatalf("expected disabled manager error, got %v", err)
	}
	manager.Close()
}

func TestDockerLive(t *testing.T) {
	if os.Getenv("XEKIPANEL_TEST_DOCKER") != "1" {
		t.Skip("set XEKIPANEL_TEST_DOCKER=1 to run live Docker integration tests")
	}
	image := os.Getenv("XEKIPANEL_TEST_DOCKER_IMAGE")
	if image == "" {
		image = "node:24-bookworm-slim"
	}
	manager := NewManager(config.DockerConfig{
		Enabled:            true,
		Socket:             "unix:///var/run/docker.sock",
		ComposeDir:         t.TempDir(),
		CommandTimeoutSecs: 90,
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	defer manager.Close()

	if _, err := manager.ListContainers(); err != nil {
		t.Fatalf("ListContainers: %v", err)
	}
	if _, err := manager.ListImages(); err != nil {
		t.Fatalf("ListImages: %v", err)
	}
	if _, err := manager.ListNetworks(); err != nil {
		t.Fatalf("ListNetworks: %v", err)
	}
	if _, err := manager.ListVolumes(); err != nil {
		t.Fatalf("ListVolumes: %v", err)
	}
	if _, err := manager.ListComposeProjects(); err != nil {
		t.Fatalf("ListComposeProjects: %v", err)
	}

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	containerName := "xekipanel-test-" + suffix
	id, err := manager.CreateContainer(ContainerCreateRequest{
		Name:          containerName,
		Image:         image,
		Command:       "sh -c 'echo hello-docker; sleep 60'",
		Env:           []string{"XEKIPANEL_TEST=1"},
		RestartPolicy: "no",
		Labels:        map[string]string{"xekipanel.test": "1"},
	})
	if err != nil {
		t.Fatalf("CreateContainer: %v", err)
	}
	cleanupID := id
	defer func() {
		if cleanupID != "" {
			_ = manager.RemoveContainer(cleanupID, true)
		}
	}()

	// Stats require a prior sample for CPU deltas; second list should have stats populated.
	if _, err := manager.ListContainers(); err != nil {
		t.Fatalf("ListContainers (stats 1): %v", err)
	}
	time.Sleep(150 * time.Millisecond)
	list, err := manager.ListContainers()
	if err != nil {
		t.Fatalf("ListContainers (stats 2): %v", err)
	}
	var found *Container
	for index := range list {
		if list[index].Name == containerName {
			found = &list[index]
			break
		}
	}
	if found == nil || found.State != "running" {
		t.Fatalf("created container not running in list: %+v", list)
	}
	if found.Stats == nil || found.Stats.MemoryLimitBytes <= 0 {
		t.Fatalf("container stats missing: %+v", found.Stats)
	}

	// Log stream should replay existing logs and end when closed.
	var logMu sync.Mutex
	var logText strings.Builder
	logEnded := make(chan string, 1)
	logErr := make(chan string, 1)
	if err := manager.StartLogStream("live_logs", id, 50,
		func(_ string, data []byte) {
			logMu.Lock()
			logText.Write(data)
			logMu.Unlock()
		},
		func(reason string) { logEnded <- reason },
		func(_, message string) { logErr <- message },
	); err != nil {
		t.Fatalf("StartLogStream: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		logMu.Lock()
		contains := strings.Contains(logText.String(), "hello-docker")
		logMu.Unlock()
		if contains {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	logMu.Lock()
	logValue := logText.String()
	logMu.Unlock()
	if !strings.Contains(logValue, "hello-docker") {
		t.Fatalf("log stream did not contain expected output: %q", logValue)
	}
	manager.StopLogStream("live_logs")
	select {
	case <-logEnded:
	case <-time.After(3 * time.Second):
		t.Fatalf("log stream did not end after StopLogStream")
	}

	// Container exec TTY session.
	var execMu sync.Mutex
	var execText strings.Builder
	execExit := make(chan int, 1)
	if err := manager.OpenExecSession("live_exec", id, 100, 30,
		func(data []byte) {
			execMu.Lock()
			execText.Write(data)
			execMu.Unlock()
		},
		func(code int, _ string) { execExit <- code },
	); err != nil {
		t.Fatalf("OpenExecSession: %v", err)
	}
	time.Sleep(300 * time.Millisecond)
	if err := manager.ExecWrite("live_exec", []byte("echo CONTAINER_EXEC_OK; id -un\n")); err != nil {
		t.Fatalf("ExecWrite: %v", err)
	}
	if err := manager.ExecResize("live_exec", 120, 40); err != nil {
		t.Fatalf("ExecResize: %v", err)
	}
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		execMu.Lock()
		contains := strings.Contains(execText.String(), "CONTAINER_EXEC_OK") && strings.Contains(execText.String(), "root")
		execMu.Unlock()
		if contains {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	execMu.Lock()
	execValue := execText.String()
	execMu.Unlock()
	if !strings.Contains(execValue, "CONTAINER_EXEC_OK") || !strings.Contains(execValue, "root") {
		t.Fatalf("exec session output unexpected: %q", execValue)
	}
	if err := manager.ExecWrite("live_exec", []byte("exit\n")); err != nil {
		t.Fatalf("ExecWrite exit: %v", err)
	}
	select {
	case <-execExit:
	case <-time.After(5 * time.Second):
		manager.CloseExec("live_exec")
		t.Fatalf("exec session did not exit")
	}

	// Recreate keeps name/config and replaces the container ID.
	newID, err := manager.RecreateContainer(id)
	if err != nil {
		t.Fatalf("RecreateContainer: %v", err)
	}
	if newID == id {
		t.Fatalf("recreate returned the same container ID")
	}
	cleanupID = newID
	time.Sleep(250 * time.Millisecond)
	recreated, err := manager.ListContainers()
	if err != nil {
		t.Fatalf("ListContainers after recreate: %v", err)
	}
	found = nil
	for index := range recreated {
		if recreated[index].Name == containerName {
			found = &recreated[index]
		}
	}
	if found == nil || found.ID != newID || found.State != "running" {
		t.Fatalf("recreated container not found/running: %+v", found)
	}
	if err := manager.RemoveContainer(newID, true); err != nil {
		t.Fatalf("RemoveContainer: %v", err)
	}
	cleanupID = ""

	// Compose deploy / read / stop / up / down against a panel-managed project.
	project := "xekipanel-p2-test-" + suffix
	composeContent := "services:\n  app:\n    image: " + image + "\n    command: [\"sh\", \"-c\", \"echo compose-ok; sleep 60\"]\n    restart: \"no\"\n"
	defer func() {
		_, _ = manager.DownCompose(project)
	}()
	result, err := manager.DeployCompose(project, composeContent)
	if err != nil {
		t.Fatalf("DeployCompose: %v", err)
	}
	if !result.OK {
		t.Fatalf("DeployCompose returned not ok: %+v", result)
	}
	projects, err := manager.ListComposeProjects()
	if err != nil {
		t.Fatalf("ListComposeProjects after deploy: %v", err)
	}
	foundProject := false
	for _, item := range projects {
		if item.Name == project {
			foundProject = true
			if item.Status != "running" || len(item.Services) != 1 {
				t.Fatalf("unexpected compose project state: %+v", item)
			}
		}
	}
	if !foundProject {
		t.Fatalf("deployed compose project not listed: %+v", projects)
	}
	content, err := manager.ReadComposeFile(project)
	if err != nil || !strings.Contains(content, "compose-ok") {
		t.Fatalf("ReadComposeFile: %q err=%v", content, err)
	}
	if _, err := manager.StopCompose(project); err != nil {
		t.Fatalf("StopCompose: %v", err)
	}
	if _, err := manager.UpCompose(project); err != nil {
		t.Fatalf("UpCompose: %v", err)
	}
	if _, err := manager.DownCompose(project); err != nil {
		t.Fatalf("DownCompose: %v", err)
	}
	time.Sleep(300 * time.Millisecond)
	projects, err = manager.ListComposeProjects()
	if err != nil {
		t.Fatalf("ListComposeProjects after down: %v", err)
	}
	for _, item := range projects {
		if item.Name == project && (item.Status != "stopped" || len(item.Services) != 0) {
			t.Fatalf("compose project still active after down: %+v", item)
		}
	}
}
