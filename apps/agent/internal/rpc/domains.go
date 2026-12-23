package rpc

import (
	"encoding/json"
	"strings"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/dbms"
	"github.com/xekipanel/xekipanel/agent/internal/docker"
	"github.com/xekipanel/xekipanel/agent/internal/security"
	"github.com/xekipanel/xekipanel/agent/internal/sites"
)

func toRPCError(err error) *Error {
	if err == nil {
		return nil
	}
	if appErr, ok := apperr.From(err); ok {
		return &Error{Code: appErr.Code, Message: appErr.Message}
	}
	message := err.Error()
	if len(message) > 500 {
		message = message[:500]
	}
	return &Error{Code: "agent_error", Message: message}
}

func decodeParams(raw json.RawMessage, target any) *Error {
	if len(raw) == 0 || strings.TrimSpace(string(raw)) == "null" {
		return &Error{Code: "invalid_params", Message: "缺少请求参数"}
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return &Error{Code: "invalid_params", Message: "请求参数格式无效"}
	}
	return nil
}

func okResult() map[string]any { return map[string]any{"ok": true} }

type filePathParams struct {
	Path string `json:"path"`
}

type fileMkdirParams struct {
	Path string `json:"path"`
	Mode string `json:"mode"`
}

type fileRenameParams struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type fileChmodParams struct {
	Path      string `json:"path"`
	Mode      string `json:"mode"`
	Recursive bool   `json:"recursive"`
}

type fileChownParams struct {
	Path      string `json:"path"`
	Owner     string `json:"owner"`
	Group     string `json:"group"`
	Recursive bool   `json:"recursive"`
}

type fileWriteParams struct {
	Path            string `json:"path"`
	Content         string `json:"content"`
	ExpectedMtimeMs *int64 `json:"expectedMtimeMs"`
}

type fileCompressParams struct {
	Path        string `json:"path"`
	Format      string `json:"format"`
	Destination string `json:"destination"`
}

type fileCompressBatchParams struct {
	Paths       []string `json:"paths"`
	Format      string   `json:"format"`
	Destination string   `json:"destination"`
}

type fileExtractParams struct {
	Path        string `json:"path"`
	Destination string `json:"destination"`
}

