package files

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

var trashIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

const trashShardName = ".xekipanel-trash"

func deviceOfPath(path string) (uint64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, errors.New("unsupported stat type")
	}
	return uint64(stat.Dev), nil
}

func isTrashShardPath(path string) bool {
	for _, part := range strings.Split(filepath.Clean(path), string(filepath.Separator)) {
		if part == trashShardName {
			return true
		}
	}
	return false
}

type TrashEntry struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	OriginalPath string `json:"originalPath"`
	DeletedAt    int64  `json:"deletedAt"`
	Type         string `json:"type"`
	Size         int64  `json:"size"`
}

type trashMeta struct {
	Name         string `json:"name"`
	OriginalPath string `json:"originalPath"`
	DeletedAt    int64  `json:"deletedAt"`
	Type         string `json:"type"`
	Size         int64  `json:"size"`
	PayloadPath  string `json:"payloadPath,omitempty"`
}

var trashMu sync.Mutex

func (m *Manager) insideTrash(path string) bool {
	return path == m.trashDir || strings.HasPrefix(path, m.trashDir+string(filepath.Separator))
}

func (m *Manager) Delete(raw string) (TrashEntry, error) {
	clean, err := m.canonicalExisting(raw)
	if err != nil {
		return TrashEntry{}, err
	}
	if clean == m.root || m.insideTrash(clean) {
		return TrashEntry{}, bad("permission_denied", "不能删除该目录")
	}
	entry, err := m.statEntry(clean)
	if err != nil {
		return TrashEntry{}, err
	}
	trashMu.Lock()
	defer trashMu.Unlock()
	if strings.HasPrefix(m.trashDir, clean+string(filepath.Separator)) || m.hasTrashPayloadUnder(clean) {
		return TrashEntry{}, bad("permission_denied", "目录包含回收站数据，无法删除")
	}

	id := randomID("t")
	entryDir := filepath.Join(m.trashDir, id)
	payload := filepath.Join(entryDir, "payload")
	if err := os.MkdirAll(entryDir, 0o700); err != nil {
		return TrashEntry{}, mapOSError(err, "无法创建回收站条目")
	}
	cleanup := func() { _ = os.RemoveAll(entryDir) }
	meta := trashMeta{
		Name:         entry.Name,
		OriginalPath: clean,
		DeletedAt:    time.Now().UnixMilli(),
		Type:         entry.Type,
		Size:         entry.Size,
	}
	moved := false
	if err := m.renamePath(clean, payload); err == nil {
		moved = true
	} else if !isCrossDevice(err) {
		cleanup()
		return TrashEntry{}, mapOSError(err, "移动文件失败")
	} else {
		// Trash lives on another filesystem: move the payload to a hidden same-filesystem shard instead of
		// copying an arbitrarily large directory through the central trash directory.
		if shardRoot, shardErr := m.resolveTrashShardRoot(clean); shardErr == nil {
			shardEntryDir := filepath.Join(shardRoot, id)
			if mkErr := os.MkdirAll(shardEntryDir, 0o700); mkErr == nil {
				shardPayload := filepath.Join(shardEntryDir, "payload")
				if renameErr := m.renamePath(clean, shardPayload); renameErr == nil {
					payload = shardPayload
					meta.PayloadPath = shardPayload
					moved = true
				} else {
					_ = os.RemoveAll(shardEntryDir)
				}
			}
		}
		if !moved {
			if err := movePath(clean, payload); err != nil {
				cleanup()
				return TrashEntry{}, err
			}
			moved = true
		}
	}
	if !moved {
		cleanup()
		return TrashEntry{}, bad("filesystem_error", "移动文件失败")
	}
	rawMeta, _ := json.Marshal(meta)
	if err := os.WriteFile(filepath.Join(entryDir, "meta.json"), rawMeta, 0o600); err != nil {
		_ = movePath(payload, clean)
		cleanup()
		if meta.PayloadPath != "" {
			_ = os.RemoveAll(filepath.Dir(meta.PayloadPath))
		}
		return TrashEntry{}, mapOSError(err, "无法写入回收站元数据")
	}
	return TrashEntry{
		ID:           id,
		Name:         meta.Name,
		OriginalPath: meta.OriginalPath,
		DeletedAt:    meta.DeletedAt,
		Type:         meta.Type,
		Size:         meta.Size,
	}, nil
}

