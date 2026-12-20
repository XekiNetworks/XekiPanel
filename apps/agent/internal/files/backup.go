package files

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	backupArchiveIDPattern   = regexp.MustCompile(`^[a-f0-9]{32}$`)
	backupArchiveNamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,80}$`)
)

type BackupArchive struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}

type BackupArchiveChunk struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof"`
	Size int64  `json:"size"`
}

const backupArchiveChunkLimit = 512 * 1024

func (m *Manager) backupArchiveDir() string {
	return filepath.Join(filepath.Dir(m.trashDir), "backup-cache")
}

func (m *Manager) backupArchivePath(id string) (string, error) {
	if !backupArchiveIDPattern.MatchString(id) {
		return "", bad("invalid_params", "备份归档 ID 无效")
	}
	return filepath.Join(m.backupArchiveDir(), id+".tar.gz"), nil
}

func randomArchiveID() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func (m *Manager) CreateBackupArchive(rawPath, name string) (BackupArchive, error) {
	source, err := m.canonicalExisting(rawPath)
	if err != nil {
		return BackupArchive{}, err
	}
	info, err := os.Stat(source)
	if err != nil {
		return BackupArchive{}, mapOSError(err, "无法读取备份路径")
	}
	dir := m.backupArchiveDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return BackupArchive{}, bad("filesystem_error", "无法创建备份缓存目录")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = filepath.Base(source)
		if info.IsDir() {
			name += ".tar.gz"
		} else {
			name += ".tar.gz"
		}
	}
	if !strings.HasSuffix(strings.ToLower(name), ".tar.gz") {
		name += ".tar.gz"
	}
	if !backupArchiveNamePattern.MatchString(name) {
		return BackupArchive{}, bad("invalid_params", "备份名称仅允许字母、数字、点、下划线和短横线")
	}
	id, err := randomArchiveID()
	if err != nil {
		return BackupArchive{}, bad("filesystem_error", "无法生成备份 ID")
	}
	tmp, err := os.CreateTemp(dir, ".backup-*")
	if err != nil {
		return BackupArchive{}, bad("filesystem_error", "无法创建备份临时文件")
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if err := writeTarGz(tmp, source); err != nil {
		cleanup()
		return BackupArchive{}, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return BackupArchive{}, bad("filesystem_error", "写入备份归档失败")
	}
	if err := os.Chmod(tmpName, 0o600); err != nil {
		_ = os.Remove(tmpName)
		return BackupArchive{}, bad("filesystem_error", "设置备份归档权限失败")
	}
	finalPath, _ := m.backupArchivePath(id)
	if err := os.Rename(tmpName, finalPath); err != nil {
		_ = os.Remove(tmpName)
		return BackupArchive{}, bad("filesystem_error", "保存备份归档失败")
	}
	stat, err := os.Stat(finalPath)
	if err != nil {
		_ = os.Remove(finalPath)
		return BackupArchive{}, bad("filesystem_error", "读取备份归档信息失败")
	}
	return BackupArchive{ID: id, Name: name, Size: stat.Size()}, nil
}

func (m *Manager) ReadBackupArchiveChunk(id string, offset, length int64) (BackupArchiveChunk, error) {
	path, err := m.backupArchivePath(id)
	if err != nil {
		return BackupArchiveChunk{}, err
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return BackupArchiveChunk{}, bad("not_found", "备份归档不存在或已过期")
	}
	if err != nil {
		return BackupArchiveChunk{}, bad("filesystem_error", "无法读取备份归档")
	}
	if offset < 0 || length <= 0 || offset > info.Size() {
		return BackupArchiveChunk{}, bad("invalid_params", "读取范围无效")
	}
	if length > backupArchiveChunkLimit {
		length = backupArchiveChunkLimit
	}
	file, err := os.Open(path)
	if err != nil {
		return BackupArchiveChunk{}, bad("filesystem_error", "无法读取备份归档")
	}
	defer file.Close()
	buf := make([]byte, length)
	n, readErr := file.ReadAt(buf, offset)
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		return BackupArchiveChunk{}, bad("filesystem_error", "读取备份归档失败")
	}
	return BackupArchiveChunk{
		Data: encodeBase64(buf[:n]),
		EOF:  offset+int64(n) >= info.Size(),
		Size: info.Size(),
	}, nil
}

func (m *Manager) DeleteBackupArchive(id string) error {
	path, err := m.backupArchivePath(id)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return bad("filesystem_error", "无法删除备份归档")
	}
	return nil
}
