package files

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

const maxChunkSize = 512 * 1024

type Entry struct {
	Name       string  `json:"name"`
	Path       string  `json:"path"`
	Type       string  `json:"type"`
	Size       int64   `json:"size"`
	Mode       string  `json:"mode"`
	Owner      string  `json:"owner"`
	Group      string  `json:"group"`
	UID        uint32  `json:"uid"`
	GID        uint32  `json:"gid"`
	ModifiedAt int64   `json:"modifiedAt"`
	Target     *string `json:"target"`
}

type ListResult struct {
	Path    string  `json:"path"`
	Parent  *string `json:"parent"`
	Entries []Entry `json:"entries"`
	Total   int     `json:"total"`
}

type Meta struct {
	Root         string `json:"root"`
	MaxEditBytes int64  `json:"maxEditBytes"`
}

type ReadResult struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"`
	Mode       string `json:"mode"`
}

type WriteResult struct {
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"`
}

type ArchiveResult struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

type ExtractResult struct {
	Path    string `json:"path"`
	Entries int    `json:"entries"`
}

type DownloadInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

type DownloadChunk struct {
	Data string `json:"data"`
	EOF  bool   `json:"eof"`
}

type uploadSession struct {
	path      string
	tmp       string
	file      *os.File
	offset    int64
	overwrite bool
}

type Manager struct {
	root         string
	rootReal     string
	trashDir     string
	maxEditBytes int64
	deviceOf     func(string) (uint64, error)
	renamePath   func(string, string) error

	uploadMu sync.Mutex
	uploads  map[string]*uploadSession

	idMu    sync.Mutex
	uidName map[uint32]string
	gidName map[uint32]string
}

func NewManager(cfg config.FilesConfig) (*Manager, error) {
	root := filepath.Clean(cfg.Root)
	if !filepath.IsAbs(root) {
		return nil, fmt.Errorf("files.root must be absolute")
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("files.root %q is not an accessible directory", root)
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, fmt.Errorf("resolve files.root: %w", err)
	}
	trashDir := filepath.Clean(cfg.TrashDir)
	if !filepath.IsAbs(trashDir) {
		return nil, fmt.Errorf("files.trash_dir must be absolute")
	}
	if err := os.MkdirAll(trashDir, 0o700); err != nil {
		return nil, fmt.Errorf("create trash dir: %w", err)
	}
	if cfg.MaxEditBytes < 1024 {
		return nil, fmt.Errorf("files.max_edit_bytes is too small")
	}
	return &Manager{
		root:         root,
		rootReal:     realRoot,
		trashDir:     trashDir,
		maxEditBytes: cfg.MaxEditBytes,
		deviceOf:     deviceOfPath,
		renamePath:   os.Rename,
		uploads:      make(map[string]*uploadSession),
		uidName:      make(map[uint32]string),
		gidName:      make(map[uint32]string),
	}, nil
}

func (m *Manager) Meta() Meta {
	return Meta{Root: m.root, MaxEditBytes: m.maxEditBytes}
}

func bad(code, message string) error { return apperr.New(code, message) }

func cleanAbsolute(raw string) (string, error) {
	if raw == "" || strings.ContainsRune(raw, 0) || !filepath.IsAbs(raw) {
		return "", bad("invalid_path", "路径必须是绝对路径")
	}
	return filepath.Clean(raw), nil
}

func (m *Manager) within(real string) bool {
	if m.rootReal == string(filepath.Separator) {
		return filepath.IsAbs(real)
	}
	return real == m.rootReal || strings.HasPrefix(real, m.rootReal+string(filepath.Separator))
}

// ensureWithin checks the path as requested (before symlink resolution) and the nearest existing
// ancestor after resolution, so a symlink cannot be used to escape a configured files.root.
func (m *Manager) ensureWithin(clean string) error {
	if m.root == string(filepath.Separator) {
		return nil
	}
	if clean != m.root && !strings.HasPrefix(clean, m.root+string(filepath.Separator)) {
		return bad("permission_denied", "路径超出允许访问的根目录")
	}
	probe := clean
	for {
		real, err := filepath.EvalSymlinks(probe)
		if err == nil {
			if !m.within(real) {
				return bad("permission_denied", "路径超出允许访问的根目录")
			}
			return nil
		}
		if !os.IsNotExist(err) {
			return bad("permission_denied", "无法解析路径")
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			return bad("permission_denied", "无法解析路径")
		}
		probe = parent
	}
}

