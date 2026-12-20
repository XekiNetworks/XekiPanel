package pty

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"

	"github.com/creack/pty"
)

var (
	ErrTooManySessions = errors.New("too many pty sessions")
	ErrSessionExists   = errors.New("pty session already exists")
	ErrSessionNotFound = errors.New("pty session not found")
)

type DataHandler func(sessionID string, data []byte)
type ExitHandler func(sessionID string, exitCode int, signal string)

type session struct {
	id        string
	cmd       *exec.Cmd
	ptmx      *os.File
	closeOnce sync.Once
}

type Manager struct {
	mu          sync.Mutex
	sessions    map[string]*session
	shell       string
	maxSessions int
	onData      DataHandler
	onExit      ExitHandler
}

func NewManager(shell string, maxSessions int, onData DataHandler, onExit ExitHandler) *Manager {
	return &Manager{
		sessions:    make(map[string]*session),
		shell:       shell,
		maxSessions: maxSessions,
		onData:      onData,
		onExit:      onExit,
	}
}

func (m *Manager) Open(id string, cols, rows uint16) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, exists := m.sessions[id]; exists {
		return ErrSessionExists
	}
	if len(m.sessions) >= m.maxSessions {
		return ErrTooManySessions
	}
	if _, err := exec.LookPath(m.shell); err != nil {
		return fmt.Errorf("shell unavailable: %w", err)
	}

	cmd := exec.Command(m.shell)
	env := os.Environ()
	env = append(env, "TERM=xterm-256color", "COLORTERM=truecolor")
	if os.Getenv("LANG") == "" {
		env = append(env, "LANG=C.UTF-8")
	}
	cmd.Env = env

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return fmt.Errorf("start pty: %w", err)
	}
	s := &session{id: id, cmd: cmd, ptmx: ptmx}
	m.sessions[id] = s
	go m.pump(s)
	return nil
}

func (m *Manager) pump(s *session) {
	buf := make([]byte, 32*1024)
	for {
		n, err := s.ptmx.Read(buf)
		if n > 0 && m.onData != nil {
			m.onData(s.id, buf[:n])
		}
		if err != nil {
			break
		}
	}
	exitCode, signal := waitExit(s.cmd)
	m.mu.Lock()
	if current, ok := m.sessions[s.id]; ok && current == s {
		delete(m.sessions, s.id)
	}
	m.mu.Unlock()
	if m.onExit != nil {
		m.onExit(s.id, exitCode, signal)
	}
}

func waitExit(cmd *exec.Cmd) (int, string) {
	err := cmd.Wait()
	if err == nil {
		return 0, ""
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if status, ok := exitErr.Sys().(syscall.WaitStatus); ok {
			if status.Signaled() {
				sig := status.Signal()
				return 128 + int(sig), sig.String()
			}
			if code := status.ExitStatus(); code >= 0 {
				return code, ""
			}
		}
	}
	return 1, ""
}

func (m *Manager) Write(id string, data []byte) error {
	m.mu.Lock()
	s, ok := m.sessions[id]
	m.mu.Unlock()
	if !ok {
		return ErrSessionNotFound
	}
	_, err := s.ptmx.Write(data)
	return err
}

func (m *Manager) Resize(id string, cols, rows uint16) error {
	m.mu.Lock()
	s, ok := m.sessions[id]
	m.mu.Unlock()
	if !ok {
		return ErrSessionNotFound
	}
	return pty.Setsize(s.ptmx, &pty.Winsize{Cols: cols, Rows: rows})
}

func (m *Manager) Close(id string) {
	m.mu.Lock()
	s, ok := m.sessions[id]
	if ok {
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	if ok {
		terminate(s)
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	all := make([]*session, 0, len(m.sessions))
	for id, s := range m.sessions {
		all = append(all, s)
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	for _, s := range all {
		terminate(s)
	}
}

func terminate(s *session) {
	s.closeOnce.Do(func() {
		if s.cmd.Process != nil {
			// pty.StartWithSize creates a new session, so the child pid is also its process group id.
			_ = syscall.Kill(-s.cmd.Process.Pid, syscall.SIGHUP)
		}
		_ = s.ptmx.Close()
	})
}
