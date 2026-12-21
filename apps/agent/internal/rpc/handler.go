package rpc

import (
	"encoding/json"
	"os"
	"sync"
	"syscall"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/dbms"
	"github.com/xekipanel/xekipanel/agent/internal/docker"
	"github.com/xekipanel/xekipanel/agent/internal/files"
	"github.com/xekipanel/xekipanel/agent/internal/security"
	"github.com/xekipanel/xekipanel/agent/internal/services"
	"github.com/xekipanel/xekipanel/agent/internal/sites"
	"github.com/xekipanel/xekipanel/agent/internal/tasks"
	"github.com/xekipanel/xekipanel/agent/internal/update"
)

type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

type Deps struct {
	Files     *files.Manager
	Docker    *docker.Manager
	Tasks     *tasks.Runner
	Sites     *sites.Manager
	Databases *dbms.Manager
	Security  *security.Manager
	Services  *services.Manager
	Updates   *update.Manager
}

type Handler struct {
	mu         sync.Mutex
	prevProc   map[int]uint64
	prevProcAt time.Time
	selfPID    int

	files     *files.Manager
	docker    *docker.Manager
	tasks     *tasks.Runner
	sites     *sites.Manager
	databases *dbms.Manager
	security  *security.Manager
	services  *services.Manager
	updates   *update.Manager
}

func NewHandler(deps ...Deps) *Handler {
	handler := &Handler{
		prevProc: make(map[int]uint64),
		selfPID:  os.Getpid(),
	}
	if len(deps) > 0 {
		handler.files = deps[0].Files
		handler.docker = deps[0].Docker
		handler.tasks = deps[0].Tasks
		handler.sites = deps[0].Sites
		handler.databases = deps[0].Databases
		handler.security = deps[0].Security
		handler.services = deps[0].Services
		handler.updates = deps[0].Updates
	}
	return handler
}

func (h *Handler) Handle(method string, rawParams json.RawMessage) (any, *Error) {
	if result, rpcErr, handled := h.handleDomain(method, rawParams); handled {
		return result, rpcErr
	}
	switch method {
	case "system.processes":
		var params processListParams
		if len(rawParams) > 0 && string(rawParams) != "null" {
			if err := json.Unmarshal(rawParams, &params); err != nil {
				return nil, &Error{Code: "invalid_params", Message: "进程查询参数无效"}
			}
		}
		return h.listProcesses(params)
	case "system.killProcess":
		var params killProcessParams
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, &Error{Code: "invalid_params", Message: "进程参数无效"}
		}
		return h.killProcess(params)
	case "system.ports":
		return h.listPorts()
	case "agent.update":
		if h.updates == nil {
			return nil, &Error{Code: "update_unavailable", Message: "Agent 更新不可用"}
		}
		var params update.Request
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, &Error{Code: "invalid_params", Message: "更新参数无效"}
		}
		result, err := h.updates.Update(params)
		if err != nil {
			return nil, toRPCError(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的 RPC 方法"}
	}
}

func osError(err error) *Error {
	if err == nil {
		return nil
	}
	switch {
	case err == syscall.ESRCH:
		return &Error{Code: "not_found", Message: "目标不存在"}
	case err == syscall.EPERM || err == syscall.EACCES:
		return &Error{Code: "permission_denied", Message: "权限不足"}
	case err == syscall.EINVAL:
		return &Error{Code: "invalid_params", Message: "参数无效"}
	default:
		return &Error{Code: "system_error", Message: err.Error()}
	}
}
