package dbms

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/volume"
	dockerclient "github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/docker/go-connections/nat"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

var (
	instanceNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,31}$`)
	instanceIDPattern   = regexp.MustCompile(`^[a-z0-9-]{8,64}$`)
	backupNamePattern   = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-[A-Za-z0-9_]+(-[0-9]+)?\.sql\.gz$`)
	imageRefPattern     = regexp.MustCompile(`^[A-Za-z0-9._/:@-]{1,200}$`)
	identifierPattern   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)
)

var defaultImages = map[string]string{
	"mysql":    "mysql:8.4",
	"mariadb":  "mariadb:11",
	"postgres": "postgres:17-alpine",
	"redis":    "redis:7-alpine",
}

var defaultPorts = map[string]int{
	"mysql":    3306,
	"mariadb":  3306,
	"postgres": 5432,
	"redis":    6379,
}

var dataPaths = map[string]string{
	"mysql":    "/var/lib/mysql",
	"mariadb":  "/var/lib/mysql",
	"postgres": "/var/lib/postgresql/data",
	"redis":    "/data",
}

type Manager struct {
	cfg        config.DatabasesConfig
	dockerCfg  config.DockerConfig
	logger     *slog.Logger
	backupDir  string
	dockerCli  *dockerclient.Client
	dockerFail error
}

func NewManager(cfg config.DatabasesConfig, dockerCfg config.DockerConfig, logger *slog.Logger) *Manager {
	m := &Manager{
		cfg:       cfg,
		dockerCfg: dockerCfg,
		logger:    logger,
		backupDir: cfg.BackupDir,
	}
	if cfg.Enabled {
		cli, err := dockerclient.NewClientWithOpts(dockerclient.WithHost(dockerCfg.Socket), dockerclient.WithAPIVersionNegotiation())
		if err != nil {
			m.dockerFail = apperr.New("docker_unavailable", "无法初始化 Docker 客户端: "+err.Error())
		} else {
			m.dockerCli = cli
		}
	}
	return m
}

func (m *Manager) Close() {
	if m.dockerCli != nil {
		_ = m.dockerCli.Close()
	}
}

func (m *Manager) enabled() error {
	if !m.cfg.Enabled {
		return apperr.New("databases_unavailable", "节点未启用数据库管理")
	}
	return nil
}

func (m *Manager) docker() (*dockerclient.Client, error) {
	if m.dockerCli == nil {
		if m.dockerFail != nil {
			return nil, m.dockerFail
		}
		return nil, apperr.New("docker_unavailable", "Docker 服务不可用")
	}
	return m.dockerCli, nil
}

func mapDockerError(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := apperr.From(err); ok {
		return err
	}
	switch {
	case errdefs.IsNotFound(err):
		return apperr.New("not_found", "Docker 资源不存在")
	case errdefs.IsConflict(err):
		return apperr.New("docker_conflict", "Docker 资源冲突: "+truncate(err.Error(), 300))
	case errdefs.IsInvalidParameter(err):
		return apperr.New("invalid_params", truncate(err.Error(), 300))
	case errdefs.IsUnauthorized(err), errdefs.IsForbidden(err):
		return apperr.New("permission_denied", "Docker 权限不足")
	case errdefs.IsUnavailable(err):
		return apperr.New("docker_unavailable", "Docker 服务不可用，请确认 Docker 已启动且 Agent 有权访问 Socket")
	default:
		return apperr.New("docker_error", "Docker 操作失败: "+truncate(err.Error(), 400))
	}
}

func truncate(text string, max int) string {
	text = strings.TrimSpace(text)
	if len(text) > max {
		text = text[:max] + "…"
	}
	return text
}

type CreateInstanceRequest struct {
	Name     string `json:"name"`
	Engine   string `json:"engine"`
	Port     int    `json:"port"`
	Password string `json:"password"`
	Image    string `json:"image"`
}

type InstanceCreated struct {
	ContainerID   string `json:"containerId"`
	ContainerName string `json:"containerName"`
	VolumeName    string `json:"volumeName"`
	Image         string `json:"image"`
}

