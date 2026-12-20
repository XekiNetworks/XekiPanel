package tasks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

const defaultMaxOutput = 2 * 1024 * 1024

type Result struct {
	ExitCode  int    `json:"exitCode"`
	TimedOut  bool   `json:"timedOut"`
	Duration  int64  `json:"durationMs"`
	Output    string `json:"output"`
	Truncated bool   `json:"truncated"`
}

type Runner struct {
	maxOutput int
}

func NewRunner(maxOutput int) *Runner {
	if maxOutput <= 0 {
		maxOutput = defaultMaxOutput
	}
	return &Runner{maxOutput: maxOutput}
}

type limitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.limit - b.buf.Len()
	if remaining > 0 {
		if len(p) > remaining {
			b.buf.Write(p[:remaining])
			b.truncated = true
		} else {
			b.buf.Write(p)
		}
	} else if len(p) > 0 {
		b.truncated = true
	}
	// Always report the full length so child processes never block on a full pipe.
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *limitedBuffer) Truncated() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.truncated
}

func (r *Runner) Run(kind, script, targetURL string, timeoutSeconds int) (Result, error) {
	if timeoutSeconds < 1 || timeoutSeconds > 3600 {
		return Result{}, apperr.New("invalid_params", "超时时间必须在 1–3600 秒之间")
	}
	timeout := time.Duration(timeoutSeconds) * time.Second
	switch kind {
	case "shell":
		if strings.TrimSpace(script) == "" {
			return Result{}, apperr.New("invalid_params", "Shell 脚本不能为空")
		}
		if len(script) > 64*1024 {
			return Result{}, apperr.New("invalid_params", "Shell 脚本过长")
		}
		return r.runShell(script, timeout), nil
	case "url":
		return r.runURL(targetURL, timeout)
	default:
		return Result{}, apperr.New("invalid_params", "不支持的任务类型")
	}
}

func (r *Runner) runShell(script string, timeout time.Duration) Result {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/bin/bash", "-c", script)
	// Own process group lets timeout kill the whole pipeline rather than only bash.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 2 * time.Second
	output := &limitedBuffer{limit: r.maxOutput}
	cmd.Stdout = output
	cmd.Stderr = output

	started := time.Now()
	err := cmd.Run()
	duration := time.Since(started).Milliseconds()
	timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
	exitCode := 0
	if err != nil {
		if timedOut {
			exitCode = 124
		} else {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				exitCode = exitErr.ExitCode()
				if exitCode < 0 {
					exitCode = 1
				}
			} else {
				exitCode = 1
				if output.String() == "" {
					_, _ = fmt.Fprintf(output, "执行失败: %v\n", err)
				}
			}
		}
	}
	text := output.String()
	if timedOut {
		text += fmt.Sprintf("\n[xekipanel] 任务超时（%s），已终止进程组\n", timeout)
	}
	if output.Truncated() {
		text += fmt.Sprintf("\n[xekipanel] 输出超过 %d 字节，已截断\n", r.maxOutput)
	}
	return Result{
		ExitCode:  exitCode,
		TimedOut:  timedOut,
		Duration:  duration,
		Output:    text,
		Truncated: output.Truncated(),
	}
}

func (r *Runner) runURL(rawURL string, timeout time.Duration) (Result, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return Result{}, apperr.New("invalid_params", "URL 必须是 http:// 或 https:// 地址")
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	client := &http.Client{
		Timeout: timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return Result{}, apperr.New("invalid_params", "URL 无效")
	}
	req.Header.Set("User-Agent", "XekiPanel-Agent/0.1 (+url-probe)")
	req.Header.Set("Accept", "*/*")

	started := time.Now()
	resp, err := client.Do(req)
	duration := time.Since(started)
	if err != nil {
		timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
		if !timedOut {
			var netErr net.Error
			timedOut = errors.As(err, &netErr) && netErr.Timeout()
		}
		exitCode := 1
		if timedOut {
			exitCode = 124
		}
		var b strings.Builder
		fmt.Fprintf(&b, "URL: %s\n", parsed.String())
		if timedOut {
			fmt.Fprintf(&b, "结论: 请求超时（%s）\n", timeout)
			fmt.Fprintf(&b, "错误: %v\n", err)
		} else {
			fmt.Fprintf(&b, "结论: 请求失败\n错误: %v\n", err)
		}
		return Result{
			ExitCode: exitCode,
			TimedOut: timedOut,
			Duration: duration.Milliseconds(),
			Output:   b.String(),
		}, nil
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	success := resp.StatusCode >= 200 && resp.StatusCode < 400
	exitCode := 0
	if !success {
		exitCode = 1
	}
	var b strings.Builder
	fmt.Fprintf(&b, "URL: %s\n", parsed.String())
	fmt.Fprintf(&b, "状态码: %d %s\n", resp.StatusCode, http.StatusText(resp.StatusCode))
	fmt.Fprintf(&b, "耗时: %dms\n", duration.Milliseconds())
	for _, header := range []string{"Content-Type", "Server"} {
		if value := resp.Header.Get(header); value != "" {
			fmt.Fprintf(&b, "%s: %s\n", header, value)
		}
	}
	excerpt := strings.TrimSpace(strings.ReplaceAll(string(body), "\x00", ""))
	if excerpt != "" {
		if len(excerpt) > 300 {
			excerpt = excerpt[:300] + "…"
		}
		fmt.Fprintf(&b, "响应片段: %s\n", excerpt)
	}
	if success {
		b.WriteString("结论: 可用\n")
	} else {
		b.WriteString("结论: 不可用\n")
	}
	return Result{
		ExitCode: exitCode,
		Duration: time.Since(started).Milliseconds(),
		Output:   b.String(),
	}, nil
}
