package files

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

func newTestManager(t *testing.T) (*Manager, string, string) {
	t.Helper()
	base := t.TempDir()
	root := filepath.Join(base, "root")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatalf("mkdir root: %v", err)
	}
	manager, err := NewManager(config.FilesConfig{
		Root:         root,
		TrashDir:     filepath.Join(base, "trash"),
		MaxEditBytes: 4096,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return manager, root, base
}

func expectCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", code)
	}
	appErr, ok := apperr.From(err)
	if !ok || appErr.Code != code {
		t.Fatalf("expected error code %s, got %v", code, err)
	}
}

func TestFilesListingAndMutations(t *testing.T) {
	m, root, _ := newTestManager(t)
	dir, err := m.Mkdir(filepath.Join(root, "docs"), "0750")
	if err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	if dir.Type != "dir" || dir.Mode != "0750" {
		t.Fatalf("unexpected dir entry: %+v", dir)
	}
	if _, err := m.Mkdir(filepath.Join(root, "docs"), "0750"); err == nil {
		t.Fatalf("expected duplicate mkdir error")
	} else {
		expectCode(t, err, "already_exists")
	}
	file, err := m.CreateFile(filepath.Join(root, "docs", "note.txt"))
	if err != nil {
		t.Fatalf("CreateFile: %v", err)
	}
	written, err := m.Write(file.Path, "hello world\n", nil)
	if err != nil {
		t.Fatalf("Write: %v", err)
	}
	if written.Size != 12 {
		t.Fatalf("unexpected size: %+v", written)
	}
	read, err := m.Read(file.Path)
	if err != nil || read.Content != "hello world\n" || read.Path != file.Path {
		t.Fatalf("Read: %+v err=%v", read, err)
	}
	// Stale mtime must be rejected after the file changes.
	time.Sleep(5 * time.Millisecond)
	if _, err := m.Write(file.Path, "second\n", &read.ModifiedAt); err != nil {
		t.Fatalf("Write with expected mtime: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	if _, err := m.Write(file.Path, "third\n", &read.ModifiedAt); err == nil {
		t.Fatalf("expected stale mtime conflict")
	} else {
		expectCode(t, err, "conflict")
	}

	renamed, err := m.Rename(file.Path, filepath.Join(root, "docs", "renamed.txt"))
	if err != nil || renamed.Name != "renamed.txt" {
		t.Fatalf("Rename: %+v err=%v", renamed, err)
	}
	if _, err := m.Rename(renamed.Path, filepath.Join(root, "docs", "note.txt")); err != nil {
		t.Fatalf("second Rename: %v", err)
	}
	renamed = Entry{Name: "note.txt", Path: filepath.Join(root, "docs", "note.txt")}
	listing, err := m.List(root)
	if err != nil || listing.Total != 1 || listing.Parent != nil || listing.Entries[0].Name != "docs" {
		t.Fatalf("List root: %+v err=%v", listing, err)
	}
	docList, err := m.List(filepath.Join(root, "docs"))
	if err != nil || len(docList.Entries) != 1 || docList.Entries[0].Name != "note.txt" {
		t.Fatalf("List docs: %+v err=%v", docList, err)
	}

	if err := m.Chmod(filepath.Join(root, "docs"), "0750", true); err != nil {
		t.Fatalf("Chmod recursive: %v", err)
	}
	chmodList, _ := m.List(filepath.Join(root, "docs"))
	for _, entry := range chmodList.Entries {
		if entry.Mode != "0750" {
			t.Fatalf("recursive chmod missed %s: %s", entry.Name, entry.Mode)
		}
	}
	current, err := user.Current()
	if err == nil {
		if err := m.Chown(filepath.Join(root, "docs"), current.Username, "", true); err != nil {
			t.Fatalf("Chown current user: %v", err)
		}
	}
	if err := m.Chown(filepath.Join(root, "docs"), "xekipanel-user-does-not-exist", "", false); err == nil {
		t.Fatalf("expected unknown owner error")
	} else {
		expectCode(t, err, "not_found")
	}

	// Binary and oversized files are rejected for online editing.
	if err := os.WriteFile(filepath.Join(root, "binary.bin"), []byte{0x00, 0x01, 0x02}, 0o644); err != nil {
		t.Fatalf("write binary: %v", err)
	}
	if _, err := m.Read(filepath.Join(root, "binary.bin")); err == nil {
		t.Fatalf("expected binary_file")
	} else {
		expectCode(t, err, "binary_file")
	}
	if err := os.WriteFile(filepath.Join(root, "large.txt"), bytes.Repeat([]byte("a"), 5000), 0o644); err != nil {
		t.Fatalf("write large: %v", err)
	}
	if _, err := m.Read(filepath.Join(root, "large.txt")); err == nil {
		t.Fatalf("expected file_too_large")
	} else {
		expectCode(t, err, "file_too_large")
	}
}

func TestFilesRootConfinement(t *testing.T) {
	m, root, base := newTestManager(t)
	outside := filepath.Join(base, "secret.txt")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatalf("write outside: %v", err)
	}
	if _, err := m.Read(outside); err == nil {
		t.Fatalf("expected outside access denied")
	} else {
		expectCode(t, err, "permission_denied")
	}
	if _, err := m.Read(filepath.Join(root, "..", "secret.txt")); err == nil {
		t.Fatalf("expected traversal denied")
	} else {
		expectCode(t, err, "permission_denied")
	}
	if err := os.Symlink(outside, filepath.Join(root, "escape-link")); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if _, err := m.Read(filepath.Join(root, "escape-link")); err == nil {
		t.Fatalf("expected symlink escape denied")
	} else {
		expectCode(t, err, "permission_denied")
	}
	if _, err := m.CreateFile(filepath.Join(root, "escape-link")); err == nil {
		t.Fatalf("expected symlink create denied")
	} else {
		expectCode(t, err, "permission_denied")
	}
}

