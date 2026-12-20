package docker

import (
	"bufio"
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/volume"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

type Image struct {
	ID         string   `json:"id"`
	RepoTags   []string `json:"repoTags"`
	Size       int64    `json:"size"`
	CreatedAt  int64    `json:"createdAt"`
	Containers int64    `json:"containers"`
}

func (m *Manager) ListImages() ([]Image, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return nil, err
	}
	list, err := cli.ImageList(ctx, image.ListOptions{})
	if err != nil {
		return nil, m.mapError(err)
	}
	items := make([]Image, 0, len(list))
	for _, summary := range list {
		tags := summary.RepoTags
		if tags == nil {
			tags = []string{}
		}
		items = append(items, Image{
			ID:         summary.ID,
			RepoTags:   tags,
			Size:       summary.Size,
			CreatedAt:  summary.Created * 1000,
			Containers: summary.Containers,
		})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].CreatedAt > items[j].CreatedAt })
	return items, nil
}

func (m *Manager) PullImage(ref string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return apperr.New("invalid_params", "镜像名称不能为空")
	}
	cli, err := m.client()
	if err != nil {
		return err
	}
	// Pulls legitimately exceed the quick-operation timeout; the caller's Socket.IO ack timeout is longer.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	reader, err := cli.ImagePull(ctx, ref, image.PullOptions{})
	if err != nil {
		return m.mapError(err)
	}
	defer reader.Close()
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var pullError string
	for scanner.Scan() {
		var message struct {
			Error       string `json:"error"`
			ErrorDetail struct {
				Message string `json:"message"`
			} `json:"errorDetail"`
		}
		if json.Unmarshal(scanner.Bytes(), &message) != nil {
			continue
		}
		if message.Error != "" {
			pullError = message.Error
		} else if message.ErrorDetail.Message != "" && message.Error == "" {
			// Docker may emit progress messages alongside an error; only the top-level error is authoritative.
			continue
		}
	}
	if err := scanner.Err(); err != nil && ctx.Err() == nil {
		return m.mapError(err)
	}
	if ctx.Err() != nil {
		return apperr.New("docker_unavailable", "镜像拉取超时或已取消")
	}
	if pullError != "" {
		return apperr.New("docker_error", "拉取镜像失败: "+pullError)
	}
	return nil
}

func (m *Manager) RemoveImage(id string, force bool) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if _, err := cli.ImageRemove(ctx, id, image.RemoveOptions{Force: force, PruneChildren: true}); err != nil {
		return m.mapError(err)
	}
	return nil
}

type Network struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Scope      string `json:"scope"`
	Internal   bool   `json:"internal"`
	Attachable bool   `json:"attachable"`
	Containers int    `json:"containers"`
	Created    int64  `json:"created"`
}

func (m *Manager) ListNetworks() ([]Network, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return nil, err
	}
	list, err := cli.NetworkList(ctx, network.ListOptions{})
	if err != nil {
		return nil, m.mapError(err)
	}
	items := make([]Network, 0, len(list))
	for _, summary := range list {
		items = append(items, Network{
			ID:         summary.ID,
			Name:       summary.Name,
			Driver:     summary.Driver,
			Scope:      summary.Scope,
			Internal:   summary.Internal,
			Attachable: summary.Attachable,
			Containers: len(summary.Containers),
			Created:    summary.Created.UnixMilli(),
		})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

func (m *Manager) CreateNetwork(name, driver string, internal bool) (string, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return "", err
	}
	existing, err := cli.NetworkList(ctx, network.ListOptions{Filters: filters.NewArgs(filters.Arg("name", name))})
	if err != nil {
		return "", m.mapError(err)
	}
	for _, item := range existing {
		if item.Name == name {
			return "", apperr.New("already_exists", "同名网络已存在")
		}
	}
	if driver == "" {
		driver = "bridge"
	}
	created, err := cli.NetworkCreate(ctx, name, network.CreateOptions{Driver: driver, Internal: internal})
	if err != nil {
		return "", m.mapError(err)
	}
	return created.ID, nil
}

func (m *Manager) RemoveNetwork(id string) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if err := cli.NetworkRemove(ctx, id); err != nil {
		return m.mapError(err)
	}
	return nil
}

type Volume struct {
	Name       string            `json:"name"`
	Driver     string            `json:"driver"`
	Mountpoint string            `json:"mountpoint"`
	CreatedAt  string            `json:"createdAt"`
	Labels     map[string]string `json:"labels"`
}

func (m *Manager) ListVolumes() ([]Volume, error) {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return nil, err
	}
	response, err := cli.VolumeList(ctx, volume.ListOptions{})
	if err != nil {
		return nil, m.mapError(err)
	}
	items := make([]Volume, 0, len(response.Volumes))
	for _, item := range response.Volumes {
		if item == nil {
			continue
		}
		labels := item.Labels
		if labels == nil {
			labels = map[string]string{}
		}
		items = append(items, Volume{
			Name:       item.Name,
			Driver:     item.Driver,
			Mountpoint: item.Mountpoint,
			CreatedAt:  item.CreatedAt,
			Labels:     labels,
		})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

func (m *Manager) CreateVolume(name, driver string) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if driver == "" {
		driver = "local"
	}
	if _, err := cli.VolumeCreate(ctx, volume.CreateOptions{Name: name, Driver: driver}); err != nil {
		return m.mapError(err)
	}
	return nil
}

func (m *Manager) RemoveVolume(name string, force bool) error {
	ctx, cancel := m.quickContext()
	defer cancel()
	cli, err := m.client()
	if err != nil {
		return err
	}
	if err := cli.VolumeRemove(ctx, name, force); err != nil {
		return m.mapError(err)
	}
	return nil
}
