package metrics

import (
	"bufio"
	"os"
	"runtime"
	"strings"
	"syscall"
)

func readOSName() string {
	file, err := os.Open("/etc/os-release")
	if err != nil {
		return runtime.GOOS
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "PRETTY_NAME=") {
			continue
		}
		value := strings.TrimPrefix(line, "PRETTY_NAME=")
		value = strings.Trim(value, `"'`)
		if value != "" {
			return value
		}
	}
	return runtime.GOOS
}

func readCPUModel() string {
	file, err := os.Open("/proc/cpuinfo")
	if err != nil {
		return "Unknown"
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	var model, hardware string
	for scanner.Scan() {
		line := scanner.Text()
		key, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		switch key {
		case "model name":
			if model == "" {
				model = value
			}
		case "Hardware":
			if hardware == "" {
				hardware = value
			}
		}
	}
	if model != "" {
		return model
	}
	if hardware != "" {
		return hardware
	}
	return "Unknown"
}

func readTotalMemoryBytes() int64 {
	meminfo, err := readMeminfo("/proc/meminfo")
	if err != nil {
		return 0
	}
	return int64(meminfo["MemTotal"])
}

func diskCapacity(mount string) (total, available int64) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(mount, &stat); err != nil {
		return 0, 0
	}
	blockSize := uint64(stat.Bsize)
	totalU := stat.Blocks * blockSize
	availU := stat.Bavail * blockSize
	if totalU > uint64(^uint64(0)>>1) {
		totalU = uint64(^uint64(0) >> 1)
	}
	return int64(totalU), int64(availU)
}

func CollectSystemInfo() SystemInfo {
	hostname, err := os.Hostname()
	if err != nil || hostname == "" {
		hostname = "linux"
	}
	kernel, _ := os.ReadFile("/proc/sys/kernel/osrelease")
	if len(kernel) == 0 {
		kernel = []byte(runtime.GOOS)
	}
	totalDisk, _ := diskCapacity("/")
	return SystemInfo{
		Hostname:         hostname,
		OS:               readOSName(),
		Kernel:           strings.TrimSpace(string(kernel)),
		Arch:             runtime.GOARCH,
		CPUModel:         readCPUModel(),
		CPUCores:         runtime.NumCPU(),
		TotalMemoryBytes: readTotalMemoryBytes(),
		TotalDiskBytes:   totalDisk,
	}
}
