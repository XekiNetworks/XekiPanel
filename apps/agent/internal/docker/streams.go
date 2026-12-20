package docker

import (
	"context"
	"errors"
	"io"
	"strconv"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/pkg/stdcopy"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type logStreamWriter struct {
	stream string
	onData func(stream string, data []byte)
}

func (w *logStreamWriter) Write(p []byte) (int, error) {
	if len(p) > 0 {
		chunk := make([]byte, len(p))
		copy(chunk, p)
		w.onData(w.stream, chunk)
	}
	return len(p), nil
}

func (m *Manager) StartLogStream(
	streamID, containerID string,
	tail int,
	onData func(stream string, data []byte),
	onEnd func(reason string),
	onError func(code, message string),
) error {
	cli, err := m.client()
	if err != nil {
		return err
	}
	checkCtx, checkCancel := m.quickContext()
	info, err := cli.ContainerInspect(checkCtx, containerID)
	checkCancel()
	if err != nil {
		return m.mapError(err)
	}
	tty := info.Config != nil && info.Config.Tty
	if tail < 1 {
		tail = 200
	}
	ctx, cancel := context.WithCancel(context.Background())
	reader, err := cli.ContainerLogs(ctx, containerID, container.LogsOptions{
		ShowStdout: true,
		ShowStderr: true,
		Follow:     true,
		Tail:       strconv.Itoa(tail),
		Timestamps: false,
	})
	if err != nil {
		cancel()
		return m.mapError(err)
	}
	session := &logSession{cancel: cancel, close: reader.Close}
	m.logsMu.Lock()
	if previous, exists := m.logs[streamID]; exists {
		previous.cancel()
		_ = previous.close()
	}
	m.logs[streamID] = session
	m.logsMu.Unlock()

	go func() {
		defer func() {
			_ = reader.Close()
			cancel()
			m.logsMu.Lock()
			if current, exists := m.logs[streamID]; exists && current == session {
				delete(m.logs, streamID)
			}
			m.logsMu.Unlock()
		}()

		var pumpErr error
		if tty {
			buf := make([]byte, 32*1024)
			for {
				n, readErr := reader.Read(buf)
				if n > 0 {
					chunk := make([]byte, n)
					copy(chunk, buf[:n])
					onData("stdout", chunk)
				}
				if readErr != nil {
					if !errors.Is(readErr, io.EOF) {
						pumpErr = readErr
					}
					break
				}
			}
		} else {
			_, pumpErr = stdcopy.StdCopy(
				&logStreamWriter{stream: "stdout", onData: onData},
				&logStreamWriter{stream: "stderr", onData: onData},
				reader,
			)
		}
		if ctx.Err() != nil {
			onEnd("closed")
			return
		}
		if pumpErr != nil && !errors.Is(pumpErr, io.EOF) {
			onError("docker_log_error", cleanDockerMessage(pumpErr))
		}
		onEnd("eof")
	}()
	return nil
}

func (m *Manager) StopLogStream(streamID string) {
	m.logsMu.Lock()
	session := m.logs[streamID]
	delete(m.logs, streamID)
	m.logsMu.Unlock()
	if session != nil {
		session.cancel()
		_ = session.close()
	}
}

func (m *Manager) closeLogs() {
	m.logsMu.Lock()
	sessions := m.logs
	m.logs = make(map[string]*logSession)
	m.logsMu.Unlock()
	for _, session := range sessions {
		session.cancel()
		_ = session.close()
	}
}

func (m *Manager) OpenExecSession(
	sessionID, containerID string,
	cols, rows uint16,
	onData func([]byte),
	onExit func(exitCode int, signal string),
) error {
	cli, err := m.client()
	if err != nil {
		return err
	}
	m.execMu.Lock()
	_, exists := m.execs[sessionID]
	m.execMu.Unlock()
	if exists {
		return apperr.New("session_exists", "终端会话已存在")
	}
	createCtx, createCancel := m.quickContext()
	created, err := cli.ContainerExecCreate(createCtx, containerID, container.ExecOptions{
		Cmd:          []string{"/bin/sh"},
		Tty:          true,
		AttachStdin:  true,
		AttachStdout: true,
		AttachStderr: true,
		ConsoleSize:  &[2]uint{uint(rows), uint(cols)},
	})
	createCancel()
	if err != nil {
		return m.mapError(err)
	}
	attached, err := cli.ContainerExecAttach(context.Background(), created.ID, container.ExecAttachOptions{Tty: true})
	if err != nil {
		return m.mapError(err)
	}
	session := &execSession{execID: created.ID, conn: attached.Conn, close: attached.Close}
	m.execMu.Lock()
	if _, exists := m.execs[sessionID]; exists {
		m.execMu.Unlock()
		attached.Close()
		return apperr.New("session_exists", "终端会话已存在")
	}
	m.execs[sessionID] = session
	m.execMu.Unlock()

	go func() {
		buf := make([]byte, 32*1024)
		for {
			n, readErr := attached.Reader.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				onData(chunk)
			}
			if readErr != nil {
				break
			}
		}
		attached.Close()
		m.execMu.Lock()
		if current, ok := m.execs[sessionID]; ok && current == session {
			delete(m.execs, sessionID)
		}
		closed := session.closed
		m.execMu.Unlock()
		if closed {
			return
		}
		exitCode := 0
		inspectCtx, inspectCancel := context.WithTimeout(context.Background(), 3*time.Second)
		if inspected, err := cli.ContainerExecInspect(inspectCtx, created.ID); err == nil {
			exitCode = inspected.ExitCode
		}
		inspectCancel()
		onExit(exitCode, "")
	}()
	return nil
}

func (m *Manager) ExecWrite(sessionID string, data []byte) error {
	m.execMu.Lock()
	session := m.execs[sessionID]
	m.execMu.Unlock()
	if session == nil {
		return apperr.New("session_not_found", "终端会话不存在")
	}
	if _, err := session.conn.Write(data); err != nil {
		return apperr.New("session_write_failed", "写入终端失败")
	}
	return nil
}

func (m *Manager) ExecResize(sessionID string, cols, rows uint16) error {
	m.execMu.Lock()
	session := m.execs[sessionID]
	m.execMu.Unlock()
	if session == nil {
		return apperr.New("session_not_found", "终端会话不存在")
	}
	cli, err := m.client()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := cli.ContainerExecResize(ctx, session.execID, container.ResizeOptions{Height: uint(rows), Width: uint(cols)}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) ExecExists(sessionID string) bool {
	m.execMu.Lock()
	defer m.execMu.Unlock()
	_, ok := m.execs[sessionID]
	return ok
}

func (m *Manager) CloseExec(sessionID string) {
	m.execMu.Lock()
	session := m.execs[sessionID]
	if session != nil {
		session.closed = true
		delete(m.execs, sessionID)
	}
	m.execMu.Unlock()
	if session != nil {
		session.close()
	}
}

func (m *Manager) closeExecs() {
	m.execMu.Lock()
	sessions := m.execs
	m.execs = make(map[string]*execSession)
	for _, session := range sessions {
		session.closed = true
	}
	m.execMu.Unlock()
	for _, session := range sessions {
		session.close()
	}
}

func (m *Manager) CloseSessions() {
	m.closeLogs()
	m.closeExecs()
}
