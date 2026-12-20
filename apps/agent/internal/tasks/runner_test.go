package tasks

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestShellSuccessAndExitCode(t *testing.T) {
	runner := NewRunner(0)
	result, err := runner.Run("shell", "echo out; echo err >&2; exit 3", "", 10)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if result.ExitCode != 3 || result.TimedOut {
		t.Fatalf("unexpected result: %+v", result)
	}
	if !strings.Contains(result.Output, "out") || !strings.Contains(result.Output, "err") {
		t.Fatalf("missing combined output: %q", result.Output)
	}
	if result.Duration < 0 {
		t.Fatalf("negative duration")
	}
}

func TestShellTimeoutKillsProcessGroup(t *testing.T) {
	runner := NewRunner(0)
	started := time.Now()
	result := runner.runShell("sleep 5 & wait", 150*time.Millisecond)
	if !result.TimedOut || result.ExitCode != 124 {
		t.Fatalf("expected timeout, got %+v", result)
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("timeout took too long: %s", elapsed)
	}
	if !strings.Contains(result.Output, "任务超时") {
		t.Fatalf("timeout marker missing: %q", result.Output)
	}
}

func TestOutputTruncation(t *testing.T) {
	runner := NewRunner(32)
	result, err := runner.Run("shell", "printf 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'", "", 5)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !result.Truncated || result.ExitCode != 0 {
		t.Fatalf("expected truncated success, got %+v", result)
	}
	if !strings.Contains(result.Output, "已截断") {
		t.Fatalf("expected truncation marker in output: %q", result.Output)
	}
}

func TestURLProbe(t *testing.T) {
	okServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusNoContent)
	}))
	defer okServer.Close()
	failServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("boom"))
	}))
	defer failServer.Close()

	runner := NewRunner(0)
	okResult, err := runner.Run("url", "", okServer.URL, 5)
	if err != nil {
		t.Fatalf("url probe: %v", err)
	}
	if okResult.ExitCode != 0 || !strings.Contains(okResult.Output, "状态码: 204") || !strings.Contains(okResult.Output, "可用") {
		t.Fatalf("unexpected probe output: %+v", okResult)
	}
	failResult, err := runner.Run("url", "", failServer.URL, 5)
	if err != nil {
		t.Fatalf("url probe failure: %v", err)
	}
	if failResult.ExitCode != 1 || !strings.Contains(failResult.Output, "状态码: 500") {
		t.Fatalf("unexpected failure probe: %+v", failResult)
	}
	if _, err := runner.Run("url", "", "ftp://example.com", 5); err == nil {
		t.Fatalf("expected invalid URL error")
	}
	if _, err := runner.Run("shell", "", "", 5); err == nil {
		t.Fatalf("expected empty script error")
	}
}
