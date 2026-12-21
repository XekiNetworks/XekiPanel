package rpc

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestParseProcStatWithComplexName(t *testing.T) {
	raw := "1234 (my (weird) proc) S 1 1234 1234 0 -1 4194304 10 0 0 0 11 22 0 0 20 0 1 0 999 123456 77 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
	stat, err := parseProcStat(raw)
	if err != nil {
		t.Fatalf("parseProcStat: %v", err)
	}
	if stat.name != "my (weird) proc" || stat.state != "S" || stat.ppid != 1 {
		t.Fatalf("unexpected header fields: %+v", stat)
	}
	if stat.utime != 11 || stat.stime != 22 || stat.rss != 77 {
		t.Fatalf("unexpected counters: %+v", stat)
	}
	if _, err := parseProcStat("broken"); err == nil {
		t.Fatalf("expected error for malformed stat")
	}
}

func TestDecodeProcAddress(t *testing.T) {
	tests := []struct {
		hex   string
		ipv6  bool
		want  string
		valid bool
	}{
		{"0100007F", false, "127.0.0.1", true},
		{"00000000", false, "0.0.0.0", true},
		{"00000000000000000000000001000000", true, "::1", true},
		{"00000000000000000000000000000000", true, "::", true},
		{"zzzz", false, "", false},
	}
	for _, tc := range tests {
		got, ok := decodeProcAddress(tc.hex, tc.ipv6)
		if ok != tc.valid || got != tc.want {
			t.Errorf("decodeProcAddress(%q, %v) = (%q, %v), want (%q, %v)", tc.hex, tc.ipv6, got, ok, tc.want, tc.valid)
		}
	}
}

func TestParseProcNet(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tcp")
	content := `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0
   1: 0100007F:2328 0100007F:C350 01 00000000:00000000 00:00000000 00000000     0        0 22222 1 0000000000000000 20 4 30 10 -1
`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	items, err := parseProcNet(path, "tcp")
	if err != nil {
		t.Fatalf("parseProcNet: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected one listening socket, got %d", len(items))
	}
	item := items[0]
	if item.info.Address != "127.0.0.1" || item.info.Port != 8080 || item.info.State != "LISTEN" || item.inode != 12345 {
		t.Fatalf("unexpected parsed item: %+v", item)
	}
}

func TestKillProcessGuards(t *testing.T) {
	handler := NewHandler()
	if _, rpcErr := handler.killProcess(killProcessParams{PID: 1, Signal: "SIGTERM"}); rpcErr == nil || rpcErr.Code != "permission_denied" {
		t.Fatalf("pid 1 must be rejected, got %+v", rpcErr)
	}
	if _, rpcErr := handler.killProcess(killProcessParams{PID: handler.selfPID, Signal: "SIGTERM"}); rpcErr == nil || rpcErr.Code != "permission_denied" {
		t.Fatalf("self pid must be rejected, got %+v", rpcErr)
	}
	if _, rpcErr := handler.killProcess(killProcessParams{PID: 999999, Signal: "SIGTERM"}); rpcErr == nil || rpcErr.Code != "not_found" {
		t.Fatalf("missing pid should return not_found, got %+v", rpcErr)
	}
	if _, rpcErr := handler.killProcess(killProcessParams{PID: 999999, Signal: "SIGBOGUS"}); rpcErr == nil || rpcErr.Code != "invalid_params" {
		t.Fatalf("unknown signal should return invalid_params, got %+v", rpcErr)
	}
}

func TestServicesRPCDispatch(t *testing.T) {
	handler := NewHandler()
	if _, rpcErr := handler.Handle("services.list", json.RawMessage(`{}`)); rpcErr == nil || rpcErr.Code != "services_unavailable" {
		t.Fatalf("expected services_unavailable, got %+v", rpcErr)
	}
	if _, rpcErr := handler.Handle("services.unknown", json.RawMessage(`{}`)); rpcErr == nil || rpcErr.Code != "services_unavailable" {
		t.Fatalf("expected services_unavailable for prefix dispatch, got %+v", rpcErr)
	}
}

func TestHandleDispatch(t *testing.T) {
	handler := NewHandler()
	if _, rpcErr := handler.Handle("system.unknown", json.RawMessage(`{}`)); rpcErr == nil || rpcErr.Code != "method_not_found" {
		t.Fatalf("expected method_not_found, got %+v", rpcErr)
	}
	if _, rpcErr := handler.Handle("system.processes", json.RawMessage(`{"query":`)); rpcErr == nil || rpcErr.Code != "invalid_params" {
		t.Fatalf("expected invalid_params, got %+v", rpcErr)
	}
	result, rpcErr := handler.Handle("system.processes", json.RawMessage(`{"limit":3}`))
	if rpcErr != nil {
		t.Fatalf("listProcesses failed: %+v", rpcErr)
	}
	list, ok := result.(ProcessListResult)
	if !ok || list.Limit != 3 || list.Total < 1 || len(list.Items) > 3 {
		t.Fatalf("unexpected process result: %+v", result)
	}
}