func (m *Manager) canonicalExisting(raw string) (string, error) {
	clean, err := cleanAbsolute(raw)
	if err != nil {
		return "", err
	}
	if err := m.ensureWithin(clean); err != nil {
		return "", err
	}
	if isTrashShardPath(clean) {
		return "", bad("permission_denied", "不能访问回收站内部目录")
	}
	if _, err := os.Lstat(clean); err != nil {
		return "", mapOSError(err, "目标不存在")
	}
	return clean, nil
}

func (m *Manager) canonicalForCreate(raw string) (string, error) {
	clean, err := cleanAbsolute(raw)
	if err != nil {
		return "", err
	}
	if err := m.ensureWithin(clean); err != nil {
		return "", err
	}
	if isTrashShardPath(clean) {
		return "", bad("permission_denied", "不能访问回收站内部目录")
	}
	parent := filepath.Dir(clean)
	parentReal, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return "", bad("parent_not_found", "目标目录不存在")
	}
	if !m.within(parentReal) {
		return "", bad("permission_denied", "路径超出允许访问的根目录")
	}
	return clean, nil
}

// realExisting resolves symlinks for content operations; the returned path is guaranteed inside the root.
func (m *Manager) realExisting(raw string) (string, error) {
	clean, err := m.canonicalExisting(raw)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", mapOSError(err, "无法解析路径")
	}
	if !m.within(real) {
		return "", bad("permission_denied", "路径超出允许访问的根目录")
	}
	return real, nil
}

func mapOSError(err error, fallback string) error {
	if err == nil {
		return nil
	}
	if appErr, ok := apperr.From(err); ok {
		return appErr
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return bad("not_found", fallback)
	case errors.Is(err, os.ErrPermission):
		return bad("permission_denied", "权限不足")
	case errors.Is(err, syscall.ENOTEMPTY), errors.Is(err, syscall.EEXIST):
		return bad("already_exists", "目标已存在或目录非空")
	case errors.Is(err, syscall.EXDEV):
		return bad("cross_device", "不支持跨设备操作")
	case errors.Is(err, syscall.ENOSPC):
		return bad("no_space", "磁盘空间不足")
	case errors.Is(err, syscall.EROFS):
		return bad("read_only", "只读文件系统")
	case errors.Is(err, syscall.EISDIR):
		return bad("is_dir", "目标是目录")
	case errors.Is(err, syscall.ENOTDIR):
		return bad("not_dir", "目标不是目录")
	default:
		return bad("filesystem_error", err.Error())
	}
}

func (m *Manager) ownerName(uid uint32) string {
	m.idMu.Lock()
	if name, ok := m.uidName[uid]; ok {
		m.idMu.Unlock()
		return name
	}
	m.idMu.Unlock()
	name := strconv.FormatUint(uint64(uid), 10)
	if looked, err := user.LookupId(name); err == nil && looked.Username != "" {
		name = looked.Username
	}
	m.idMu.Lock()
	m.uidName[uid] = name
	m.idMu.Unlock()
	return name
}

func (m *Manager) groupName(gid uint32) string {
	m.idMu.Lock()
	if name, ok := m.gidName[gid]; ok {
		m.idMu.Unlock()
		return name
	}
	m.idMu.Unlock()
	name := strconv.FormatUint(uint64(gid), 10)
	if looked, err := user.LookupGroupId(name); err == nil && looked.Name != "" {
		name = looked.Name
	}
	m.idMu.Lock()
	m.gidName[gid] = name
	m.idMu.Unlock()
	return name
}

func entryType(mode os.FileMode) string {
	switch {
	case mode.IsDir():
		return "dir"
	case mode&os.ModeSymlink != 0:
		return "symlink"
	case mode.IsRegular():
		return "file"
	default:
		return "other"
	}
}

func (m *Manager) makeEntry(path string, info os.FileInfo) Entry {
	entry := Entry{
		Name:       filepath.Base(path),
		Path:       path,
		Type:       entryType(info.Mode()),
		Size:       info.Size(),
		Mode:       fmt.Sprintf("%04o", info.Mode().Perm()),
		ModifiedAt: info.ModTime().UnixMilli(),
	}
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		entry.UID = stat.Uid
		entry.GID = stat.Gid
		entry.Owner = m.ownerName(stat.Uid)
		entry.Group = m.groupName(stat.Gid)
	}
	if entry.Type == "symlink" {
		if target, err := os.Readlink(path); err == nil {
			entry.Target = &target
		}
	}
	if entry.Type == "dir" {
		entry.Size = 0
	}
	return entry
}