func TestUploadDownloadTrashFlow(t *testing.T) {
	m, root, _ := newTestManager(t)
	target := filepath.Join(root, "uploaded.bin")
	if _, err := m.UploadBegin("upload_session_1", target, false); err != nil {
		t.Fatalf("UploadBegin: %v", err)
	}
	chunk1 := base64.StdEncoding.EncodeToString([]byte("hello "))
	chunk2 := base64.StdEncoding.EncodeToString([]byte("xekipanel"))
	if _, err := m.UploadChunk("upload_session_1", 0, chunk1); err != nil {
		t.Fatalf("UploadChunk 1: %v", err)
	}
	if _, err := m.UploadChunk("upload_session_1", 6, chunk2); err != nil {
		t.Fatalf("UploadChunk 2: %v", err)
	}
	entry, err := m.UploadFinish("upload_session_1")
	if err != nil || entry.Size != 15 {
		t.Fatalf("UploadFinish: %+v err=%v", entry, err)
	}
	if _, err := m.UploadBegin("upload_session_2", target, false); err == nil {
		t.Fatalf("expected existing target error")
	} else {
		expectCode(t, err, "target_exists")
	}
	if _, err := m.UploadBegin("upload_session_2", target, true); err != nil {
		t.Fatalf("UploadBegin overwrite: %v", err)
	}
	if err := m.UploadAbort("upload_session_2"); err != nil {
		t.Fatalf("UploadAbort: %v", err)
	}
	matches, _ := filepath.Glob(filepath.Join(root, ".xekipanel-upload-*"))
	if len(matches) != 0 {
		t.Fatalf("aborted upload left temp files: %v", matches)
	}

	info, err := m.DownloadInfo(target)
	if err != nil || info.Size != 15 || info.Name != "uploaded.bin" {
		t.Fatalf("DownloadInfo: %+v err=%v", info, err)
	}
	chunk, err := m.DownloadChunk(target, 0, 6)
	if err != nil {
		t.Fatalf("DownloadChunk: %v", err)
	}
	decoded, _ := base64.StdEncoding.DecodeString(chunk.Data)
	if string(decoded) != "hello " || chunk.EOF {
		t.Fatalf("unexpected first chunk: %+v decoded=%q", chunk, decoded)
	}
	last, err := m.DownloadChunk(target, 6, 64)
	if err != nil {
		t.Fatalf("DownloadChunk last: %v", err)
	}
	decoded, _ = base64.StdEncoding.DecodeString(last.Data)
	if string(decoded) != "xekipanel" || !last.EOF {
		t.Fatalf("unexpected last chunk: %+v decoded=%q", last, decoded)
	}

	trashEntry, err := m.Delete(target)
	if err != nil || trashEntry.Name != "uploaded.bin" {
		t.Fatalf("Delete: %+v err=%v", trashEntry, err)
	}
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		t.Fatalf("target still present after trash move")
	}
	trashItems, err := m.ListTrash()
	if err != nil || len(trashItems) != 1 || trashItems[0].ID != trashEntry.ID {
		t.Fatalf("ListTrash: %+v err=%v", trashItems, err)
	}
	if err := os.WriteFile(target, []byte("new occupant"), 0o644); err != nil {
		t.Fatalf("recreate target: %v", err)
	}
	if _, err := m.RestoreTrash(trashEntry.ID, false); err == nil {
		t.Fatalf("expected restore conflict")
	} else {
		expectCode(t, err, "target_exists")
	}
	restored, err := m.RestoreTrash(trashEntry.ID, true)
	if err != nil || restored.Size != 15 {
		t.Fatalf("RestoreTrash overwrite: %+v err=%v", restored, err)
	}
	if _, err := m.Delete(target); err != nil {
		t.Fatalf("Delete again: %v", err)
	}
	trashItems, _ = m.ListTrash()
	if len(trashItems) != 1 {
		t.Fatalf("expected one trash entry after second delete")
	}
	if err := m.EmptyTrash(); err != nil {
		t.Fatalf("EmptyTrash: %v", err)
	}
	trashItems, _ = m.ListTrash()
	if len(trashItems) != 0 {
		t.Fatalf("expected empty trash, got %d", len(trashItems))
	}
}

