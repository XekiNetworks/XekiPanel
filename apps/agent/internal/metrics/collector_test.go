package metrics

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeTemp(t *testing.T, dir, name, content string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
	return path
}

func TestParseCPUStat(t *testing.T) {
	dir := t.TempDir()
	path := writeTemp(t, dir, "stat", "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4 5 6 7 8 0 0\n")
	times, err := parseCPUStat(path)
	if err != nil {
		t.Fatalf("parseCPUStat: %v", err)
	}
	if times.total != 1000 || times.idle != 850 {
		t.Fatalf("unexpected cpu times: %+v", times)
	}
}

func TestReadMeminfo(t *testing.T) {
	path := writeTemp(t, t.TempDir(), "meminfo", "MemTotal:       16384 kB\nMemAvailable:    8192 kB\nSwapTotal:           0 kB\nHugePages_Total:     0\n")
	info, err := readMeminfo(path)
	if err != nil {
		t.Fatalf("readMeminfo: %v", err)
	}
	if info["MemTotal"] != 16384*1024 || info["MemAvailable"] != 8192*1024 || info["SwapTotal"] != 0 {
		t.Fatalf("unexpected meminfo: %+v", info)
	}
}

func TestParseNetDevSkipsLoopbackAndVirtualInterfaces(t *testing.T) {
	content := `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 1000 1 0 0 0 0 0 0 1000 1 0 0 0 0 0 0
docker0: 2000 2 0 0 0 0 0 0 2000 2 0 0 0 0 0 0
  eth0: 5000 5 0 0 0 0 0 0 7000 7 0 0 0 0 0 0
`
	path := writeTemp(t, t.TempDir(), "dev", content)
	counters, err := parseNetDev(path)
	if err != nil {
		t.Fatalf("parseNetDev: %v", err)
	}
	if len(counters) != 1 {
		t.Fatalf("expected only eth0, got %+v", counters)
	}
	if counters["eth0"].rx != 5000 || counters["eth0"].tx != 7000 {
		t.Fatalf("unexpected eth0 counters: %+v", counters["eth0"])
	}
}

func TestParseDiskstatsHonorsAllowedDeviceSet(t *testing.T) {
	content := `   8       0 sda 100 0 200 0 50 0 60 0 0 10 10
   7       0 loop0 1 0 2 0 3 0 4 0 0 0 0
 259       0 nvme0n1 7 0 8 0 9 0 10 0 0 0 0
`
	path := writeTemp(t, t.TempDir(), "diskstats", content)
	allowed := map[string]struct{}{"sda": {}, "nvme0n1": {}}
	counters, err := parseDiskstats(path, allowed)
	if err != nil {
		t.Fatalf("parseDiskstats: %v", err)
	}
	if len(counters) != 2 {
		t.Fatalf("expected sda and nvme0n1, got %+v", counters)
	}
	if counters["sda"].readBytes != 200*sectorsPerBlock || counters["sda"].writeBytes != 60*sectorsPerBlock {
		t.Fatalf("unexpected sda counters: %+v", counters["sda"])
	}
	if counters["sda"].reads != 100 || counters["sda"].writes != 50 {
		t.Fatalf("unexpected sda iops counters: %+v", counters["sda"])
	}
}

func TestCollectorProducesValidMetrics(t *testing.T) {
	collector := NewCollector()
	if _, err := collector.Collect(); err != nil {
		t.Fatalf("first Collect: %v", err)
	}
	time.Sleep(25 * time.Millisecond)
	metrics, err := collector.Collect()
	if err != nil {
		t.Fatalf("second Collect: %v", err)
	}
	if metrics.CPUPercent < 0 || metrics.CPUPercent > 100 {
		t.Fatalf("cpu percent out of range: %v", metrics.CPUPercent)
	}
	if metrics.Memory.TotalBytes <= 0 || metrics.Memory.UsagePercent < 0 || metrics.Memory.UsagePercent > 100 {
		t.Fatalf("unexpected memory metrics: %+v", metrics.Memory)
	}
	if metrics.Disk.TotalBytes <= 0 || metrics.Disk.UsagePercent < 0 || metrics.Disk.UsagePercent > 100 {
		t.Fatalf("unexpected disk metrics: %+v", metrics.Disk)
	}
	if metrics.UptimeSeconds <= 0 || metrics.Load1 < 0 {
		t.Fatalf("unexpected uptime/load: %+v", metrics)
	}
	if metrics.Network.RxTotalBytes < 0 || metrics.Network.RxBytesPerSec < 0 {
		t.Fatalf("unexpected network metrics: %+v", metrics.Network)
	}
}

func TestCollectSystemInfo(t *testing.T) {
	info := CollectSystemInfo()
	if info.Hostname == "" || info.Arch == "" || info.CPUCores < 1 {
		t.Fatalf("incomplete system info: %+v", info)
	}
	if info.TotalMemoryBytes <= 0 || info.TotalDiskBytes <= 0 {
		t.Fatalf("invalid capacity in system info: %+v", info)
	}
}