func (m *Manager) CreateInstance(req CreateInstanceRequest) (InstanceCreated, error) {
	if err := m.enabled(); err != nil {
		return InstanceCreated{}, err
	}
	if !instanceNamePattern.MatchString(req.Name) {
		return InstanceCreated{}, apperr.New("invalid_params", "实例名仅允许小写字母、数字、短横线和下划线")
	}
	containerPort, ok := defaultPorts[req.Engine]
	if !ok {
		return InstanceCreated{}, apperr.New("invalid_params", "不支持的数据库引擎")
	}
	if req.Port < 1 || req.Port > 65535 {
		return InstanceCreated{}, apperr.New("invalid_params", "端口必须在 1-65535 之间")
	}
	if len(req.Password) < 8 || len(req.Password) > 128 {
		return InstanceCreated{}, apperr.New("invalid_params", "数据库密码长度需在 8-128 之间")
	}
	for _, r := range req.Password {
		if r < 0x21 || r > 0x7e {
			return InstanceCreated{}, apperr.New("invalid_params", "数据库密码仅允许可见 ASCII 字符")
		}
	}
	ref := strings.TrimSpace(req.Image)
	if ref == "" {
		ref = defaultImages[req.Engine]
	}
	if !imageRefPattern.MatchString(ref) {
		return InstanceCreated{}, apperr.New("invalid_params", "镜像名称无效")
	}
	cli, err := m.docker()
	if err != nil {
		return InstanceCreated{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()

	containerName := "xekipanel-db-" + req.Name
	volumeName := containerName + "-data"
	if _, inspectErr := cli.ContainerInspect(ctx, containerName); inspectErr == nil {
		return InstanceCreated{}, apperr.New("conflict", "同名数据库容器已存在")
	} else if !errdefs.IsNotFound(inspectErr) {
		return InstanceCreated{}, mapDockerError(inspectErr)
	}
	if _, inspectErr := cli.ImageInspect(ctx, ref); errdefs.IsNotFound(inspectErr) {
		if err := pullImage(ctx, cli, ref); err != nil {
			return InstanceCreated{}, err
		}
	} else if inspectErr != nil {
		return InstanceCreated{}, mapDockerError(inspectErr)
	}

	if _, err := cli.VolumeCreate(ctx, volume.CreateOptions{Name: volumeName}); err != nil {
		return InstanceCreated{}, mapDockerError(err)
	}

	env := []string{}
	var cmd []string
	switch req.Engine {
	case "mysql":
		env = append(env, "MYSQL_ROOT_PASSWORD="+req.Password, "MYSQL_ROOT_HOST=%")
	case "mariadb":
		env = append(env, "MARIADB_ROOT_PASSWORD="+req.Password, "MARIADB_ROOT_HOST=%")
	case "postgres":
		env = append(env, "POSTGRES_PASSWORD="+req.Password, "POSTGRES_USER=postgres", "POSTGRES_DB=postgres", "PGDATA=/var/lib/postgresql/data/pgdata")
	case "redis":
		cmd = []string{"redis-server", "--appendonly", "yes", "--requirepass", req.Password}
	}

	port := nat.Port(fmt.Sprintf("%d/tcp", containerPort))
	config := &container.Config{
		Image:        ref,
		Env:          env,
		Cmd:          cmd,
		ExposedPorts: nat.PortSet{port: struct{}{}},
		Labels: map[string]string{
			"com.xekipanel.db.engine":   req.Engine,
			"com.xekipanel.db.instance": req.Name,
		},
	}
	hostConfig := &container.HostConfig{
		Binds: []string{volumeName + ":" + dataPaths[req.Engine]},
		PortBindings: nat.PortMap{
			port: []nat.PortBinding{{HostIP: "0.0.0.0", HostPort: strconv.Itoa(req.Port)}},
		},
		RestartPolicy: container.RestartPolicy{Name: container.RestartPolicyUnlessStopped},
	}
	created, err := cli.ContainerCreate(ctx, config, hostConfig, &network.NetworkingConfig{}, nil, containerName)
	if err != nil {
		return InstanceCreated{}, mapDockerError(err)
	}
	if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		_ = cli.ContainerRemove(context.Background(), created.ID, container.RemoveOptions{Force: true})
		return InstanceCreated{}, mapDockerError(err)
	}
	return InstanceCreated{ContainerID: created.ID, ContainerName: containerName, VolumeName: volumeName, Image: ref}, nil
}

func pullImage(ctx context.Context, cli *dockerclient.Client, ref string) error {
	reader, err := cli.ImagePull(ctx, ref, image.PullOptions{})
	if err != nil {
		return mapDockerError(err)
	}
	defer reader.Close()
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var pullError string
	for scanner.Scan() {
		var message struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(scanner.Bytes(), &message) == nil && message.Error != "" {
			pullError = message.Error
		}
	}
	if ctx.Err() != nil {
		return apperr.New("docker_unavailable", "镜像拉取超时或已取消")
	}
	if pullError != "" {
		return apperr.New("docker_error", "拉取镜像失败: "+pullError)
	}
	return nil
}

// ---- backups ----

type BackupInfo struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"createdAt"`
}

func (m *Manager) instanceBackupDir(instanceID string) (string, error) {
	if !instanceIDPattern.MatchString(instanceID) {
		return "", apperr.New("invalid_params", "实例 ID 无效")
	}
	return filepath.Join(m.backupDir, instanceID), nil
}

func (m *Manager) backupPath(instanceID, name string) (string, error) {
	dir, err := m.instanceBackupDir(instanceID)
	if err != nil {
		return "", err
	}
	if !backupNamePattern.MatchString(name) {
		return "", apperr.New("invalid_params", "备份文件名无效")
	}
	return filepath.Join(dir, name), nil
}

func (m *Manager) ListBackups(instanceID string) ([]BackupInfo, error) {
	if err := m.enabled(); err != nil {
		return nil, err
	}
	dir, err := m.instanceBackupDir(instanceID)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []BackupInfo{}, nil
	}
	if err != nil {
		return nil, apperr.New("filesystem_error", "无法读取备份目录")
	}
	items := make([]BackupInfo, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !backupNamePattern.MatchString(entry.Name()) {
			continue
		}
		info, statErr := entry.Info()
		if statErr != nil {
			continue
		}
		items = append(items, BackupInfo{Name: entry.Name(), Size: info.Size(), CreatedAt: info.ModTime().UnixMilli()})
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].CreatedAt == items[j].CreatedAt {
			return items[i].Name > items[j].Name
		}
		return items[i].CreatedAt > items[j].CreatedAt
	})
	return items, nil
}

func (m *Manager) DeleteBackup(instanceID, name string) error {
	if err := m.enabled(); err != nil {
		return err
	}
	path, err := m.backupPath(instanceID, name)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return apperr.New("filesystem_error", "无法删除备份文件")
	}
	return nil
}

type BackupChunk struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof"`
	Size int64  `json:"size"`
}

