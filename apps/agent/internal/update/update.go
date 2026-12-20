package update

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

var sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

const maxBinaryBytes = 300 * 1024 * 1024

type Request struct {
	URL     string `json:"url"`
	SHA256  string `json:"sha256"`
	Version string `json:"version"`
}

type Result struct {
	OK              bool   `json:"ok"`
	PreviousVersion string `json:"previousVersion"`
	Version         string `json:"version"`
}

type Manager struct {
	version    string
	executable func() (string, error)
	exit       func()
	client     *http.Client
}

func NewManager(version string) *Manager {
	return &Manager{
		version:    version,
		executable: os.Executable,
		exit: func() {
			_ = syscall.Kill(os.Getpid(), syscall.SIGTERM)
		},
		client: &http.Client{Timeout: 5 * time.Minute},
	}
}

func (m *Manager) SetRestart(executable func() (string, error), exit func()) {
	if executable != nil {
		m.executable = executable
	}
	if exit != nil {
		m.exit = exit
	}
}

func (m *Manager) Update(req Request) (Result, error) {
	parsed, err := url.Parse(strings.TrimSpace(req.URL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return Result{}, apperr.New("invalid_params", "更新地址必须是有效的 http(s) URL")
	}
	checksum := strings.ToLower(strings.TrimSpace(req.SHA256))
	if !sha256Pattern.MatchString(checksum) {
		return Result{}, apperr.New("invalid_params", "更新包校验值无效")
	}
	exePath, err := m.executable()
	if err != nil {
		return Result{}, apperr.New("update_failed", "无法定位当前可执行文件")
	}
	resolved, err := filepath.EvalSymlinks(exePath)
	if err == nil && resolved != "" {
		exePath = resolved
	}
	resp, err := m.client.Get(parsed.String())
	if err != nil {
		return Result{}, apperr.New("update_failed", "下载更新包失败: "+err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Result{}, apperr.New("update_failed", "下载更新包失败: HTTP "+resp.Status)
	}
	tmp, err := os.CreateTemp(filepath.Dir(exePath), ".xekipanel-update-*")
	if err != nil {
		return Result{}, apperr.New("update_failed", "无法创建更新临时文件: "+err.Error())
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(resp.Body, maxBinaryBytes+1))
	if copyErr != nil {
		cleanup()
		return Result{}, apperr.New("update_failed", "下载更新包失败: "+copyErr.Error())
	}
	if written > maxBinaryBytes {
		cleanup()
		return Result{}, apperr.New("update_failed", "更新包超过大小限制")
	}
	actual := hex.EncodeToString(hasher.Sum(nil))
	if actual != checksum {
		cleanup()
		return Result{}, apperr.New("checksum_mismatch", "更新包 SHA256 校验失败")
	}
	if err := tmp.Chmod(0o755); err != nil {
		cleanup()
		return Result{}, apperr.New("update_failed", "无法设置更新包权限")
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return Result{}, apperr.New("update_failed", "写入更新包失败")
	}
	if err := os.Rename(tmpName, exePath); err != nil {
		_ = os.Remove(tmpName)
		return Result{}, apperr.New("update_failed", "替换可执行文件失败: "+err.Error())
	}
	version := strings.TrimSpace(req.Version)
	if version == "" {
		version = m.version
	}
	go func() {
		time.Sleep(600 * time.Millisecond)
		m.exit()
	}()
	return Result{OK: true, PreviousVersion: m.version, Version: version}, nil
}