type fileDownloadChunkParams struct {
	Path   string `json:"path"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
}

type fileUploadBeginParams struct {
	UploadID  string `json:"uploadId"`
	Path      string `json:"path"`
	Overwrite bool   `json:"overwrite"`
}

type fileUploadChunkParams struct {
	UploadID string `json:"uploadId"`
	Offset   int64  `json:"offset"`
	Data     string `json:"data"`
}

type fileUploadIDParams struct {
	UploadID string `json:"uploadId"`
}

type trashRestoreParams struct {
	ID        string `json:"id"`
	Overwrite bool   `json:"overwrite"`
}

type trashIDParams struct {
	ID string `json:"id"`
}

type containerCreateParams = docker.ContainerCreateRequest

type containerRemoveParams struct {
	ID    string `json:"id"`
	Force bool   `json:"force"`
}

type dockerIDParams struct {
	ID string `json:"id"`
}

type dockerForceParams struct {
	ID    string `json:"id"`
	Force bool   `json:"force"`
}

type imagePullParams struct {
	Ref string `json:"ref"`
}

type networkCreateParams struct {
	Name     string `json:"name"`
	Driver   string `json:"driver"`
	Internal bool   `json:"internal"`
}

type volumeCreateParams struct {
	Name   string `json:"name"`
	Driver string `json:"driver"`
}

type volumeRemoveParams struct {
	Name  string `json:"name"`
	Force bool   `json:"force"`
}

type composeDeployParams struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

type composeNameParams struct {
	Name string `json:"name"`
}

type taskRunParams struct {
	Kind           string `json:"kind"`
	Script         string `json:"script"`
	URL            string `json:"url"`
	TimeoutSeconds int    `json:"timeoutSeconds"`
}

func (h *Handler) handleDomain(method string, rawParams json.RawMessage) (any, *Error, bool) {
	if strings.HasPrefix(method, "files.") {
		result, rpcErr := h.handleFiles(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "docker.") {
		result, rpcErr := h.handleDocker(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "tasks.") {
		result, rpcErr := h.handleTasks(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "sites.") {
		result, rpcErr := h.handleSites(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "dbms.") {
		result, rpcErr := h.handleDBMS(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "security.") {
		result, rpcErr := h.handleSecurity(method, rawParams)
		return result, rpcErr, true
	}
	if strings.HasPrefix(method, "services.") {
		result, rpcErr := h.handleServices(method, rawParams)
		return result, rpcErr, true
	}
	return nil, nil, false
}

func (h *Handler) handleFiles(method string, rawParams json.RawMessage) (any, *Error) {
	if h.files == nil {
		return nil, &Error{Code: "files_unavailable", Message: "文件管理不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "files.meta":
		return h.files.Meta(), nil
	case "files.list":
		var params filePathParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.List(params.Path)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.mkdir":
		var params fileMkdirParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Mkdir(params.Path, params.Mode)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.create":
		var params filePathParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.CreateFile(params.Path)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.rename":
		var params fileRenameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Rename(params.From, params.To)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.delete":
		var params filePathParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Delete(params.Path)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.chmod":
		var params fileChmodParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.files.Chmod(params.Path, params.Mode, params.Recursive); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "files.chown":
		var params fileChownParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.files.Chown(params.Path, params.Owner, params.Group, params.Recursive); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "files.read":
		var params filePathParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Read(params.Path)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.write":
		var params fileWriteParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Write(params.Path, params.Content, params.ExpectedMtimeMs)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.archive.compress":
		var params fileCompressParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Compress(params.Path, params.Format, params.Destination)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.archive.compressMany":
		var params fileCompressBatchParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.CompressMany(params.Paths, params.Format, params.Destination)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.archive.extract":
		var params fileExtractParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.Extract(params.Path, params.Destination)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.trash.list":
		items, err := h.files.ListTrash()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "files.trash.restore":
		var params trashRestoreParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.RestoreTrash(params.ID, params.Overwrite)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.trash.delete":
		var params trashIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.files.DeleteTrash(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "files.trash.empty":
		if err := h.files.EmptyTrash(); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "files.download.info":
		var params filePathParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.DownloadInfo(params.Path)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.download.chunk":
		var params fileDownloadChunkParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.DownloadChunk(params.Path, params.Offset, params.Length)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.upload.begin":
		var params fileUploadBeginParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.UploadBegin(params.UploadID, params.Path, params.Overwrite)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.upload.chunk":
		var params fileUploadChunkParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.UploadChunk(params.UploadID, params.Offset, params.Data)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.upload.finish":
		var params fileUploadIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.UploadFinish(params.UploadID)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.upload.abort":
		var params fileUploadIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		_ = h.files.UploadAbort(params.UploadID)
		return okResult(), nil
	case "files.backup.create":
		var params fileBackupCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.CreateBackupArchive(params.Path, params.Name)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.backup.chunk":
		var params fileBackupChunkParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.files.ReadBackupArchiveChunk(params.ID, params.Offset, params.Length)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "files.backup.delete":
		var params fileBackupIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.files.DeleteBackupArchive(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的文件 RPC 方法"}
	}
}

func (h *Handler) handleDocker(method string, rawParams json.RawMessage) (any, *Error) {
	if h.docker == nil {
		return nil, &Error{Code: "docker_unavailable", Message: "Docker 管理不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "docker.containers.list":
		items, err := h.docker.ListContainers()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "docker.containers.create":
		var params containerCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		id, err := h.docker.CreateContainer(params)
		if err != nil {
			return fail(err)
		}
		return map[string]any{"id": id}, nil
	case "docker.containers.start":
		var params dockerIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.StartContainer(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.containers.stop":
		var params dockerIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.StopContainer(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.containers.restart":
		var params dockerIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.RestartContainer(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.containers.remove":
		var params containerRemoveParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.RemoveContainer(params.ID, params.Force); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.containers.recreate":
		var params dockerIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		id, err := h.docker.RecreateContainer(params.ID)
		if err != nil {
			return fail(err)
		}
		return map[string]any{"id": id}, nil
	case "docker.images.list":
		items, err := h.docker.ListImages()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "docker.images.pull":
		var params imagePullParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.PullImage(params.Ref); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.images.remove":
		var params dockerForceParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.RemoveImage(params.ID, params.Force); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.networks.list":
		items, err := h.docker.ListNetworks()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "docker.networks.create":
		var params networkCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		id, err := h.docker.CreateNetwork(params.Name, params.Driver, params.Internal)
		if err != nil {
			return fail(err)
		}
		return map[string]any{"id": id}, nil
	case "docker.networks.remove":
		var params dockerIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.RemoveNetwork(params.ID); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.volumes.list":
		items, err := h.docker.ListVolumes()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "docker.volumes.create":
		var params volumeCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.CreateVolume(params.Name, params.Driver); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.volumes.remove":
		var params volumeRemoveParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.docker.RemoveVolume(params.Name, params.Force); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "docker.compose.list":
		items, err := h.docker.ListComposeProjects()
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "total": len(items)}, nil
	case "docker.compose.read":
		var params composeNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		content, err := h.docker.ReadComposeFile(params.Name)
		if err != nil {
			return fail(err)
		}
		return map[string]any{"name": params.Name, "content": content}, nil
	case "docker.compose.deploy":
		var params composeDeployParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.docker.DeployCompose(params.Name, params.Content)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "docker.compose.up":
		var params composeNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.docker.UpCompose(params.Name)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "docker.compose.stop":
		var params composeNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.docker.StopCompose(params.Name)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "docker.compose.down":
		var params composeNameParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.docker.DownCompose(params.Name)
		if err != nil {
			return fail(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的 Docker RPC 方法"}
	}
}

func (h *Handler) handleTasks(method string, rawParams json.RawMessage) (any, *Error) {
	if h.tasks == nil {
		return nil, &Error{Code: "tasks_unavailable", Message: "任务执行器不可用"}
	}
	switch method {
	case "tasks.run":
		var params taskRunParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.tasks.Run(params.Kind, params.Script, params.URL, params.TimeoutSeconds)
		if err != nil {
			return nil, toRPCError(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的任务 RPC 方法"}
	}
}

type siteIDParams struct {
	ID string `json:"id"`
}

type acmeWriteParams struct {
	Token            string `json:"token"`
	KeyAuthorization string `json:"keyAuthorization"`
}

type acmeRemoveParams struct {
	Token string `json:"token"`
}

type certDeployParams struct {
	ID      string `json:"id"`
	CertPem string `json:"certPem"`
	KeyPem  string `json:"keyPem"`
}

func (h *Handler) handleSites(method string, rawParams json.RawMessage) (any, *Error) {
	if h.sites == nil {
		return nil, &Error{Code: "sites_unavailable", Message: "网站管理不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "sites.runtime.status":
		result, err := h.sites.Status()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.runtime.install":
		result, err := h.sites.Install()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.runtime.remove":
		result, err := h.sites.RemoveRuntime()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.apply":
		var params sites.ApplyRequest
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.sites.ApplySite(params)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.config.preview":
		var params sites.PreviewRequest
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.sites.PreviewConfig(params)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.config.apply":
		var params sites.ApplyConfigRequest
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.sites.ApplyConfig(params)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.remove":
		var params siteIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.sites.RemoveSite(params.ID)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.reload":
		result, err := h.sites.Reload()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "sites.acme.write":
		var params acmeWriteParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.sites.WriteAcme(params.Token, params.KeyAuthorization); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "sites.acme.remove":
		var params acmeRemoveParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.sites.RemoveAcme(params.Token); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "sites.certificates.deploy":
		var params certDeployParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.sites.DeployCertificate(params.ID, params.CertPem, params.KeyPem)
		if err != nil {
			return fail(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的网站 RPC 方法"}
	}
}

type dbmsConnParams struct {
	Connection dbms.Connection `json:"connection"`
}

type dbmsDatabaseParams struct {
	Connection dbms.Connection `json:"connection"`
	Name       string          `json:"name"`
}

type dbmsUserCreateParams struct {
	Connection dbms.Connection `json:"connection"`
	Username   string          `json:"username"`
	Password   string          `json:"password"`
	Host       string          `json:"host"`
	Database   string          `json:"database"`
}

type dbmsUserPasswordParams struct {
	Connection dbms.Connection `json:"connection"`
	Username   string          `json:"username"`
	Password   string          `json:"password"`
	Host       string          `json:"host"`
}

type dbmsUserDropParams struct {
	Connection dbms.Connection `json:"connection"`
	Username   string          `json:"username"`
	Host       string          `json:"host"`
}

type dbmsInstanceIDParams struct {
	InstanceID string `json:"instanceId"`
}

type dbmsBackupDeleteParams struct {
	InstanceID string `json:"instanceId"`
	Name       string `json:"name"`
}

type dbmsBackupCreateParams struct {
	InstanceID    string          `json:"instanceId"`
	Connection    dbms.Connection `json:"connection"`
	ContainerName string          `json:"containerName"`
	Database      string          `json:"database"`
}

type dbmsBackupChunkParams struct {
	InstanceID string `json:"instanceId"`
	Name       string `json:"name"`
	Offset     int64  `json:"offset"`
	Length     int64  `json:"length"`
}

func (h *Handler) handleDBMS(method string, rawParams json.RawMessage) (any, *Error) {
	if h.databases == nil {
		return nil, &Error{Code: "databases_unavailable", Message: "数据库管理不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "dbms.instances.create":
		var params dbms.CreateInstanceRequest
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.CreateInstance(params)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "dbms.test":
		var params dbmsConnParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.Test(params.Connection)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "dbms.databases.list":
		var params dbmsConnParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.ListDatabases(params.Connection)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "dbms.databases.create":
		var params dbmsDatabaseParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.CreateDatabase(params.Connection, params.Name); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.databases.drop":
		var params dbmsDatabaseParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.DropDatabase(params.Connection, params.Name); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.users.list":
		var params dbmsConnParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.ListUsers(params.Connection)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "dbms.users.create":
		var params dbmsUserCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.CreateUser(params.Connection, dbms.CreateUserRequest{
			Username: params.Username,
			Password: params.Password,
			Host:     params.Host,
			Database: params.Database,
		}); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.users.password":
		var params dbmsUserPasswordParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.SetUserPassword(params.Connection, dbms.SetPasswordRequest{
			Username: params.Username,
			Password: params.Password,
			Host:     params.Host,
		}); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.users.drop":
		var params dbmsUserDropParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.DropUser(params.Connection, dbms.DropUserRequest{
			Username: params.Username,
			Host:     params.Host,
		}); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.backups.list":
		var params dbmsInstanceIDParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		items, err := h.databases.ListBackups(params.InstanceID)
		if err != nil {
			return fail(err)
		}
		return map[string]any{"items": items, "supported": true}, nil
	case "dbms.backups.create":
		var params dbmsBackupCreateParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.CreateBackup(params.InstanceID, params.Connection, params.ContainerName, params.Database)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "dbms.backups.delete":
		var params dbmsBackupDeleteParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		if err := h.databases.DeleteBackup(params.InstanceID, params.Name); err != nil {
			return fail(err)
		}
		return okResult(), nil
	case "dbms.backups.chunk":
		var params dbmsBackupChunkParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.databases.ReadBackupChunk(params.InstanceID, params.Name, params.Offset, params.Length)
		if err != nil {
			return fail(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的数据库 RPC 方法"}
	}
}

type fileBackupCreateParams struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

type fileBackupChunkParams struct {
	ID     string `json:"id"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
}

