package metrics

import (
	"bufio"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const sectorsPerBlock = 512

type cpuTimes struct {
	total uint64
	idle  uint64
}

type netCounters struct {
	rx uint64
	tx uint64
}

type diskCounters struct {
	reads      uint64
	readBytes  uint64
	writes     uint64
	writeBytes uint64
}

type Collector struct {
	mu       sync.Mutex
	procRoot string
	sysRoot  string
	mount    string

	prevAt    time.Time
	prevCPU   cpuTimes
	hasPrev   bool
	prevNet   map[string]netCounters
	prevDisks map[string]diskCounters
}

func NewCollector() *Collector {
	return &Collector{
		procRoot: "/proc",
		sysRoot:  "/sys",
		mount:    "/",
	}
}

func clamp(value, min, max float64) float64 {
	if math.IsNaN(value) || value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

func parseCPUStat(path string) (cpuTimes, error) {
	file, err := os.Open(path)
	if err != nil {
		return cpuTimes{}, err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 5 || fields[0] != "cpu" {
			continue
		}
		var values [8]uint64
		for i := 0; i < 8 && i+1 < len(fields); i++ {
			parsed, err := strconv.ParseUint(fields[i+1], 10, 64)
			if err != nil {
				return cpuTimes{}, err
			}
			values[i] = parsed
		}
		// guest/guest_nice are already accounted for in user/nice; summing the first eight fields avoids double counting.
		total := values[0] + values[1] + values[2] + values[3] + values[4] + values[5] + values[6] + values[7]
		idle := values[3] + values[4]
		return cpuTimes{total: total, idle: idle}, nil
	}
	return cpuTimes{}, fmt.Errorf("cpu line not found in %s", path)
}

func readMeminfo(path string) (map[string]uint64, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	result := make(map[string]uint64, 32)
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		key, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		value, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		if len(fields) > 1 && fields[1] == "kB" {
			value *= 1024
		}
		result[strings.TrimSpace(key)] = value
	}
	return result, scanner.Err()
}

func readLoadavg(path string) (load1, load5, load15 float64, processCount int, err error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	fields := strings.Fields(string(raw))
	if len(fields) < 4 {
		return 0, 0, 0, 0, fmt.Errorf("unexpected loadavg format")
	}
	if load1, err = strconv.ParseFloat(fields[0], 64); err != nil {
		return 0, 0, 0, 0, err
	}
	if load5, err = strconv.ParseFloat(fields[1], 64); err != nil {
		return 0, 0, 0, 0, err
	}
	if load15, err = strconv.ParseFloat(fields[2], 64); err != nil {
		return 0, 0, 0, 0, err
	}
	if _, total, ok := strings.Cut(fields[3], "/"); ok {
		processCount, _ = strconv.Atoi(total)
	}
	return load1, load5, load15, processCount, nil
}

func readUptime(path string) (float64, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return 0, fmt.Errorf("unexpected uptime format")
	}
	return strconv.ParseFloat(fields[0], 64)
}

func skipNetworkInterface(name string) bool {
	if name == "lo" {
		return true
	}
	for _, prefix := range []string{"docker", "veth", "br-", "virbr", "cni", "flannel", "cali", "vxlan", "tunl", "kube-ipvs", "dummy"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func parseNetDev(path string) (map[string]netCounters, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	result := make(map[string]netCounters)
	scanner := bufio.NewScanner(file)
	first := true
	for scanner.Scan() {
		if first {
			first = false
			continue
		}
		name, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		name = strings.TrimSpace(name)
		if skipNetworkInterface(name) {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) < 16 {
			continue
		}
		rx, errRx := strconv.ParseUint(fields[0], 10, 64)
		tx, errTx := strconv.ParseUint(fields[8], 10, 64)
		if errRx != nil || errTx != nil {
			continue
		}
		result[name] = netCounters{rx: rx, tx: tx}
	}
	return result, scanner.Err()
}

func allowedBlockDevices(sysRoot string) map[string]struct{} {
	entries, err := os.ReadDir(filepath.Join(sysRoot, "block"))
	if err != nil {
		return nil
	}
	allowed := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		skip := false
		for _, prefix := range []string{"loop", "ram", "zram", "sr", "fd", "dm-", "md", "nbd"} {
			if strings.HasPrefix(name, prefix) {
				skip = true
				break
			}
		}
		if !skip {
			allowed[name] = struct{}{}
		}
	}
	return allowed
}

func parseDiskstats(path string, allowed map[string]struct{}) (map[string]diskCounters, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	result := make(map[string]diskCounters)
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 {
			continue
		}
		name := fields[2]
		if allowed != nil {
			if _, ok := allowed[name]; !ok {
				continue
			}
		} else if skipNetworkInterface(name) || strings.HasPrefix(name, "loop") || strings.HasPrefix(name, "ram") {
			continue
		}
		reads, err1 := strconv.ParseUint(fields[3], 10, 64)
		readSectors, err2 := strconv.ParseUint(fields[5], 10, 64)
		writes, err3 := strconv.ParseUint(fields[7], 10, 64)
		writeSectors, err4 := strconv.ParseUint(fields[9], 10, 64)
		if err1 != nil || err2 != nil || err3 != nil || err4 != nil {
			continue
		}
		result[name] = diskCounters{
			reads:      reads,
			readBytes:  readSectors * sectorsPerBlock,
			writes:     writes,
			writeBytes: writeSectors * sectorsPerBlock,
		}
	}
	return result, scanner.Err()
}

