package rpc

import (
	"encoding/json"

	"github.com/xekipanel/xekipanel/agent/internal/services"
)

type serviceActionParams struct {
	Name   string `json:"name"`
	Action string `json:"action"`
}

type serviceRunlevelsParams struct {
	Name      string   `json:"name"`
	Runlevels []string `json:"runlevels"`
}

type customCreateParams struct {
	Definition services.Definition `json:"definition"`
}

type customNameParams struct {
	Name string `json:"name"`
}

type customUpdateParams struct {
	Name       string              `json:"name"`
	Definition services.Definition `json:"definition"`
}

type customLogsParams struct {
	Name  string `json:"name"`
	Lines int    `json:"lines"`
}

func (h *Handler) handleServices(method string, rawParams json.RawMessage) (any, *Error) {
	if h.services == nil {
		return nil, &Error{Code: "services_unavailable", Message: "服务管理不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "services.list":
		result, err := h.services.List()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.action":
		var params serviceActionParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.Action(params.Name, params.Action)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.runlevels":
		var params serviceRunlevelsParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.SetRunlevels(params.Name, params.Runlevels)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.custom.create":
		var params customCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.CreateCustom(params.Definition)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.custom.get":
		var params customNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.GetCustom(params.Name)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.custom.update":
		var params customUpdateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.UpdateCustom(params.Name, params.Definition)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "services.custom.delete":
		var params customNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.services.DeleteCustom(params.Name); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "services.custom.logs":
		var params customLogsParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.services.CustomLogs(params.Name, params.Lines)
		if err != nil {
			return fail(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的服务 RPC 方法"}
	}
}
