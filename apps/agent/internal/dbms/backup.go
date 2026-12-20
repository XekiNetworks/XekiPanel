package dbms

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/pkg/stdcopy"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
)

var containerNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$`)

func (m *Manager) backupFileName(dir, database string, now time.Time) string {
	base := now.UTC().Format("20060102-150405") + "-" + database
	name := base + ".sql.gz"
	for i := 1; ; i++ {
		if _, err := os.Stat(filepath.Join(dir, name)); errors.Is(err, os.ErrNotExist) {
			return name
		}
		name = base + "-" + strconv.Itoa(i) + ".sql.gz"
	}
}

func dumpSpec(c Connection, containerMode bool, database string) (cmd []string, env []string) {
	host := c.Host
	port := strconv.Itoa(c.Port)
	if containerMode {
		host = "127.0.0.1"
		port = strconv.Itoa(defaultPorts[c.Engine])
	}
	if c.Engine == "postgres" {
		cmd = []string{"pg_dump", "-h", host, "-p", port, "-U", c.Username, "-d", database, "--clean", "--if-exists", "--no-owner"}
		env = []string{"PGPASSWORD=" + c.Password}
		return cmd, env
	}
	cmd = []string{"mysqldump", "-h", host, "-P", port, "-u", c.Username, "--single-transaction", "--quick", "--routines", "--triggers", "--databases", database}
	env = []string{"MYSQL_PWD=" + c.Password}
	return cmd, env
}

func (m *Manager) dumpViaDocker(ctx context.Context, c Connection, containerName, database string, gz *gzip.Writer) error {
	cli, err := m.docker()
	if err != nil {
		return err
	}
	cmd, env := dumpSpec(c, true, database)
	created, err := cli.ContainerExecCreate(ctx, containerName, container.ExecOptions{
		Cmd:          cmd,
		Env:          env,
		AttachStdout: true,
		AttachStderr: true,
	})
	if err != nil {
		return mapDockerError(err)
	}
	attach, err := cli.ContainerExecAttach(ctx, created.ID, container.ExecAttachOptions{})
	if err != nil {
		return mapDockerError(err)
	}
	defer attach.Close()
	var stderr bytes.Buffer
	if _, err := stdcopy.StdCopy(gz, &stderr, attach.Reader); err != nil && ctx.Err() == nil {
		return apperr.New("backup_failed", "读取备份输出失败: "+truncate(err.Error(), 300))
	}
	inspect, inspectErr := cli.ContainerExecInspect(ctx, created.ID)
	if inspectErr != nil {
		if ctx.Err() != nil {
			return apperr.New("backup_timeout", "备份执行超时")
		}
		return mapDockerError(inspectErr)
	}
	if inspect.ExitCode != 0 {
		message := truncate(stderr.String(), 600)
		if message == "" {
			message = fmt.Sprintf("退出码 %d", inspect.ExitCode)
		}
		return apperr.New("backup_failed", "备份失败: "+message)
	}
	return nil
}

func (m *Manager) dumpViaCLI(ctx context.Context, c Connection, database string, gz *gzip.Writer) error {
	cmdArgs, env := dumpSpec(c, false, database)
	binary, err := exec.LookPath(cmdArgs[0])
	if err != nil {
		return apperr.New("backup_tool_missing", "节点未安装 "+cmdArgs[0]+"，无法备份外部实例；请安装客户端工具或使用面板创建的 Docker 实例")
	}
	cmd := exec.CommandContext(ctx, binary, cmdArgs[1:]...)
	cmd.Env = append(os.Environ(), env...)
	var stderr bytes.Buffer
	cmd.Stdout = gz
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return apperr.New("backup_timeout", "备份执行超时")
		}
		message := truncate(stderr.String(), 600)
		if message == "" {
			message = truncate(err.Error(), 300)
		}
		return apperr.New("backup_failed", "备份失败: "+message)
	}
	return nil
}

func (m *Manager) CreateBackup(instanceID string, c Connection, containerName, database string) (BackupInfo, error) {
	if err := m.enabled(); err != nil {
		return BackupInfo{}, err
	}
	if err := validateConnection(c); err != nil {
		return BackupInfo{}, err
	}
	if c.Engine == "redis" {
		return BackupInfo{}, apperr.New("unsupported", "Redis 实例暂不支持逻辑备份")
	}
	if err := validateIdentifier(database); err != nil {
		return BackupInfo{}, err
	}
	containerName = strings.TrimSpace(containerName)
	if containerName != "" && !containerNamePattern.MatchString(containerName) {
		return BackupInfo{}, apperr.New("invalid_params", "容器名称无效")
	}
	dir, err := m.instanceBackupDir(instanceID)
	if err != nil {
		return BackupInfo{}, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return BackupInfo{}, apperr.New("filesystem_error", "无法创建备份目录")
	}
	now := time.Now()
	name := m.backupFileName(dir, database, now)
	finalPath := filepath.Join(dir, name)
	tmp, err := os.CreateTemp(dir, ".backup-*")
	if err != nil {
		return BackupInfo{}, apperr.New("filesystem_error", "无法创建备份文件")
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	gz := gzip.NewWriter(tmp)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	if containerName != "" {
		err = m.dumpViaDocker(ctx, c, containerName, database, gz)
	} else {
		err = m.dumpViaCLI(ctx, c, database, gz)
	}
	if err != nil {
		_ = gz.Close()
		cleanup()
		return BackupInfo{}, err
	}
	if err := gz.Close(); err != nil {
		cleanup()
		return BackupInfo{}, apperr.New("backup_failed", "写入备份文件失败: "+err.Error())
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return BackupInfo{}, apperr.New("backup_failed", "写入备份文件失败: "+err.Error())
	}
	if err := os.Chmod(tmpName, 0o600); err != nil {
		_ = os.Remove(tmpName)
		return BackupInfo{}, apperr.New("filesystem_error", "无法设置备份文件权限")
	}
	if err := os.Rename(tmpName, finalPath); err != nil {
		_ = os.Remove(tmpName)
		return BackupInfo{}, apperr.New("filesystem_error", "无法保存备份文件")
	}
	info, _ := os.Stat(finalPath)
	size := int64(0)
	if info != nil {
		size = info.Size()
	}
	return BackupInfo{Name: name, Size: size, CreatedAt: now.UnixMilli()}, nil
}