func (m *Manager) resolveTrashShardRoot(clean string) (string, error) {
	dev, err := m.deviceOf(clean)
	if err != nil {
		return "", err
	}
	mountPoint := clean
	for {
		parent := filepath.Dir(mountPoint)
		if parent == mountPoint {
			break
		}
		parentDev, statErr := m.deviceOf(parent)
		if statErr != nil || parentDev != dev {
			break
		}
		mountPoint = parent
	}
	candidates := []string{
		filepath.Join(mountPoint, trashShardName),
		filepath.Join(filepath.Dir(clean), trashShardName),
	}
	for _, candidate := range candidates {
		if candidate == clean || strings.HasPrefix(candidate, clean+string(filepath.Separator)) {
			continue
		}
		if mkErr := os.MkdirAll(candidate, 0o700); mkErr != nil {
			continue
		}
		candidateDev, devErr := m.deviceOf(candidate)
		if devErr != nil || candidateDev != dev {
			continue
		}
		info, statErr := os.Stat(candidate)
		if statErr != nil || !info.IsDir() {
			continue
		}
		return candidate, nil
	}
	return "", bad("filesystem_error", "无法创建同文件系统回收站")
}

func (m *Manager) hasTrashPayloadUnder(clean string) bool {
	dirs, err := os.ReadDir(m.trashDir)
	if err != nil {
		return false
	}
	for _, dir := range dirs {
		if !dir.IsDir() || !trashIDPattern.MatchString(dir.Name()) {
			continue
		}
		meta, _, metaErr := m.readTrashEntry(dir.Name())
		if metaErr != nil || meta.PayloadPath == "" {
			continue
		}
		if meta.PayloadPath == clean || strings.HasPrefix(meta.PayloadPath, clean+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func trashPayloadPath(meta trashMeta, entryDir string) string {
	if meta.PayloadPath != "" {
		return meta.PayloadPath
	}
	return filepath.Join(entryDir, "payload")
}

func removeTrashEntryDirs(meta trashMeta, entryDir string) error {
	if err := os.RemoveAll(entryDir); err != nil {
		return err
	}
	if meta.PayloadPath != "" {
		shardDir := filepath.Dir(meta.PayloadPath)
		if shardDir != entryDir {
			if err := os.RemoveAll(shardDir); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *Manager) readTrashEntry(id string) (trashMeta, string, error) {
	if !trashIDPattern.MatchString(id) {
		return trashMeta{}, "", bad("invalid_params", "回收站条目无效")
	}
	entryDir := filepath.Join(m.trashDir, id)
	raw, err := os.ReadFile(filepath.Join(entryDir, "meta.json"))
	if err != nil {
		return trashMeta{}, "", mapOSError(err, "回收站条目不存在")
	}
	var meta trashMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return trashMeta{}, "", bad("corrupt_entry", "回收站条目已损坏")
	}
	return meta, entryDir, nil
}

func (m *Manager) ListTrash() ([]TrashEntry, error) {
	trashMu.Lock()
	defer trashMu.Unlock()
	dirs, err := os.ReadDir(m.trashDir)
	if err != nil {
		return []TrashEntry{}, nil
	}
	items := make([]TrashEntry, 0, len(dirs))
	for _, dir := range dirs {
		if !dir.IsDir() || !trashIDPattern.MatchString(dir.Name()) {
			continue
		}
		meta, _, err := m.readTrashEntry(dir.Name())
		if err != nil {
			continue
		}
		if _, err := os.Lstat(trashPayloadPath(meta, filepath.Join(m.trashDir, dir.Name()))); err != nil {
			continue
		}
		items = append(items, TrashEntry{
			ID:           dir.Name(),
			Name:         meta.Name,
			OriginalPath: meta.OriginalPath,
			DeletedAt:    meta.DeletedAt,
			Type:         meta.Type,
			Size:         meta.Size,
		})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].DeletedAt > items[j].DeletedAt })
	return items, nil
}

func (m *Manager) RestoreTrash(id string, overwrite bool) (Entry, error) {
	trashMu.Lock()
	defer trashMu.Unlock()
	meta, entryDir, err := m.readTrashEntry(id)
	if err != nil {
		return Entry{}, err
	}
	target, err := m.canonicalForCreate(meta.OriginalPath)
	if err != nil {
		return Entry{}, err
	}
	if m.insideTrash(target) || target == m.root {
		return Entry{}, bad("permission_denied", "不能还原到该位置")
	}
	if _, err := os.Lstat(target); err == nil {
		if !overwrite {
			return Entry{}, bad("target_exists", "原位置已存在同名文件")
		}
		if err := os.RemoveAll(target); err != nil {
			return Entry{}, mapOSError(err, "无法覆盖原位置文件")
		}
	}
	payload := trashPayloadPath(meta, entryDir)
	if _, err := os.Lstat(payload); err != nil {
		return Entry{}, mapOSError(err, "回收站条目不存在")
	}
	if err := movePath(payload, target); err != nil {
		return Entry{}, err
	}
	_ = removeTrashEntryDirs(meta, entryDir)
	return m.statEntry(target)
}

func (m *Manager) DeleteTrash(id string) error {
	trashMu.Lock()
	defer trashMu.Unlock()
	meta, entryDir, err := m.readTrashEntry(id)
	if err != nil {
		return err
	}
	if err := removeTrashEntryDirs(meta, entryDir); err != nil {
		return mapOSError(err, "删除回收站条目失败")
	}
	return nil
}

func (m *Manager) EmptyTrash() error {
	trashMu.Lock()
	defer trashMu.Unlock()
	dirs, err := os.ReadDir(m.trashDir)
	if err != nil {
		return nil
	}
	for _, dir := range dirs {
		if dir.IsDir() && trashIDPattern.MatchString(dir.Name()) {
			meta, entryDir, metaErr := m.readTrashEntry(dir.Name())
			if metaErr == nil {
				_ = removeTrashEntryDirs(meta, entryDir)
			} else {
				_ = os.RemoveAll(filepath.Join(m.trashDir, dir.Name()))
			}
		}
	}
	return nil
}

func movePath(src, dst string) error {
	if err := os.Rename(src, dst); err == nil {
		return nil
	} else if !isCrossDevice(err) {
		return mapOSError(err, "移动文件失败")
	}
	if err := copyPath(src, dst); err != nil {
		return err
	}
	if err := os.RemoveAll(src); err != nil {
		_ = os.RemoveAll(dst)
		return mapOSError(err, "移除源路径失败")
	}
	return nil
}

func isCrossDevice(err error) bool {
	return errors.Is(err, syscall.EXDEV)
}

func copyPath(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return mapOSError(err, "读取源路径失败")
	}
	mode := info.Mode()
	switch {
	case mode&os.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return mapOSError(err, "读取符号链接失败")
		}
		if err := os.Symlink(target, dst); err != nil {
			return mapOSError(err, "创建符号链接失败")
		}
		return nil
	case mode.IsDir():
		if err := os.MkdirAll(dst, mode.Perm()); err != nil {
			return mapOSError(err, "创建目录失败")
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return mapOSError(err, "读取目录失败")
		}
		for _, entry := range entries {
			if err := copyPath(filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name())); err != nil {
				return err
			}
		}
		_ = os.Chmod(dst, mode.Perm())
		return nil
	case mode.IsRegular():
		in, err := os.Open(src)
		if err != nil {
			return mapOSError(err, "读取源文件失败")
		}
		defer in.Close()
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode.Perm())
		if err != nil {
			return mapOSError(err, "创建目标文件失败")
		}
		if _, err := io.Copy(out, in); err != nil {
			_ = out.Close()
			return mapOSError(err, "复制文件失败")
		}
		if err := out.Close(); err != nil {
			return mapOSError(err, "写入目标文件失败")
		}
		_ = os.Chmod(dst, mode.Perm())
		return nil
	default:
		return bad("unsupported_type", "不支持移动该类型文件")
	}
}
