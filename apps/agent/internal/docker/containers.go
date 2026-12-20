package docker

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/strslice"
	dockerclient "github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/docker/go-connections/nat"
	"github.com/google/shlex"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type ContainerPort struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort uint16 `json:"privatePort"`
	PublicPort  uint16 `json:"publicPort,omitempty"`
	Type        string `json:"type"`
}

type ContainerStats struct {
	CPUPercent       float64 `json:"cpuPercent"`
	MemoryUsageBytes int64   `json:"memoryUsageBytes"`
	MemoryLimitBytes int64   `json:"memoryLimitBytes"`
	MemoryPercent    float64 `json:"memoryPercent"`
	Pids             int64   `json:"pids"`
	NetworkRxBytes   int64   `json:"networkRxBytes"`
	NetworkTxBytes   int64   `json:"networkTxBytes"`
	BlockReadBytes   int64   `json:"blockReadBytes"`
	BlockWriteBytes  int64   `json:"blockWriteBytes"`
	CollectedAt      int64   `json:"collectedAt"`
}

type Container struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Image          string            `json:"image"`
	ImageID        string            `json:"imageId"`
	Command        string            `json:"command"`
	State          string            `json:"state"`
	Status         string            `json:"status"`
	Created        int64             `json:"created"`
	Ports          []ContainerPort   `json:"ports"`
	Labels         map[string]string `json:"labels"`
	ComposeProject *string           `json:"composeProject,omitempty"`
	ComposeService *string           `json:"composeService,omitempty"`
	Stats          *ContainerStats   `json:"stats,omitempty"`
}

type ContainerCreateRequest struct {
	Name          string            `json:"name"`
	Image         string            `json:"image"`
	Command       string            `json:"command"`
	Env           []string          `json:"env"`
	Ports         []string          `json:"ports"`
	Binds         []string          `json:"binds"`
	RestartPolicy string            `json:"restartPolicy"`
	Network       string            `json:"network"`
	Labels        map[string]string `json:"labels"`
}

const (
	composeProjectLabel = "com.docker.compose.project"
	composeServiceLabel = "com.docker.compose.service"
	composeFilesLabel   = "com.docker.compose.project.config_files"
	composeDirLabel     = "com.docker.compose.project.working_dir"
)

func containerName(summary container.Summary) string {
	if len(summary.Names) > 0 {
		return strings.TrimPrefix(summary.Names[0], "/")
	}
	if len(summary.ID) >= 12 {
		return summary.ID[:12]
	}
	return summary.ID
}

func (m *Manager) ListContainers() ([]Container, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return nil, err
	}
	summaries, err := cli.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return nil, m.mapError(err)
	}
	items := make([]Container, 0, len(summaries))
	for _, summary := range summaries {
		item := Container{
			ID:      summary.ID,
			Name:    containerName(summary),
			Image:   summary.Image,
			ImageID: summary.ImageID,
			Command: summary.Command,
			State:   string(summary.State),
			Status:  summary.Status,
			Created: summary.Created * 1000,
			Ports:   make([]ContainerPort, 0, len(summary.Ports)),
			Labels:  summary.Labels,
		}
		if item.Labels == nil {
			item.Labels = map[string]string{}
		}
		for _, port := range summary.Ports {
			item.Ports = append(item.Ports, ContainerPort{
				IP:          port.IP,
				PrivatePort: port.PrivatePort,
				PublicPort:  port.PublicPort,
				Type:        port.Type,
			})
		}
		if project, ok := item.Labels[composeProjectLabel]; ok && project != "" {
			item.ComposeProject = &project
		}
		if service, ok := item.Labels[composeServiceLabel]; ok && service != "" {
			item.ComposeService = &service
		}
		if summary.State == "running" {
			if stats, statsErr := m.containerStats(ctx, cli, summary.ID); statsErr == nil {
				item.Stats = stats
			}
		}
		items = append(items, item)
	}
	sort.SliceStable(items, func(i, j int) bool {
		if (items[i].State == "running") != (items[j].State == "running") {
			return items[i].State == "running"
		}
		return items[i].Created > items[j].Created
	})
	return items, nil
}

func clampFloat(value, min, max float64) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) || value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

func uint64ToInt64(value uint64) int64 {
	if value > math.MaxInt64 {
		return math.MaxInt64
	}
	return int64(value)
}

