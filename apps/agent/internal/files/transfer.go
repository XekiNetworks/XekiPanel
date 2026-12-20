package files

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"regexp"
)

var uploadIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,96}$`)

func encodeBase64(data []byte) string {
	return base64.StdEncoding.EncodeToString(data)
}

type UploadBeginResult struct {
	UploadID string `json:"uploadId"`
}

type UploadChunkResult struct {
	Received int64 `json:"received"`
}

func (m *Manager) UploadBegin(uploadID, raw string, overwrite bool) (UploadBeginResult, error) {
	if !uploadIDPattern.MatchString(uploadID) {
		return UploadBeginResult{}, bad("invalid_params", "上传标识无效")
	}
	target, err := m.canonicalForCreate(raw)
	if err != nil {
		return UploadBeginResult{}, err
	}
	info, statErr := os.Lstat(target)
	if statErr == nil {
		if info.IsDir() {
			return UploadBeginResult{}, bad("is_dir", "目标已存在同名目录")
		}
		if !overwrite {
			return UploadBeginResult{}, bad("target_exists", "目标文件已存在")
		}
	} else if !os.IsNotExist(statErr) {
		return UploadBeginResult{}, mapOSError(statErr, "无法访问目标路径")
	}
	dir := filepath.Dir(target)
	tmp, err := os.CreateTemp(dir, ".xekipanel-upload-*")
	if err != nil {
		return UploadBeginResult{}, mapOSError(err, "无法创建上传临时文件")
	}
	tmpName := tmp.Name()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return UploadBeginResult{}, mapOSError(err, "无法设置临时文件权限")
	}

	m.uploadMu.Lock()
	defer m.uploadMu.Unlock()
	if previous, exists := m.uploads[uploadID]; exists {
		_ = previous.file.Close()
		_ = os.Remove(previous.tmp)
		delete(m.uploads, uploadID)
	}
	m.uploads[uploadID] = &uploadSession{path: target, tmp: tmpName, file: tmp, overwrite: overwrite}
	return UploadBeginResult{UploadID: uploadID}, nil
}

func (m *Manager) UploadChunk(uploadID string, offset int64, encoded string) (UploadChunkResult, error) {
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return UploadChunkResult{}, bad("invalid_params", "上传分片编码无效")
	}
	if len(data) == 0 || len(data) > maxChunkSize {
		return UploadChunkResult{}, bad("invalid_params", "上传分片大小无效")
	}
	m.uploadMu.Lock()
	defer m.uploadMu.Unlock()
	session, ok := m.uploads[uploadID]
	if !ok {
		return UploadChunkResult{}, bad("not_found", "上传会话不存在或已结束")
	}
	if offset != session.offset {
		return UploadChunkResult{}, bad("offset_mismatch", "上传分片偏移不一致")
	}
	if _, err := session.file.Write(data); err != nil {
		return UploadChunkResult{}, mapOSError(err, "写入上传分片失败")
	}
	session.offset += int64(len(data))
	return UploadChunkResult{Received: session.offset}, nil
}

func (m *Manager) UploadFinish(uploadID string) (Entry, error) {
	m.uploadMu.Lock()
	session, ok := m.uploads[uploadID]
	if ok {
		delete(m.uploads, uploadID)
	}
	m.uploadMu.Unlock()
	if !ok {
		return Entry{}, bad("not_found", "上传会话不存在或已结束")
	}
	cleanup := func() {
		_ = session.file.Close()
		_ = os.Remove(session.tmp)
	}
	if err := session.file.Sync(); err != nil {
		cleanup()
		return Entry{}, mapOSError(err, "写入上传文件失败")
	}
	if err := session.file.Close(); err != nil {
		_ = os.Remove(session.tmp)
		return Entry{}, mapOSError(err, "写入上传文件失败")
	}
	if !session.overwrite {
		if _, err := os.Lstat(session.path); err == nil {
			_ = os.Remove(session.tmp)
			return Entry{}, bad("target_exists", "目标文件已存在")
		}
	}
	mode := os.FileMode(0o644)
	if existing, err := os.Lstat(session.path); err == nil && existing.Mode().IsRegular() {
		mode = existing.Mode().Perm()
	}
	if err := os.Chmod(session.tmp, mode); err != nil {
		_ = os.Remove(session.tmp)
		return Entry{}, mapOSError(err, "设置文件权限失败")
	}
	if err := os.Rename(session.tmp, session.path); err != nil {
		_ = os.Remove(session.tmp)
		return Entry{}, mapOSError(err, "保存上传文件失败")
	}
	return m.statEntry(session.path)
}

func (m *Manager) UploadAbort(uploadID string) error {
	if !uploadIDPattern.MatchString(uploadID) {
		return nil
	}
	m.uploadMu.Lock()
	session, ok := m.uploads[uploadID]
	if ok {
		delete(m.uploads, uploadID)
	}
	m.uploadMu.Unlock()
	if ok {
		_ = session.file.Close()
		_ = os.Remove(session.tmp)
	}
	return nil
}

func (m *Manager) AbortAllUploads() {
	m.uploadMu.Lock()
	sessions := m.uploads
	m.uploads = make(map[string]*uploadSession)
	m.uploadMu.Unlock()
	for _, session := range sessions {
		_ = session.file.Close()
		_ = os.Remove(session.tmp)
	}
}
