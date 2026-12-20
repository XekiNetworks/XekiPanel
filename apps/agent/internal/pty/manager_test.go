package pty

import (
	"bytes"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestManagerLifecycle(t *testing.T) {
	var mu sync.Mutex
	var output bytes.Buffer
	dataCh := make(chan struct{}, 32)
	exitCh := make(chan int, 2)

	manager := NewManager("/bin/sh", 1, func(_ string, data []byte) {
		mu.Lock()
		output.Write(data)
		mu.Unlock()
		select {
		case dataCh <- struct{}{}:
		default:
		}
	}, func(_ string, code int, _ string) {
		exitCh <- code
	})

	if err := manager.Open("s1", 100, 30); err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := manager.Open("s1", 100, 30); !errors.Is(err, ErrSessionExists) {
		t.Fatalf("duplicate open error = %v, want ErrSessionExists", err)
	}
	if err := manager.Open("s2", 100, 30); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("limit open error = %v, want ErrTooManySessions", err)
	}
	if err := manager.Write("s1", []byte("echo ARCO_PTY_OK\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := manager.Resize("s1", 120, 40); err != nil {
		t.Fatalf("Resize: %v", err)
	}

	deadline := time.After(5 * time.Second)
	for {
		mu.Lock()
		contains := strings.Contains(output.String(), "ARCO_PTY_OK")
		mu.Unlock()
		if contains {
			break
		}
		select {
		case <-dataCh:
		case <-deadline:
			t.Fatalf("timed out waiting for shell output, got %q", output.String())
		}
	}

	manager.Close("s1")
	select {
	case <-exitCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for exit callback")
	}
	if err := manager.Write("s1", []byte("x")); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("write after close error = %v, want ErrSessionNotFound", err)
	}
	if err := manager.Open("s1", 100, 30); err != nil {
		t.Fatalf("reopen after close: %v", err)
	}
	manager.CloseAll()
	select {
	case <-exitCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for CloseAll exit callback")
	}
}
