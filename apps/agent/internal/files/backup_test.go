package files

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupArchiveLifecycle(t *testing.T) {
	m, root, _ := newTestManager(t)
	dir := filepath.Join(root, "site")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("hello backup"), 0o644); err != nil {
		t.Fatal(err)
	}
	archive, err := m.CreateBackupArchive(dir, "site-snapshot")
	if err != nil {
		t.Fatalf("CreateBackupArchive: %v", err)
	}
	if archive.Name != "site-snapshot.tar.gz" || archive.Size <= 0 || len(archive.ID) != 32 {
		t.Fatalf("unexpected archive: %+v", archive)
	}
	var collected []byte
	var offset int64
	for {
		chunk, err := m.ReadBackupArchiveChunk(archive.ID, offset, backupArchiveChunkLimit)
		if err != nil {
			t.Fatalf("ReadBackupArchiveChunk: %v", err)
		}
		piece, err := base64.StdEncoding.DecodeString(chunk.Data)
		if err != nil {
			t.Fatal(err)
		}
		collected = append(collected, piece...)
		offset += int64(len(piece))
		if chunk.EOF {
			break
		}
	}
	if int64(len(collected)) != archive.Size || len(collected) < 10 {
		t.Fatalf("chunk stream size mismatch: %d vs %d", len(collected), archive.Size)
	}
	if _, err := m.CreateBackupArchive("/etc/passwd", ""); err == nil {
		t.Fatalf("backup outside root should be rejected")
	}
	if _, err := m.ReadBackupArchiveChunk("../escape", 0, 10); err == nil {
		t.Fatalf("invalid archive id should be rejected")
	}
	if err := m.DeleteBackupArchive(archive.ID); err != nil {
		t.Fatalf("DeleteBackupArchive: %v", err)
	}
	if _, err := m.ReadBackupArchiveChunk(archive.ID, 0, 10); err == nil {
		t.Fatalf("deleted archive should not be readable")
	}
}