func (m *Manager) statEntry(path string) (Entry, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return Entry{}, mapOSError(err, "无法读取文件信息")
	}
	return m.makeEntry(path, info), nil
}

func (m *Manager) List(raw string) (ListResult, error) {
	clean, err := m.canonicalExisting(raw)
	if err != nil {
		return ListResult{}, err
	}
	info, err := os.Lstat(clean)
	if err != nil {
		return ListResult{}, mapOSError(err, "目录不存在")
	}
	if !info.IsDir() {
		return ListResult{}, bad("not_dir", "目标不是目录")
	}
	dirEntries, err := os.ReadDir(clean)
	if err != nil {
		return ListResult{}, mapOSError(err, "无法读取目录")
	}
	entries := make([]Entry, 0, len(dirEntries))
	for _, dirEntry := range dirEntries {
		if dirEntry.Name() == trashShardName {
			continue
		}
		info, err := dirEntry.Info()
		if err != nil {
			continue
		}
		entries = append(entries, m.makeEntry(filepath.Join(clean, dirEntry.Name()), info))
	}
	sort.SliceStable(entries, func(i, j int) bool {
		di, dj := entries[i].Type == "dir", entries[j].Type == "dir"
		if di != dj {
			return di
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	var parent *string
	if clean != m.root {
		p := filepath.Dir(clean)
		parent = &p
	}
	return ListResult{Path: clean, Parent: parent, Entries: entries, Total: len(entries)}, nil
}

func parseMode(mode string) (os.FileMode, error) {
	if mode == "" {
		return 0o755, nil
	}
	if len(mode) < 3 || len(mode) > 4 {
		return 0, bad("invalid_mode", "权限格式无效，应为八进制 3–4 位")
	}
	value, err := strconv.ParseUint(mode, 8, 32)
	if err != nil || value > 0o7777 {
		return 0, bad("invalid_mode", "权限格式无效，应为八进制 3–4 位")
	}
	return os.FileMode(value), nil
}

func (m *Manager) Mkdir(raw, mode string) (Entry, error) {
	clean, err := m.canonicalForCreate(raw)
	if err != nil {
		return Entry{}, err
	}
	if _, err := os.Lstat(clean); err == nil {
		return Entry{}, bad("already_exists", "目标已存在")
	}
	perm, err := parseMode(mode)
	if err != nil {
		return Entry{}, err
	}
	if err := os.Mkdir(clean, perm); err != nil {
		return Entry{}, mapOSError(err, "创建目录失败")
	}
	// Mkdir is subject to umask; apply the requested mode explicitly.
	_ = os.Chmod(clean, perm)
	return m.statEntry(clean)
}

func (m *Manager) CreateFile(raw string) (Entry, error) {
	clean, err := m.canonicalForCreate(raw)
	if err != nil {
		return Entry{}, err
	}
	file, err := os.OpenFile(clean, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return Entry{}, mapOSError(err, "创建文件失败")
	}
	_ = file.Close()
	return m.statEntry(clean)
}

func (m *Manager) Rename(fromRaw, toRaw string) (Entry, error) {
	from, err := m.canonicalExisting(fromRaw)
	if err != nil {
		return Entry{}, err
	}
	to, err := m.canonicalForCreate(toRaw)
	if err != nil {
		return Entry{}, err
	}
	if from == m.root || from == m.trashDir || isTrashShardPath(from) || isTrashShardPath(to) {
		return Entry{}, bad("permission_denied", "不能移动该目录")
	}
	if from == to {
		return m.statEntry(from)
	}
	if _, err := os.Lstat(to); err == nil {
		return Entry{}, bad("target_exists", "目标名称已存在")
	}
	if err := os.Rename(from, to); err != nil {
		return Entry{}, mapOSError(err, "重命名失败")
	}
	return m.statEntry(to)
}

func (m *Manager) Chmod(raw, mode string, recursive bool) error {
	real, err := m.realExisting(raw)
	if err != nil {
		return err
	}
	perm, err := parseMode(mode)
	if err != nil {
		return err
	}
	if !recursive {
		if err := os.Chmod(real, perm); err != nil {
			return mapOSError(err, "修改权限失败")
		}
		return nil
	}
	return m.walkNoSymlinks(real, func(path string, _ os.FileInfo) error {
		if err := os.Chmod(path, perm); err != nil {
			return mapOSError(err, "修改权限失败")
		}
		return nil
	})
}

func (m *Manager) Chown(raw, owner, group string, recursive bool) error {
	real, err := m.realExisting(raw)
	if err != nil {
		return err
	}
	uid, gid := -1, -1
	if owner != "" {
		parsed, err := resolveID(owner, true)
		if err != nil {
			return err
		}
		uid = parsed
	}
	if group != "" {
		parsed, err := resolveID(group, false)
		if err != nil {
			return err
		}
		gid = parsed
	}
	if uid == -1 && gid == -1 {
		return bad("invalid_params", "至少需要指定所有者或所属组")
	}
	if !recursive {
		if err := os.Chown(real, uid, gid); err != nil {
			return mapOSError(err, "修改所有者失败")
		}
		return nil
	}
	return m.walkNoSymlinks(real, func(path string, _ os.FileInfo) error {
		if err := os.Chown(path, uid, gid); err != nil {
			return mapOSError(err, "修改所有者失败")
		}
		return nil
	})
}

func resolveID(value string, isUser bool) (int, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return -1, bad("invalid_params", "所有者参数无效")
	}
	if numeric, err := strconv.ParseUint(value, 10, 32); err == nil {
		return int(numeric), nil
	}
	if isUser {
		looked, err := user.Lookup(value)
		if err != nil {
			return 0, bad("not_found", "用户不存在")
		}
		parsed, _ := strconv.Atoi(looked.Uid)
		return parsed, nil
	}
	looked, err := user.LookupGroup(value)
	if err != nil {
		return 0, bad("not_found", "用户组不存在")
	}
	parsed, _ := strconv.Atoi(looked.Gid)
	return parsed, nil
}

func (m *Manager) walkNoSymlinks(root string, fn func(string, os.FileInfo) error) error {
	return filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return mapOSError(err, "遍历目录失败")
		}
		if path != root && entry.Name() == trashShardName {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			if path == root {
				info, statErr := os.Lstat(path)
				if statErr != nil {
					return mapOSError(statErr, "读取文件信息失败")
				}
				return fn(path, info)
			}
			return nil
		}
		info, infoErr := entry.Info()
		if infoErr != nil {
			return mapOSError(infoErr, "读取文件信息失败")
		}
		return fn(path, info)
	})
}

