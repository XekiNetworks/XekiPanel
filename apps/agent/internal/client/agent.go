package client

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"strings"
	"sync"
	"time"

	"github.com/zishang520/engine.io/v2/types"
	"github.com/zishang520/socket.io-client-go/socket"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
	agentdbms "github.com/xekipanel/xekipanel/agent/internal/dbms"
	agentdocker "github.com/xekipanel/xekipanel/agent/internal/docker"
	agentfiles "github.com/xekipanel/xekipanel/agent/internal/files"
	"github.com/xekipanel/xekipanel/agent/internal/metrics"
	agentpty "github.com/xekipanel/xekipanel/agent/internal/pty"
	"github.com/xekipanel/xekipanel/agent/internal/rpc"
	agentsecurity "github.com/xekipanel/xekipanel/agent/internal/security"
	agentservices "github.com/xekipanel/xekipanel/agent/internal/services"
	agentsites "github.com/xekipanel/xekipanel/agent/internal/sites"
	agenttasks "github.com/xekipanel/xekipanel/agent/internal/tasks"
	agentupdate "github.com/xekipanel/xekipanel/agent/internal/update"
)

const (
	namespace = "/agent"

	evRegister    = "agent:register"
	evHeartbeat   = "heartbeat"
	evTelemetry   = "telemetry:push"
	evRPCExec     = "rpc:exec"
	evPtyOpen     = "stream:pty:open"
	evPtyInput    = "stream:pty:input"
	evPtyResize   = "stream:pty:resize"
	evPtyClose    = "stream:pty:close"
	evPtyData     = "stream:pty:data"
	evPtyExit     = "stream:pty:exit"
	evPtyError    = "stream:pty:error"
	evLogsOpen    = "stream:logs:open"
	evLogsClose   = "stream:logs:close"
	evLogsData    = "stream:logs:data"
	evLogsEnd     = "stream:logs:end"
	evLogsError   = "stream:logs:error"
	maxInputBytes = 64 * 1024
)

type outbound struct {
	event   string
	payload any
	ack     func([]any, error)
}