func counterDelta(current, previous uint64) float64 {
	if current >= previous {
		return float64(current - previous)
	}
	return float64(current)
}

func (c *Collector) Collect() (TelemetryMetrics, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := time.Now()
	cpu, err := parseCPUStat(filepath.Join(c.procRoot, "stat"))
	if err != nil {
		return TelemetryMetrics{}, fmt.Errorf("read cpu stat: %w", err)
	}
	meminfo, err := readMeminfo(filepath.Join(c.procRoot, "meminfo"))
	if err != nil {
		return TelemetryMetrics{}, fmt.Errorf("read meminfo: %w", err)
	}
	load1, load5, load15, processCount, err := readLoadavg(filepath.Join(c.procRoot, "loadavg"))
	if err != nil {
		return TelemetryMetrics{}, fmt.Errorf("read loadavg: %w", err)
	}
	uptimeSeconds, err := readUptime(filepath.Join(c.procRoot, "uptime"))
	if err != nil {
		return TelemetryMetrics{}, fmt.Errorf("read uptime: %w", err)
	}
	netNow, netErr := parseNetDev(filepath.Join(c.procRoot, "net", "dev"))
	if netErr != nil {
		netNow = map[string]netCounters{}
	}
	disksNow, diskErr := parseDiskstats(filepath.Join(c.procRoot, "diskstats"), allowedBlockDevices(c.sysRoot))
	if diskErr != nil {
		disksNow = map[string]diskCounters{}
	}

	elapsed := 0.0
	if c.hasPrev {
		elapsed = now.Sub(c.prevAt).Seconds()
	}
	cpuPercent := 0.0
	if c.hasPrev && elapsed > 0 && cpu.total > c.prevCPU.total {
		totalDelta := float64(cpu.total - c.prevCPU.total)
		idleDelta := counterDelta(cpu.idle, c.prevCPU.idle)
		cpuPercent = clamp((1.0-idleDelta/totalDelta)*100.0, 0, 100)
	}

	var rxTotal, txTotal uint64
	var rxRate, txRate float64
	for name, counters := range netNow {
		rxTotal += counters.rx
		txTotal += counters.tx
		if prev, ok := c.prevNet[name]; ok && elapsed > 0 {
			rxRate += counterDelta(counters.rx, prev.rx) / elapsed
			txRate += counterDelta(counters.tx, prev.tx) / elapsed
		}
	}

	var readBytes, writeBytes, readIops, writeIops float64
	for name, counters := range disksNow {
		if prev, ok := c.prevDisks[name]; ok && elapsed > 0 {
			readBytes += counterDelta(counters.readBytes, prev.readBytes) / elapsed
			writeBytes += counterDelta(counters.writeBytes, prev.writeBytes) / elapsed
			readIops += counterDelta(counters.reads, prev.reads) / elapsed
			writeIops += counterDelta(counters.writes, prev.writes) / elapsed
		}
	}

	memTotal := meminfo["MemTotal"]
	available := meminfo["MemAvailable"]
	if _, ok := meminfo["MemAvailable"]; !ok {
		available = meminfo["MemFree"] + meminfo["Buffers"] + meminfo["Cached"]
	}
	if available > memTotal {
		available = memTotal
	}
	used := memTotal - available
	memPercent := 0.0
	if memTotal > 0 {
		memPercent = clamp(float64(used)/float64(memTotal)*100.0, 0, 100)
	}
	cached := meminfo["Cached"] + meminfo["SReclaimable"]
	if cached > meminfo["Shmem"] {
		cached -= meminfo["Shmem"]
	} else {
		cached = 0
	}
	swapTotal := meminfo["SwapTotal"]
	swapUsed := uint64(0)
	if swapTotal > meminfo["SwapFree"] {
		swapUsed = swapTotal - meminfo["SwapFree"]
	}

	diskTotal, diskAvailable := diskCapacity(c.mount)
	diskUsed := diskTotal - diskAvailable
	if diskUsed < 0 {
		diskUsed = 0
	}
	diskPercent := 0.0
	if diskTotal > 0 {
		diskPercent = clamp(float64(diskUsed)/float64(diskTotal)*100.0, 0, 100)
	}

	c.prevAt = now
	c.prevCPU = cpu
	c.hasPrev = true
	c.prevNet = netNow
	c.prevDisks = disksNow

	return TelemetryMetrics{
		CPUPercent: cpuPercent,
		Load1:      load1,
		Load5:      load5,
		Load15:     load15,
		Memory: MemoryMetrics{
			TotalBytes:     int64(memTotal),
			UsedBytes:      int64(used),
			AvailableBytes: int64(available),
			CachedBytes:    int64(cached),
			UsagePercent:   memPercent,
			SwapTotalBytes: int64(swapTotal),
			SwapUsedBytes:  int64(swapUsed),
		},
		Disk: DiskMetrics{
			Mount:            c.mount,
			TotalBytes:       diskTotal,
			UsedBytes:        diskUsed,
			AvailableBytes:   diskAvailable,
			UsagePercent:     diskPercent,
			ReadBytesPerSec:  readBytes,
			WriteBytesPerSec: writeBytes,
			ReadIops:         readIops,
			WriteIops:        writeIops,
		},
		Network: NetworkMetrics{
			RxBytesPerSec: rxRate,
			TxBytesPerSec: txRate,
			RxTotalBytes:  int64(rxTotal),
			TxTotalBytes:  int64(txTotal),
		},
		UptimeSeconds: uptimeSeconds,
		ProcessCount:  processCount,
	}, nil
}