type fileBackupIDParams struct {
	ID string `json:"id"`
}

type firewallRuleParams struct {
	Action   string `json:"action"`
	Port     string `json:"port"`
	Protocol string `json:"protocol"`
	From     string `json:"from"`
}

type firewallNumberParams struct {
	Number int `json:"number"`
}

type firewallEnabledParams struct {
	Enabled bool `json:"enabled"`
}

func (h *Handler) handleSecurity(method string, rawParams json.RawMessage) (any, *Error) {
	if h.security == nil {
		return nil, &Error{Code: "security_unavailable", Message: "安全设置不可用"}
	}
	fail := func(err error) (any, *Error) {
		if err == nil {
			return nil, nil
		}
		return nil, toRPCError(err)
	}
	switch method {
	case "security.firewall.status":
		result, err := h.security.FirewallStatus()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.firewall.addRule":
		var params firewallRuleParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.security.FirewallAddRule(security.FirewallRuleInput{
			Action:   params.Action,
			Port:     params.Port,
			Protocol: params.Protocol,
			From:     params.From,
		})
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.firewall.deleteRule":
		var params firewallNumberParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.security.FirewallDeleteRule(params.Number)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.firewall.setEnabled":
		var params firewallEnabledParams
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.security.FirewallSetEnabled(params.Enabled)
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.firewall.reload":
		result, err := h.security.FirewallReload()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.ssh.status":
		result, err := h.security.SshStatus()
		if err != nil {
			return fail(err)
		}
		return result, nil
	case "security.ssh.apply":
		var params security.SshHardening
		if rpcErr := decodeParams(rawParams, &params); rpcErr != nil {
			return nil, rpcErr
		}
		result, err := h.security.SshApply(params)
		if err != nil {
			return fail(err)
		}
		return result, nil
	default:
		return nil, &Error{Code: "method_not_found", Message: "不支持的安全 RPC 方法"}
	}
}