func (m *Manager) Read(raw string) (ReadResult, error) {
	real, err := m.realExisting(raw)
	if err != nil {
		return ReadResult{}, err
	}
	info, err := os.Lstat(real)
	if err != nil {
		return ReadResult{}, mapOSError(err, "文件不存在")
	}
	if info.IsDir() {
		return ReadResult{}, bad("is_dir", "目录不能作为文件读取")
	}
	if !info.Mode().IsRegular() {
		return ReadResult{}, bad("not_regular", "仅支持编辑普通文件")
	}
	if info.Size() > m.maxEditBytes {
		return ReadResult{}, bad("file_too_large", fmt.Sprintf("文件超过在线编辑上限（%d 字节）", m.maxEditBytes))
	}
	data, err := os.ReadFile(real)
	if err != nil {
		return ReadResult{}, mapOSError(err, "读取文件失败")
	}
	if !utf8.Valid(data) || strings.ContainsRune(string(data), 0) {
		return ReadResult{}, bad("binary_file", "二进制文件不支持在线编辑")
	}
	return ReadResult{
		Path:       real,
		Content:    string(data),
		Size:       int64(len(data)),
		ModifiedAt: info.ModTime().UnixMilli(),
		Mode:       fmt.Sprintf("%04o", info.Mode().Perm()),
	}, nil
}