func (m *Manager) containerStats(ctx context.Context, cli *dockerclient.Client, containerID string) (*ContainerStats, error) {
	statsCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	reader, err := cli.ContainerStatsOneShot(statsCtx, containerID)
	if err != nil {
		return nil, err
	}
	defer reader.Body.Close()
	var raw container.StatsResponse
	if err := json.NewDecoder(reader.Body).Decode(&raw); err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()

	current := cpuSnapshot{
		cpuTotal: raw.CPUStats.CPUUsage.TotalUsage,
		system:   raw.CPUStats.SystemUsage,
	}
	var previous cpuSnapshot
	hasPrevious := false
	if raw.PreCPUStats.SystemUsage > 0 && raw.PreCPUStats.CPUUsage.TotalUsage > 0 {
		previous = cpuSnapshot{
			cpuTotal: raw.PreCPUStats.CPUUsage.TotalUsage,
			system:   raw.PreCPUStats.SystemUsage,
		}
		hasPrevious = true
	}
	m.statsMu.Lock()
	if cached, ok := m.statsPrev[containerID]; ok {
		if !hasPrevious || raw.PreCPUStats.SystemUsage == raw.CPUStats.SystemUsage {
			previous = cached
			hasPrevious = true
		}
	}
	m.statsPrev[containerID] = current
	m.statsMu.Unlock()

	cpuPercent := 0.0
	if hasPrevious && current.system > previous.system && current.cpuTotal >= previous.cpuTotal {
		cpuDelta := float64(current.cpuTotal - previous.cpuTotal)
		systemDelta := float64(current.system - previous.system)
		onlineCPUs := float64(raw.CPUStats.OnlineCPUs)
		if onlineCPUs == 0 {
			onlineCPUs = float64(len(raw.CPUStats.CPUUsage.PercpuUsage))
		}
		if onlineCPUs == 0 {
			onlineCPUs = 1
		}
		cpuPercent = clampFloat(cpuDelta/systemDelta*onlineCPUs*100, 0, 100)
	}

	memoryUsage := raw.MemoryStats.Usage
	for _, key := range []string{"inactive_file", "total_inactive_file"} {
		if inactive, ok := raw.MemoryStats.Stats[key]; ok && inactive < memoryUsage {
			memoryUsage -= inactive
			break
		}
	}
	memoryLimit := raw.MemoryStats.Limit
	memoryPercent := 0.0
	if memoryLimit > 0 {
		memoryPercent = clampFloat(float64(memoryUsage)/float64(memoryLimit)*100, 0, 100)
	}

	var rx, tx uint64
	for _, networkStats := range raw.Networks {
		rx += networkStats.RxBytes
		tx += networkStats.TxBytes
	}
	var blockRead, blockWrite uint64
	for _, entry := range raw.BlkioStats.IoServiceBytesRecursive {
		switch strings.ToLower(entry.Op) {
		case "read":
			blockRead += entry.Value
		case "write":
			blockWrite += entry.Value
		}
	}
	return &ContainerStats{
		CPUPercent:       cpuPercent,
		MemoryUsageBytes: uint64ToInt64(memoryUsage),
		MemoryLimitBytes: uint64ToInt64(memoryLimit),
		MemoryPercent:    memoryPercent,
		Pids:             uint64ToInt64(raw.PidsStats.Current),
		NetworkRxBytes:   uint64ToInt64(rx),
		NetworkTxBytes:   uint64ToInt64(tx),
		BlockReadBytes:   uint64ToInt64(blockRead),
		BlockWriteBytes:  uint64ToInt64(blockWrite),
		CollectedAt:      now,
	}, nil
}