type registerAck struct {
	OK     bool   `json:"ok"`
	NodeID string `json:"nodeId"`
	Secret string `json:"secret"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type Agent struct {
	cfg           *config.Config
	logger        *slog.Logger
	version       string
	collector     *metrics.Collector
	ptyManager    *agentpty.Manager
	filesManager  *agentfiles.Manager
	dockerManager *agentdocker.Manager
	dbmsManager   *agentdbms.Manager
	rpcHandler    *rpc.Handler
	systemInfo    metrics.SystemInfo
	sendCh        chan outbound
	mu            sync.RWMutex
	sock          *socket.Socket
	creds         *config.Credentials
	token         string
	runCtx        context.Context
}

func New(cfg *config.Config, version string, logger *slog.Logger) (*Agent, error) {
	filesManager, err := agentfiles.NewManager(cfg.Files)
	if err != nil {
		return nil, err
	}
	a := &Agent{
		cfg:           cfg,
		logger:        logger,
		version:       version,
		collector:     metrics.NewCollector(),
		filesManager:  filesManager,
		dockerManager: agentdocker.NewManager(cfg.Docker, logger),
		dbmsManager:   agentdbms.NewManager(cfg.Databases, cfg.Docker, logger),
		systemInfo:    metrics.CollectSystemInfo(),
		sendCh:        make(chan outbound, 1024),
		creds:         cfg.Credentials,
		token:         cfg.Auth.RegistrationToken,
	}
	a.rpcHandler = rpc.NewHandler(rpc.Deps{
		Files:     a.filesManager,
		Docker:    a.dockerManager,
		Tasks:     agenttasks.NewRunner(0),
		Sites:     agentsites.NewManager(cfg.Sites, cfg.Docker.Socket, logger),
		Databases: a.dbmsManager,
		Security:  agentsecurity.NewManager(cfg.SSH, logger),
		Services:  agentservices.NewManager(cfg.Services, cfg.Agent.DataDir, logger),
		Updates:   agentupdate.NewManager(version),
	})
	// Warm the collectors so the very first telemetry frame already carries a real CPU delta.
	_, _ = a.collector.Collect()
	a.ptyManager = agentpty.NewManager(cfg.PTY.Shell, cfg.PTY.MaxSessions, func(sessionID string, data []byte) {
		a.emitPtyData(sessionID, data)
	}, func(sessionID string, exitCode int, signal string) {
		a.emitPtyExit(sessionID, exitCode, signal)
	})
	return a, nil
}

func (a *Agent) emitPtyData(sessionID string, data []byte) {
	encoded := base64.StdEncoding.EncodeToString(data)
	a.enqueue(a.context(), outbound{
		event:   evPtyData,
		payload: map[string]any{"sessionId": sessionID, "data": encoded},
	}, true)
}

func (a *Agent) emitPtyExit(sessionID string, exitCode int, signal string) {
	a.enqueue(a.context(), outbound{
		event: evPtyExit,
		payload: map[string]any{
			"sessionId": sessionID,
			"exitCode":  exitCode,
			"signal":    signal,
		},
	}, true)
}

func (a *Agent) context() context.Context {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.runCtx != nil {
		return a.runCtx
	}
	return context.Background()
}

func (a *Agent) enqueue(ctx context.Context, message outbound, wait bool) {
	if wait {
		select {
		case a.sendCh <- message:
		case <-ctx.Done():
		}
		return
	}
	select {
	case a.sendCh <- message:
	case <-ctx.Done():
	default:
		a.logger.Debug("agent send queue full, dropping event", "event", message.event)
	}
}

func (a *Agent) Run(ctx context.Context) error {
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	a.mu.Lock()
	a.runCtx = runCtx
	a.mu.Unlock()

	go a.writer(runCtx)
	defer func() {
		a.ptyManager.CloseAll()
		a.dockerManager.CloseSessions()
		a.dbmsManager.Close()
		a.filesManager.AbortAllUploads()
	}()

	delay := time.Second
	const maxDelay = 30 * time.Second
	for {
		if ctx.Err() != nil {
			return nil
		}
		started := time.Now()
		err := a.runSession(runCtx)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			a.logger.Warn("agent session ended", "error", err)
		}
		if time.Since(started) > 60*time.Second {
			delay = time.Second
		}
		jitter := time.Duration(rand.Int64N(int64(delay/3) + 1))
		wait := delay + jitter
		a.logger.Info("reconnecting to master", "in", wait.Round(time.Millisecond).String())
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
		delay *= 2
		if delay > maxDelay {
			delay = maxDelay
		}
	}
}

func (a *Agent) currentSocket() *socket.Socket {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.sock
}

func (a *Agent) setSocket(sock *socket.Socket) {
	a.mu.Lock()
	a.sock = sock
	a.mu.Unlock()
}

func (a *Agent) clearSocket(sock *socket.Socket) {
	a.mu.Lock()
	if a.sock == sock {
		a.sock = nil
	}
	a.mu.Unlock()
}

func (a *Agent) writer(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case message := <-a.sendCh:
			sock := a.currentSocket()
			if sock == nil || sock.Disconnected() {
				continue
			}
			var err error
			if message.ack != nil {
				err = sock.Emit(message.event, message.payload, message.ack)
			} else {
				err = sock.Emit(message.event, message.payload)
			}
			if err != nil {
				a.logger.Debug("emit failed", "event", message.event, "error", err)
			}
		}
	}
}

func (a *Agent) buildAuth() (map[string]any, bool, error) {
	a.mu.RLock()
	creds := a.creds
	token := a.token
	a.mu.RUnlock()
	if creds != nil && creds.NodeID != "" && creds.Secret != "" {
		return map[string]any{"nodeId": creds.NodeID, "secret": creds.Secret}, false, nil
	}
	if strings.TrimSpace(token) != "" {
		return map[string]any{"registrationToken": token}, true, nil
	}
	return nil, false, errors.New("no registration token or node credentials available")
}

func (a *Agent) runSession(ctx context.Context) error {
	auth, registrationMode, err := a.buildAuth()
	if err != nil {
		return err
	}

	opts := socket.DefaultOptions()
	opts.SetForceNew(true)
	opts.SetReconnection(false)
	opts.SetAutoConnect(false)
	opts.SetPath("/socket.io")
	opts.SetTimeout(10 * time.Second)
	opts.SetTransports(types.NewSet(socket.WebSocket, socket.Polling))
	if a.cfg.Server.InsecureSkipVerify {
		opts.SetTLSClientConfig(&tls.Config{InsecureSkipVerify: true}) // #nosec G402 -- explicit operator opt-in for private/self-signed panels.
	}
	sockOpts := socket.DefaultSocketOptions()
	sockOpts.SetAuth(auth)
	sockOpts.SetAckTimeout(15 * time.Second)

	manager := socket.NewManager(a.cfg.Server.URL, opts)
	sock := manager.Socket(namespace, sockOpts)

	sessionCtx, cancelSession := context.WithCancel(ctx)
	defer cancelSession()

	done := make(chan struct{})
	var finishOnce sync.Once
	finish := func() {
		finishOnce.Do(func() {
			cancelSession()
			close(done)
		})
	}

	a.setSocket(sock)
	defer a.clearSocket(sock)
	// The master tears down client PTY sessions on agent disconnect; never leave orphaned shells or log streams behind.
	defer func() {
		a.ptyManager.CloseAll()
		a.dockerManager.CloseSessions()
		a.filesManager.AbortAllUploads()
	}()

	// The watchdog only guards the initial handshake; it must be stopped once the namespace connects.
	watchdog := time.AfterFunc(15*time.Second, func() {
		a.logger.Warn("master connection timed out")
		_ = sock.Disconnect()
		finish()
	})
	defer watchdog.Stop()

	sock.On("connect", func(_ ...any) {
		watchdog.Stop()
		a.logger.Info("connected to master", "url", a.cfg.Server.URL, "registration", registrationMode)
		if registrationMode {
			a.register(sock, sessionCtx)
			return
		}
		a.startPeriodic(sessionCtx)
	})
	sock.On("connect_error", func(args ...any) {
		a.logger.Warn("master connection rejected or failed", "error", formatArgs(args))
		finish()
	})
	sock.On("disconnect", func(args ...any) {
		a.logger.Warn("disconnected from master", "reason", formatArgs(args))
		finish()
	})
	a.installHandlers(sock)

	sock.Connect()

	select {
	case <-ctx.Done():
		_ = sock.Disconnect()
		finish()
		return ctx.Err()
	case <-done:
		_ = sock.Disconnect()
		return nil
	}
}

func (a *Agent) register(sock *socket.Socket, sessionCtx context.Context) {
	payload := map[string]any{
		"systemInfo":   a.systemInfo,
		"agentVersion": a.version,
	}
	if name := strings.TrimSpace(a.cfg.Agent.Name); name != "" {
		payload["name"] = name
	}
	if err := sock.Emit(evRegister, payload, func(data []any, err error) {
		if err != nil {
			a.logger.Warn("node registration timed out or failed", "error", err)
			_ = sock.Disconnect()
			return
		}
		var ack registerAck
		if decodeAck(data, &ack) != nil || !ack.OK || ack.NodeID == "" || ack.Secret == "" {
			code, message := "registration_failed", "master rejected registration"
			if ack.Error != nil {
				code, message = ack.Error.Code, ack.Error.Message
			}
			a.logger.Error("node registration rejected", "code", code, "message", message)
			_ = sock.Disconnect()
			return
		}
		creds := &config.Credentials{NodeID: ack.NodeID, Secret: ack.Secret}
		a.mu.Lock()
		a.creds = creds
		a.token = ""
		a.mu.Unlock()
		if saveErr := a.cfg.SaveCredentials(creds.NodeID, creds.Secret); saveErr != nil {
			a.logger.Error("failed to persist node credentials", "error", saveErr)
		}
		if clearErr := a.cfg.ClearRegistrationToken(); clearErr != nil {
			a.logger.Warn("failed to clear one-time registration token", "error", clearErr)
		}
		a.logger.Info("node registered with master", "nodeId", ack.NodeID)
		a.startPeriodic(sessionCtx)
	}); err != nil {
		a.logger.Warn("failed to send registration request", "error", err)
	}
}

func (a *Agent) startPeriodic(ctx context.Context) {
	go func() {
		interval := time.Duration(a.cfg.Agent.TelemetryIntervalSecond) * time.Second
		a.pushTelemetry(ctx)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		lastError := ""
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				message := a.pushTelemetry(ctx)
				if message != "" && message != lastError {
					a.logger.Warn("telemetry collection failed", "error", message)
					lastError = message
				} else if message == "" {
					lastError = ""
				}
			}
		}
	}()

	go func() {
		heartbeat := func() {
			payload := map[string]any{
				"ts":           time.Now().UnixMilli(),
				"agentVersion": a.version,
				"systemInfo":   a.systemInfo,
			}
			a.enqueue(ctx, outbound{
				event:   evHeartbeat,
				payload: payload,
				ack: func(_ []any, err error) {
					if err != nil {
						a.logger.Debug("heartbeat acknowledgement failed", "error", err)
					}
				},
			}, false)
		}
		heartbeat()
		ticker := time.NewTicker(time.Duration(a.cfg.Agent.HeartbeatIntervalSecond) * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				heartbeat()
			}
		}
	}()
}

func (a *Agent) pushTelemetry(ctx context.Context) string {
	value, err := a.collector.Collect()
	if err != nil {
		return err.Error()
	}
	a.enqueue(ctx, outbound{event: evTelemetry, payload: value}, false)
	return ""
}

func (a *Agent) installHandlers(sock *socket.Socket) {
	sock.On(evRPCExec, func(args ...any) {
		payloadArgs, ack := splitAck(args)
		if ack == nil {
			return
		}
		var request struct {
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil || request.Method == "" {
			ack([]any{map[string]any{"ok": false, "error": map[string]any{"code": "invalid_params", "message": "RPC 请求无效"}}}, nil)
			return
		}
		result, rpcErr := a.rpcHandler.Handle(request.Method, request.Params)
		if rpcErr != nil {
			ack([]any{map[string]any{"ok": false, "error": rpcErr}}, nil)
			return
		}
		ack([]any{map[string]any{"ok": true, "data": result}}, nil)
	})

	sock.On(evPtyOpen, func(args ...any) {
		payloadArgs, ack := splitAck(args)
		if ack == nil {
			return
		}
		var request struct {
			SessionID   string `json:"sessionId"`
			Cols        uint16 `json:"cols"`
			Rows        uint16 `json:"rows"`
			ContainerID string `json:"containerId"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil || request.Cols < 20 || request.Rows < 5 || request.Cols > 500 || request.Rows > 200 {
			ack([]any{ptyOpenError("invalid_params", "终端参数无效")}, nil)
			return
		}
		if !a.cfg.PTY.Enabled {
			ack([]any{ptyOpenError("pty_disabled", "节点未启用终端")}, nil)
			return
		}
		if request.ContainerID != "" {
			err := a.dockerManager.OpenExecSession(
				request.SessionID,
				request.ContainerID,
				request.Cols,
				request.Rows,
				func(data []byte) { a.emitPtyData(request.SessionID, data) },
				func(exitCode int, signal string) { a.emitPtyExit(request.SessionID, exitCode, signal) },
			)
			if err != nil {
				code, message := "container_exec_failed", "无法进入容器终端"
				if appErr, ok := apperr.From(err); ok {
					code, message = appErr.Code, appErr.Message
				}
				a.logger.Warn("failed to open container exec session", "error", err, "containerId", request.ContainerID)
				ack([]any{ptyOpenError(code, message)}, nil)
				return
			}
			ack([]any{map[string]any{"ok": true}}, nil)
			return
		}
		if err := a.ptyManager.Open(request.SessionID, request.Cols, request.Rows); err != nil {
			switch {
			case errors.Is(err, agentpty.ErrTooManySessions):
				ack([]any{ptyOpenError("pty_limit_reached", "终端会话数量已达上限")}, nil)
			case errors.Is(err, agentpty.ErrSessionExists):
				ack([]any{ptyOpenError("session_exists", "终端会话已存在")}, nil)
			default:
				a.logger.Warn("failed to open pty", "error", err)
				ack([]any{ptyOpenError("pty_open_failed", "无法启动终端")}, nil)
			}
			return
		}
		ack([]any{map[string]any{"ok": true}}, nil)
	})

	sock.On(evPtyInput, func(args ...any) {
		payloadArgs, _ := splitAck(args)
		var request struct {
			SessionID string `json:"sessionId"`
			Data      string `json:"data"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil || request.SessionID == "" {
			return
		}
		if len(request.Data) > maxInputBytes*2 {
			return
		}
		raw, err := base64.StdEncoding.DecodeString(request.Data)
		if err != nil || len(raw) > maxInputBytes {
			return
		}
		if writeErr := a.ptyManager.Write(request.SessionID, raw); errors.Is(writeErr, agentpty.ErrSessionNotFound) {
			_ = a.dockerManager.ExecWrite(request.SessionID, raw)
		}
	})

	sock.On(evPtyResize, func(args ...any) {
		payloadArgs, _ := splitAck(args)
		var request struct {
			SessionID string `json:"sessionId"`
			Cols      uint16 `json:"cols"`
			Rows      uint16 `json:"rows"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil {
			return
		}
		if request.Cols < 20 || request.Cols > 500 || request.Rows < 5 || request.Rows > 200 {
			return
		}
		if resizeErr := a.ptyManager.Resize(request.SessionID, request.Cols, request.Rows); errors.Is(resizeErr, agentpty.ErrSessionNotFound) {
			_ = a.dockerManager.ExecResize(request.SessionID, request.Cols, request.Rows)
		}
	})

	sock.On(evPtyClose, func(args ...any) {
		payloadArgs, _ := splitAck(args)
		var request struct {
			SessionID string `json:"sessionId"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil {
			return
		}
		a.ptyManager.Close(request.SessionID)
		a.dockerManager.CloseExec(request.SessionID)
	})

	sock.On(evLogsOpen, func(args ...any) {
		payloadArgs, ack := splitAck(args)
		if ack == nil {
			return
		}
		var request struct {
			StreamID string `json:"streamId"`
			Source   string `json:"source"`
			Target   string `json:"target"`
			Tail     int    `json:"tail"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil || request.StreamID == "" || request.Source != "container" || request.Target == "" || request.Tail < 1 || request.Tail > 5000 {
			ack([]any{ptyOpenError("invalid_params", "日志流参数无效")}, nil)
			return
		}
		err := a.dockerManager.StartLogStream(
			request.StreamID,
			request.Target,
			request.Tail,
			func(stream string, data []byte) {
				a.enqueue(a.context(), outbound{
					event: evLogsData,
					payload: map[string]any{
						"streamId": request.StreamID,
						"stream":   stream,
						"data":     base64.StdEncoding.EncodeToString(data),
					},
				}, true)
			},
			func(reason string) {
				a.enqueue(a.context(), outbound{
					event:   evLogsEnd,
					payload: map[string]any{"streamId": request.StreamID, "reason": reason},
				}, false)
			},
			func(code, message string) {
				a.enqueue(a.context(), outbound{
					event:   evLogsError,
					payload: map[string]any{"streamId": request.StreamID, "code": code, "message": message},
				}, false)
			},
		)
		if err != nil {
			code, message := "docker_log_error", "无法读取容器日志"
			if appErr, ok := apperr.From(err); ok {
				code, message = appErr.Code, appErr.Message
			}
			ack([]any{ptyOpenError(code, message)}, nil)
			return
		}
		ack([]any{map[string]any{"ok": true}}, nil)
	})

	sock.On(evLogsClose, func(args ...any) {
		payloadArgs, _ := splitAck(args)
		var request struct {
			StreamID string `json:"streamId"`
		}
		if len(payloadArgs) == 0 || decodeValue(payloadArgs[0], &request) != nil || request.StreamID == "" {
			return
		}
		a.dockerManager.StopLogStream(request.StreamID)
	})
}

func ptyOpenError(code, message string) map[string]any {
	return map[string]any{
		"ok":    false,
		"error": map[string]any{"code": code, "message": message},
	}
}

func splitAck(args []any) ([]any, func([]any, error)) {
	if len(args) > 0 {
		if ack, ok := args[len(args)-1].(func([]any, error)); ok {
			return args[:len(args)-1], ack
		}
	}
	return args, nil
}

func decodeValue(source any, target any) error {
	raw, err := json.Marshal(source)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, target)
}

func decodeAck(data []any, target any) error {
	if len(data) == 0 {
		return errors.New("empty acknowledgement")
	}
	return decodeValue(data[0], target)
}

func formatArgs(args []any) string {
	parts := make([]string, 0, len(args))
	for _, arg := range args {
		parts = append(parts, fmt.Sprint(arg))
	}
	return strings.Join(parts, " ")
}