func TestCrossFilesystemTrashUsesShard(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "root")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatalf("mkdir root: %v", err)
	}
	trashDir := filepath.Join(base, "trash")
	m, err := NewManager(config.FilesConfig{Root: root, TrashDir: trashDir, MaxEditBytes: 4096})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	cleanBase := filepath.Clean(base)
	cleanTrash := filepath.Clean(trashDir)
	m.deviceOf = func(path string) (uint64, error) {
		clean := filepath.Clean(path)
		if clean == cleanTrash || strings.HasPrefix(clean, cleanTrash+string(filepath.Separator)) {
			return 1, nil
		}
		if clean == cleanBase || strings.HasPrefix(clean, cleanBase+string(filepath.Separator)) {
			return 2, nil
		}
		return 3, nil
	}
	m.renamePath = func(src, dst string) error {
		cleanDst := filepath.Clean(dst)
		if cleanDst == cleanTrash || strings.HasPrefix(cleanDst, cleanTrash+string(filepath.Separator)) {
			return syscall.EXDEV
		}
		return os.Rename(src, dst)
	}

	big := filepath.Join(root, "projects-backup")
	if err := os.MkdirAll(filepath.Join(big, "nested"), 0o755); err != nil {
		t.Fatalf("mkdir big: %v", err)
	}
	if err := os.WriteFile(filepath.Join(big, "nested", "data.txt"), []byte("large-folder"), 0o644); err != nil {
		t.Fatalf("write data: %v", err)
	}
	beforeInfo, err := os.Lstat(big)
	if err != nil {
		t.Fatalf("lstat big: %v", err)
	}
	beforeInode := beforeInfo.Sys().(*syscall.Stat_t).Ino

	// Simulate trash_dir living on a different filesystem: delete must use a same-filesystem shard and rename.
	entry, err := m.Delete(big)
	if err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := os.Lstat(big); !os.IsNotExist(err) {
		t.Fatalf("source still present after delete")
	}
	shardPayload := filepath.Join(base, ".xekipanel-trash", entry.ID, "payload")
	shardInfo, err := os.Lstat(shardPayload)
	if err != nil {
		t.Fatalf("shard payload missing: %v", err)
	}
	if shardInfo.Sys().(*syscall.Stat_t).Ino != beforeInode {
		t.Fatalf("expected cross-filesystem delete to rename into the shard without copying")
	}
	if _, err := os.Stat(filepath.Join(trashDir, entry.ID, "meta.json")); err != nil {
		t.Fatalf("central metadata missing: %v", err)
	}
	items, err := m.ListTrash()
	if err != nil || len(items) != 1 || items[0].ID != entry.ID {
		t.Fatalf("ListTrash: %+v err=%v", items, err)
	}

	// Shard directories are hidden from listings and cannot be accessed directly.
	hidden := filepath.Join(root, ".xekipanel-trash")
	if err := os.Mkdir(hidden, 0o700); err != nil {
		t.Fatalf("mkdir hidden: %v", err)
	}
	listed, err := m.List(root)
	if err != nil {
		t.Fatalf("List root: %v", err)
	}
	for _, item := range listed.Entries {
		if item.Name == ".xekipanel-trash" {
			t.Fatalf("trash shard directory should be hidden from listing")
		}
	}
	if _, err := m.List(hidden); err == nil {
		t.Fatalf("direct access to trash shard should fail")
	} else {
		expectCode(t, err, "permission_denied")
	}

	// Restore moves the payload back and removes the shard entry directory.
	restored, err := m.RestoreTrash(entry.ID, false)
	if err != nil || restored.Path != big {
		t.Fatalf("RestoreTrash: %+v err=%v", restored, err)
	}
	content, err := os.ReadFile(filepath.Join(big, "nested", "data.txt"))
	if err != nil || string(content) != "large-folder" {
		t.Fatalf("restored content mismatch: %q err=%v", content, err)
	}
	shardEntryDir := filepath.Join(base, ".xekipanel-trash", entry.ID)
	if _, err := os.Stat(shardEntryDir); !os.IsNotExist(err) {
		t.Fatalf("shard entry dir left behind after restore")
	}
	if items, _ := m.ListTrash(); len(items) != 0 {
		t.Fatalf("trash should be empty after restore, got %d", len(items))
	}

	// Permanent delete removes both central metadata and shard payload.
	entry2, err := m.Delete(big)
	if err != nil {
		t.Fatalf("second Delete: %v", err)
	}
	if err := m.DeleteTrash(entry2.ID); err != nil {
		t.Fatalf("DeleteTrash: %v", err)
	}
	if _, err := os.Stat(filepath.Join(base, ".xekipanel-trash", entry2.ID)); !os.IsNotExist(err) {
		t.Fatalf("shard entry dir left behind after permanent delete")
	}
	if _, err := os.Stat(filepath.Join(trashDir, entry2.ID)); !os.IsNotExist(err) {
		t.Fatalf("central trash entry left behind after permanent delete")
	}
}