func (m *Manager) StartContainer(id string) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if err := cli.ContainerStart(ctx, id, container.StartOptions{}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) StopContainer(id string) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	timeout := 10
	if err := cli.ContainerStop(ctx, id, container.StopOptions{Timeout: &timeout}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) RestartContainer(id string) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	timeout := 10
	if err := cli.ContainerRestart(ctx, id, container.StopOptions{Timeout: &timeout}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) RemoveContainer(id string, force bool) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if err := cli.ContainerRemove(ctx, id, container.RemoveOptions{Force: force, RemoveVolumes: false}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) CreateContainer(req ContainerCreateRequest) (string, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return "", err
	}
	imageRef := strings.TrimSpace(req.Image)
	if imageRef == "" {
		return "", apperr.New("invalid_params", "镜像不能为空")
	}
	exposed, portBindings, err := nat.ParsePortSpecs(req.Ports)
	if err != nil {
		return "", apperr.New("invalid_params", "端口映射格式无效: "+err.Error())
	}
	restart := req.RestartPolicy
	if restart == "" {
		restart = "unless-stopped"
	}
	config := &container.Config{
		Image:        imageRef,
		Env:          req.Env,
		ExposedPorts: exposed,
		Labels:       req.Labels,
	}
	if command := strings.TrimSpace(req.Command); command != "" {
		parts, splitErr := shlex.Split(command)
		if splitErr != nil {
			return "", apperr.New("invalid_params", "启动命令格式无效: "+splitErr.Error())
		}
		config.Cmd = strslice.StrSlice(parts)
	}
	hostConfig := &container.HostConfig{
		Binds:        req.Binds,
		PortBindings: portBindings,
		RestartPolicy: container.RestartPolicy{
			Name: container.RestartPolicyMode(restart),
		},
	}
	var networkingConfig *network.NetworkingConfig
	if networkName := strings.TrimSpace(req.Network); networkName != "" {
		hostConfig.NetworkMode = container.NetworkMode(networkName)
		networkingConfig = &network.NetworkingConfig{
			EndpointsConfig: map[string]*network.EndpointSettings{
				networkName: {},
			},
		}
	}
	created, err := cli.ContainerCreate(ctx, config, hostConfig, networkingConfig, nil, strings.TrimSpace(req.Name))
	if err != nil {
		return "", m.mapError(err)
	}
	if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		_ = cli.ContainerRemove(ctx, created.ID, container.RemoveOptions{Force: true})
		return "", m.mapError(err)
	}
	return created.ID, nil
}

func (m *Manager) RecreateContainer(id string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return "", err
	}
	info, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return "", m.mapError(err)
	}
	if info.Config == nil || info.HostConfig == nil {
		return "", apperr.New("docker_error", "无法读取容器配置")
	}
	if project := info.Config.Labels[composeProjectLabel]; project != "" {
		return "", apperr.New("invalid_params", "Compose 管理的容器请通过 Compose 更新")
	}
	originalName := strings.TrimPrefix(info.Name, "/")
	if originalName == "" {
		return "", apperr.New("docker_error", "无法确定容器名称")
	}
	wasRunning := info.State != nil && info.State.Running
	timeout := 10
	if wasRunning {
		if err := cli.ContainerStop(ctx, info.ID, container.StopOptions{Timeout: &timeout}); err != nil && !errdefs.IsNotFound(err) {
			return "", m.mapError(err)
		}
	}
	backupName := fmt.Sprintf("%s-xekipanel-old-%d", originalName, time.Now().UnixNano())
	if err := cli.ContainerRename(ctx, info.ID, backupName); err != nil {
		if wasRunning {
			_ = cli.ContainerStart(ctx, info.ID, container.StartOptions{})
		}
		return "", m.mapError(err)
	}
	restoreOld := func() {
		_ = cli.ContainerRename(ctx, info.ID, originalName)
		if wasRunning {
			_ = cli.ContainerStart(ctx, info.ID, container.StartOptions{})
		}
	}
	configCopy := *info.Config
	hostConfigCopy := *info.HostConfig
	created, err := cli.ContainerCreate(ctx, &configCopy, &hostConfigCopy, nil, nil, originalName)
	if err != nil {
		restoreOld()
		return "", m.mapError(err)
	}
	if wasRunning {
		if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
			_ = cli.ContainerRemove(ctx, created.ID, container.RemoveOptions{Force: true})
			restoreOld()
			return "", m.mapError(err)
		}
	}
	removeCtx, removeCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer removeCancel()
	if removeErr := cli.ContainerRemove(removeCtx, info.ID, container.RemoveOptions{Force: true}); removeErr != nil && m.logger != nil {
		// The replacement is already running; leave the backup container in place and log for manual cleanup.
		m.logger.Warn("failed to remove replaced container", "oldId", info.ID, "backupName", backupName, "error", removeErr)
	}
	return created.ID, nil
}