const backupChunkLimit = 512 * 1024

func (m *Manager) ReadBackupChunk(instanceID, name string, offset, length int64) (BackupChunk, error) {
	if err := m.enabled(); err != nil {
		return BackupChunk{}, err
	}
	path, err := m.backupPath(instanceID, name)
	if err != nil {
		return BackupChunk{}, err
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return BackupChunk{}, apperr.New("not_found", "备份文件不存在")
	}
	if err != nil {
		return BackupChunk{}, apperr.New("filesystem_error", "无法读取备份文件")
	}
	if offset < 0 || length <= 0 || offset > info.Size() {
		return BackupChunk{}, apperr.New("invalid_params", "读取范围无效")
	}
	if length > backupChunkLimit {
		length = backupChunkLimit
	}
	file, err := os.Open(path)
	if err != nil {
		return BackupChunk{}, apperr.New("filesystem_error", "无法读取备份文件")
	}
	defer file.Close()
	buf := make([]byte, length)
	n, readErr := file.ReadAt(buf, offset)
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		return BackupChunk{}, apperr.New("filesystem_error", "无法读取备份文件")
	}
	buf = buf[:n]
	return BackupChunk{
		Data: base64.StdEncoding.EncodeToString(buf),
		EOF:  offset+int64(n) >= info.Size(),
		Size: info.Size(),
	}, nil
}
