package update

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUpdateReplacesExecutableAndVerifiesChecksum(t *testing.T) {
	payload := []byte("#!/bin/sh\necho new-agent\n")
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/agent" {
			_, _ = w.Write(payload)
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	dir := t.TempDir()
	exe := filepath.Join(dir, "xekipanel-agent")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	m := NewManager("0.1.0")
	exited := make(chan struct{}, 1)
	m.SetRestart(func() (string, error) { return exe, nil }, func() { exited <- struct{}{} })
	_ = m.client
	m.client = server.Client()

	result, err := m.Update(Request{URL: server.URL + "/agent", SHA256: digest, Version: "0.2.0"})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if result.PreviousVersion != "0.1.0" || result.Version != "0.2.0" || !result.OK {
		t.Fatalf("unexpected result: %+v", result)
	}
	updated, _ := os.ReadFile(exe)
	if string(updated) != string(payload) {
		t.Fatalf("executable not replaced")
	}
	select {
	case <-exited:
	case <-time.After(2 * time.Second):
		t.Fatalf("restart callback not invoked")
	}

	m2 := NewManager("0.1.0")
	m2.SetRestart(func() (string, error) { return exe, nil }, func() {})
	if _, err := m2.Update(Request{URL: server.URL + "/agent", SHA256: hex.EncodeToString(make([]byte, 32)), Version: "0.3.0"}); err == nil {
		t.Fatalf("checksum mismatch should fail")
	}
	if _, err := m2.Update(Request{URL: "ftp://bad", SHA256: digest}); err == nil {
		t.Fatalf("invalid URL should fail")
	}
}