func TestArchiveRoundTripAndSafety(t *testing.T) {
	m, root, _ := newTestManager(t)
	src := filepath.Join(root, "site")
	if err := os.Mkdir(src, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if _, err := m.Write(filepath.Join(src, "index.html"), "<h1>XekiPanel</h1>\n", nil); err != nil {
		t.Fatalf("write index: %v", err)
	}
	if _, err := m.Mkdir(filepath.Join(src, "conf"), "0750"); err != nil {
		t.Fatalf("mkdir conf: %v", err)
	}
	if _, err := m.Write(filepath.Join(src, "conf", "app.conf"), "port=8080\n", nil); err != nil {
		t.Fatalf("write conf: %v", err)
	}

	for _, format := range []string{"tar.gz", "zip"} {
		archivePath := filepath.Join(root, "site."+format)
		created, err := m.Compress(src, format, archivePath)
		if err != nil || created.Size == 0 {
			t.Fatalf("Compress %s: %+v err=%v", format, created, err)
		}
		extractDir := filepath.Join(root, "extract-"+format)
		extracted, err := m.Extract(archivePath, extractDir)
		if err != nil || extracted.Entries < 4 {
			t.Fatalf("Extract %s: %+v err=%v", format, extracted, err)
		}
		content, err := os.ReadFile(filepath.Join(extractDir, "site", "conf", "app.conf"))
		if err != nil || string(content) != "port=8080\n" {
			t.Fatalf("extracted content mismatch for %s: %q err=%v", format, content, err)
		}
		if _, err := m.Extract(archivePath, extractDir); err == nil {
			t.Fatalf("expected destination exists error")
		} else {
			expectCode(t, err, "target_exists")
		}
	}

	// Multi-source archives keep each selected item under its own base name.
	extra := filepath.Join(root, "extra.txt")
	if _, err := m.Write(extra, "extra\n", nil); err != nil {
		t.Fatalf("write extra: %v", err)
	}
	for _, format := range []string{"tar.gz", "zip"} {
		multiPath := filepath.Join(root, "multi."+format)
		created, err := m.CompressMany([]string{src, extra}, format, multiPath)
		if err != nil || created.Size == 0 {
			t.Fatalf("CompressMany %s: %+v err=%v", format, created, err)
		}
		extractDir := filepath.Join(root, "multi-extract-"+format)
		if _, err := m.Extract(multiPath, extractDir); err != nil {
			t.Fatalf("ExtractMany %s: %v", format, err)
		}
		content, err := os.ReadFile(filepath.Join(extractDir, "extra.txt"))
		if err != nil || string(content) != "extra\n" {
			t.Fatalf("multi extracted file mismatch for %s: %q err=%v", format, content, err)
		}
		if _, err := os.Stat(filepath.Join(extractDir, "site", "index.html")); err != nil {
			t.Fatalf("multi extracted dir mismatch for %s: %v", format, err)
		}
	}
	// Duplicate basenames would collide inside the archive.
	if err := os.Mkdir(filepath.Join(root, "a"), 0o755); err != nil {
		t.Fatalf("mkdir a: %v", err)
	}
	if err := os.Mkdir(filepath.Join(root, "b"), 0o755); err != nil {
		t.Fatalf("mkdir b: %v", err)
	}
	dupA := filepath.Join(root, "a", "dup.txt")
	dupB := filepath.Join(root, "b", "dup.txt")
	_, _ = m.Write(dupA, "a", nil)
	_, _ = m.Write(dupB, "b", nil)
	if _, err := m.CompressMany([]string{dupA, dupB}, "tar.gz", filepath.Join(root, "dup.tar.gz")); err == nil {
		t.Fatalf("expected duplicate basename rejection")
	} else {
		expectCode(t, err, "invalid_params")
	}
	if _, err := m.CompressMany([]string{src}, "tar.gz", filepath.Join(src, "inside.tar.gz")); err == nil {
		t.Fatalf("expected destination-inside-source rejection")
	} else {
		expectCode(t, err, "invalid_params")
	}
	if _, err := m.CompressMany(nil, "tar.gz", filepath.Join(root, "empty.tar.gz")); err == nil {
		t.Fatalf("expected empty selection rejection")
	} else {
		expectCode(t, err, "invalid_params")
	}

	// Zip-slip entry must be rejected and leave no partial destination behind.
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	writer, _ := zw.Create("../escaped.txt")
	_, _ = writer.Write([]byte("nope"))
	_ = zw.Close()
	evilZip := filepath.Join(root, "evil.zip")
	if err := os.WriteFile(evilZip, zipBuf.Bytes(), 0o644); err != nil {
		t.Fatalf("write evil zip: %v", err)
	}
	evilDest := filepath.Join(root, "evil-extract")
	if _, err := m.Extract(evilZip, evilDest); err == nil {
		t.Fatalf("expected zip-slip rejection")
	} else {
		expectCode(t, err, "unsafe_archive")
	}
	if _, err := os.Lstat(evilDest); !os.IsNotExist(err) {
		t.Fatalf("partial extraction directory left behind")
	}

	// Symlink escaping the destination must be rejected for tar.gz too.
	var tarBuf bytes.Buffer
	gz := gzip.NewWriter(&tarBuf)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "escape", Typeflag: tar.TypeSymlink, Linkname: "../../outside", Mode: 0o777})
	_ = tw.Close()
	_ = gz.Close()
	evilTar := filepath.Join(root, "evil.tar.gz")
	if err := os.WriteFile(evilTar, tarBuf.Bytes(), 0o644); err != nil {
		t.Fatalf("write evil tar: %v", err)
	}
	if _, err := m.Extract(evilTar, filepath.Join(root, "evil-tar")); err == nil {
		t.Fatalf("expected symlink escape rejection")
	} else {
		expectCode(t, err, "unsafe_archive")
	}
	if strings.Contains(t.Name(), "never") {
		t.Fatal("unreachable")
	}
}
