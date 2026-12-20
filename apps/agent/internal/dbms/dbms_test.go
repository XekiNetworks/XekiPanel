package dbms

import (
	"bytes"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xekipanel/xekipanel/agent/internal/apperr"
	"github.com/xekipanel/xekipanel/agent/internal/config"
)

func testManager(t *testing.T) *Manager {
	t.Helper()
	cfg := config.DatabasesConfig{Enabled: true, BackupDir: t.TempDir()}
	return NewManager(cfg, config.DockerConfig{Socket: "unix:///var/run/docker.sock", Enabled: true}, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestValidationHelpers(t *testing.T) {
	for _, name := range []string{"app_db", "App2", "_x"} {
		if err := validateIdentifier(name); err != nil {
			t.Fatalf("identifier %q rejected: %v", name, err)
		}
	}
	for _, name := range []string{"", "1abc", "a-b", "a`b", "a;drop", strings.Repeat("a", 65)} {
		if err := validateIdentifier(name); err == nil {
			t.Fatalf("identifier %q should be rejected", name)
		}
	}
	if protectedUser("root") != true || protectedUser("pg_monitor") != true || protectedUser("app") != false {
		t.Fatalf("protectedUser logic unexpected")
	}
	if mysqlLiteral("a'b\\c") != `'a''b\\c'` {
		t.Fatalf("mysqlLiteral unexpected: %s", mysqlLiteral("a'b\\c"))
	}
	if pgLiteral("a'b") != "'a''b'" {
		t.Fatalf("pgLiteral unexpected")
	}
	if err := validatePassword("short"); err == nil {
		t.Fatalf("short password accepted")
	}
	if err := validatePassword("good-pass-1"); err != nil {
		t.Fatalf("valid password rejected: %v", err)
	}
	if err := validateConnection(Connection{Engine: "mysql", Host: "127.0.0.1", Port: 3306, Username: "root", Database: "bad name"}); err == nil {
		t.Fatalf("bad connection accepted")
	}
	if err := validateConnection(Connection{Engine: "redis", Host: "127.0.0.1", Port: 6379}); err != nil {
		t.Fatalf("redis connection without username should be accepted: %v", err)
	}
	if err := validateConnection(Connection{Engine: "postgres", Host: "127.0.0.1", Port: 5432}); err == nil {
		t.Fatalf("sql connection without username should be rejected")
	}
}

func TestBackupListingAndChunks(t *testing.T) {
	m := testManager(t)
	instanceID := "11111111-2222-3333-4444-555555555555"
	dir := filepath.Join(m.backupDir, instanceID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("backup-data-"), 60000)
	validName := "20261219-100000-app.sql.gz"
	if err := os.WriteFile(filepath.Join(dir, validName), payload, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "not-a-backup.txt"), []byte("ignored"), 0o600); err != nil {
		t.Fatal(err)
	}

	items, err := m.ListBackups(instanceID)
	if err != nil {
		t.Fatalf("ListBackups: %v", err)
	}
	if len(items) != 1 || items[0].Name != validName || items[0].Size != int64(len(payload)) {
		t.Fatalf("unexpected backups: %+v", items)
	}

	chunk, err := m.ReadBackupChunk(instanceID, validName, 0, backupChunkLimit*2)
	if err != nil {
		t.Fatalf("ReadBackupChunk: %v", err)
	}
	if chunk.EOF || chunk.Size != int64(len(payload)) || len(chunk.Data) == 0 {
		t.Fatalf("unexpected chunk metadata: %+v", chunk)
	}
	chunk, err = m.ReadBackupChunk(instanceID, validName, chunk.Size-10, 100)
	if err != nil || !chunk.EOF {
		t.Fatalf("expected final chunk at EOF, got %+v err=%v", chunk, err)
	}

	if _, err := m.ReadBackupChunk(instanceID, "../escape.sql.gz", 0, 10); err == nil {
		t.Fatalf("path traversal should be rejected")
	}
	if _, ok := apperr.From(m.DeleteBackup(instanceID, "../x")); !ok {
		t.Fatalf("expected app error for invalid backup delete")
	}
	if err := m.DeleteBackup(instanceID, validName); err != nil {
		t.Fatalf("DeleteBackup: %v", err)
	}
	items, _ = m.ListBackups(instanceID)
	if len(items) != 0 {
		t.Fatalf("backup not deleted: %+v", items)
	}
}

func TestRedisAndDisabledGuards(t *testing.T) {
	m := testManager(t)
	if err := m.CreateDatabase(Connection{Engine: "redis", Host: "127.0.0.1", Port: 6379}, "app"); err == nil {
		t.Fatalf("redis create database should be unsupported")
	}
	disabled := NewManager(config.DatabasesConfig{Enabled: false, BackupDir: t.TempDir()}, config.DockerConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if _, err := disabled.ListBackups("11111111-2222-3333-4444-555555555555"); err == nil {
		t.Fatalf("disabled manager should reject calls")
	}
}