func (m *Manager) Write(raw, content string, expectedMtimeMs *int64) (WriteResult, error) {
	if int64(len(content)) > m.maxEditBytes {
		return WriteResult{}, bad("file_too_large", fmt.Sprintf("内容超过在线编辑上限（%d 字节）", m.maxEditBytes))
	}
	clean, err := cleanAbsolute(raw)
	if err != nil {
		return WriteResult{}, err
	}
	dir := filepath.Dir(clean)
	if _, err := os.Stat(dir); err != nil {
		return WriteResult{}, mapOSError(err, "目标目录不存在")
	}
	target := clean
	mode := os.FileMode(0o644)
	uid, gid := -1, -1
	if _, statErr := os.Lstat(clean); statErr == nil {
		real, err := m.realExisting(clean)
		if err != nil {
			return WriteResult{}, err
		}
		target = real
		info, err := os.Lstat(target)
		if err != nil {
			return WriteResult{}, mapOSError(err, "无法读取目标文件")
		}
		if info.IsDir() {
			return WriteResult{}, bad("is_dir", "目标是目录")
		}
		if !info.Mode().IsRegular() {
			return WriteResult{}, bad("not_regular", "仅支持写入普通文件")
		}
		if expectedMtimeMs != nil && info.ModTime().UnixMilli() != *expectedMtimeMs {
			return WriteResult{}, bad("conflict", "文件已被其他进程修改，请重新加载后再保存")
		}
		mode = info.Mode().Perm()
		if stat, ok := info.Sys().(*syscall.Stat_t); ok {
			uid, gid = int(stat.Uid), int(stat.Gid)
		}
	} else if !os.IsNotExist(statErr) {
		return WriteResult{}, mapOSError(statErr, "无法访问目标文件")
	} else {
		clean, err = m.canonicalForCreate(clean)
		if err != nil {
			return WriteResult{}, err
		}
		target = clean
	}
	dir = filepath.Dir(target)
	// Write through a same-directory temp file then rename, preserving mode/ownership of existing files.
	tmp, err := os.CreateTemp(dir, ".xekipanel-write-*")
	if err != nil {
		return WriteResult{}, mapOSError(err, "无法创建临时文件")
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if _, err := tmp.WriteString(content); err != nil {
		cleanup()
		return WriteResult{}, mapOSError(err, "写入失败")
	}
	if err := tmp.Chmod(mode); err != nil {
		cleanup()
		return WriteResult{}, mapOSError(err, "设置权限失败")
	}
	if os.Geteuid() == 0 && uid >= 0 && gid >= 0 {
		if err := tmp.Chown(uid, gid); err != nil {
			cleanup()
			return WriteResult{}, mapOSError(err, "保留文件所有者失败")
		}
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return WriteResult{}, mapOSError(err, "写入失败")
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return WriteResult{}, mapOSError(err, "写入失败")
	}
	if err := os.Rename(tmpName, target); err != nil {
		_ = os.Remove(tmpName)
		return WriteResult{}, mapOSError(err, "保存失败")
	}
	info, err := os.Lstat(target)
	if err != nil {
		return WriteResult{}, mapOSError(err, "保存后无法读取文件信息")
	}
	return WriteResult{Path: target, Size: info.Size(), ModifiedAt: info.ModTime().UnixMilli()}, nil
}

func (m *Manager) DownloadInfo(raw string) (DownloadInfo, error) {
	real, err := m.realExisting(raw)
	if err != nil {
		return DownloadInfo{}, err
	}
	info, err := os.Lstat(real)
	if err != nil {
		return DownloadInfo{}, mapOSError(err, "文件不存在")
	}
	if !info.Mode().IsRegular() {
		return DownloadInfo{}, bad("not_regular", "仅支持下载普通文件")
	}
	return DownloadInfo{Name: filepath.Base(real), Size: info.Size()}, nil
}

func (m *Manager) DownloadChunk(raw string, offset, length int64) (DownloadChunk, error) {
	if offset < 0 || length <= 0 || length > maxChunkSize {
		return DownloadChunk{}, bad("invalid_params", "下载分片参数无效")
	}
	real, err := m.realExisting(raw)
	if err != nil {
		return DownloadChunk{}, err
	}
	file, err := os.Open(real)
	if err != nil {
		return DownloadChunk{}, mapOSError(err, "读取文件失败")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return DownloadChunk{}, mapOSError(err, "读取文件信息失败")
	}
	if !info.Mode().IsRegular() {
		return DownloadChunk{}, bad("not_regular", "仅支持下载普通文件")
	}
	if offset >= info.Size() {
		return DownloadChunk{Data: "", EOF: true}, nil
	}
	size := length
	if offset+size > info.Size() {
		size = info.Size() - offset
	}
	buf := make([]byte, size)
	n, readErr := file.ReadAt(buf, offset)
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		return DownloadChunk{}, mapOSError(readErr, "读取文件失败")
	}
	data := buf[:n]
	return DownloadChunk{
		Data: encodeBase64(data),
		EOF:  offset+int64(n) >= info.Size(),
	}, nil
}

func randomID(prefix string) string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s%d", prefix, time.Now().UnixNano())
	}
	return prefix + hex.EncodeToString(buf)
}
