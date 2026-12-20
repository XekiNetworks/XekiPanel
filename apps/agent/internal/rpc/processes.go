package rpc

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type processListParams struct {
	Query string `json:"query"`
	Limit int    `json:"limit"`
}

type killProcessParams struct {
	PID    int    `json:"pid"`
	Signal string `json:"signal"`
}

type ProcessInfo struct {
	PID           int     `json:"pid"`
	PPID          int     `json:"ppid"`
	Name          string  `json:"name"`
	User          string  `json:"user"`
	State         string  `json:"state"`
	CPUPercent    float64 `json:"cpuPercent"`
	MemoryPercent float64 `json:"memoryPercent"`
	RSSBytes      int64   `json:"rssBytes"`
	Command       string  `json:"command"`
}

type ProcessListResult struct {
	Items []ProcessInfo `json:"items"`
	Total int           `json:"total"`
	Limit int           `json:"limit"`
}

type procStat struct {
	name  string
	state string
	ppid  int
	utime uint64
	stime uint64
	rss   int64
}

func parseProcStat(raw string) (procStat, error) {
	open := strings.IndexByte(raw, '(')
	closeIdx := strings.LastIndexByte(raw, ')')
	if open < 0 || closeIdx <= open || closeIdx+2 > len(raw) {
		return procStat{}, fmt.Errorf("unexpected stat format")
	}
	name := raw[open+1 : closeIdx]
	fields := strings.Fields(raw[closeIdx+2:])
	if len(fields) < 22 {
		return procStat{}, fmt.Errorf("short stat line")
	}
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return procStat{}, err
	}
	utime, err := strconv.ParseUint(fields[11], 10, 64)
	if err != nil {
		return procStat{}, err
	}
	stime, err := strconv.ParseUint(fields[12], 10, 64)
	if err != nil {
		return procStat{}, err
	}
	rssPages, err := strconv.ParseInt(fields[21], 10, 64)
	if err != nil {
		return procStat{}, err
	}
	return procStat{
		name:  name,
		state: fields[0],
		ppid:  ppid,
		utime: utime,
		stime: stime,
		rss:   rssPages,
	}, nil
}

func loadPasswd() map[uint32]string {
	users := map[uint32]string{0: "root"}
	file, err := os.Open("/etc/passwd")
	if err != nil {
		return users
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		parts := strings.Split(scanner.Text(), ":")
		if len(parts) < 3 {
			continue
		}
		uid, err := strconv.ParseUint(parts[2], 10, 32)
		if err != nil {
			continue
		}
		users[uint32(uid)] = parts[0]
	}
	return users
}

func totalMemoryBytes() int64 {
	file, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "MemTotal:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			return 0
		}
		kb, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return 0
		}
		return kb * 1024
	}
	return 0
}

func truncateRunes(value string, max int) string {
	if len(value) <= max {
		return value
	}
	runes := []rune(value)
	if len(runes) <= max {
		return value
	}
	return string(runes[:max]) + "…"
}

func readCommand(pid int, name string) string {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline"))
	if err != nil || len(raw) == 0 {
		return "[" + name + "]"
	}
	command := strings.TrimSpace(strings.ReplaceAll(string(raw), "\x00", " "))
	if command == "" {
		return "[" + name + "]"
	}
	return truncateRunes(command, 4000)
}

func (h *Handler) listProcesses(params processListParams) (ProcessListResult, *Error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	query := strings.ToLower(strings.TrimSpace(params.Query))
	limit := params.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}

	entries, err := os.ReadDir("/proc")
	if err != nil {
		return ProcessListResult{}, &Error{Code: "system_error", Message: "无法读取进程列表"}
	}
	users := loadPasswd()
	totalMemory := totalMemoryBytes()
	if totalMemory <= 0 {
		totalMemory = 1
	}
	pageSize := int64(os.Getpagesize())
	cores := float64(runtime.NumCPU())
	now := time.Now()
	elapsed := 0.0
	hasPrev := !h.prevProcAt.IsZero()
	if hasPrev {
		elapsed = now.Sub(h.prevProcAt).Seconds()
	}
	nextTicks := make(map[int]uint64, len(entries))

	matched := make([]ProcessInfo, 0, 128)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 {
			continue
		}
		procDir := filepath.Join("/proc", entry.Name())
		rawStat, err := os.ReadFile(filepath.Join(procDir, "stat"))
		if err != nil {
			continue
		}
		stat, err := parseProcStat(string(rawStat))
		if err != nil {
			continue
		}
		ticks := stat.utime + stat.stime
		nextTicks[pid] = ticks
		cpuPercent := 0.0
		if prevTicks, ok := h.prevProc[pid]; ok && hasPrev && elapsed > 0 && ticks >= prevTicks {
			// Linux reports utime/stime in USER_HZ (100 ticks/sec), so deltaTicks/elapsed == percent of one core.
			cpuPercent = float64(ticks-prevTicks) / elapsed
			if max := 100 * cores; cpuPercent > max {
				cpuPercent = max
			}
		}
		rssBytes := stat.rss * pageSize
		if rssBytes < 0 {
			rssBytes = 0
		}
		user := "unknown"
		if info, err := os.Stat(procDir); err == nil {
			if sys, ok := info.Sys().(*syscall.Stat_t); ok {
				if name, exists := users[sys.Uid]; exists {
					user = name
				} else {
					user = strconv.FormatUint(uint64(sys.Uid), 10)
				}
			}
		}
		command := readCommand(pid, stat.name)
		if query != "" {
			pidText := strconv.Itoa(pid)
			haystack := strings.ToLower(stat.name + " " + command + " " + user + " " + pidText)
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		matched = append(matched, ProcessInfo{
			PID:           pid,
			PPID:          stat.ppid,
			Name:          truncateRunes(stat.name, 250),
			User:          user,
			State:         stat.state,
			CPUPercent:    cpuPercent,
			MemoryPercent: float64(rssBytes) / float64(totalMemory) * 100,
			RSSBytes:      rssBytes,
			Command:       command,
		})
	}

	h.prevProc = nextTicks
	h.prevProcAt = now

	sort.SliceStable(matched, func(i, j int) bool {
		if matched[i].CPUPercent != matched[j].CPUPercent {
			return matched[i].CPUPercent > matched[j].CPUPercent
		}
		if matched[i].RSSBytes != matched[j].RSSBytes {
			return matched[i].RSSBytes > matched[j].RSSBytes
		}
		return matched[i].PID < matched[j].PID
	})
	total := len(matched)
	if len(matched) > limit {
		matched = matched[:limit]
	}
	if matched == nil {
		matched = []ProcessInfo{}
	}
	return ProcessListResult{Items: matched, Total: total, Limit: limit}, nil
}

func (h *Handler) killProcess(params killProcessParams) (any, *Error) {
	// PID 1 is init/systemd and the agent itself must never terminate through its own RPC surface.
	if params.PID <= 1 || params.PID == h.selfPID {
		return nil, &Error{Code: "permission_denied", Message: "禁止结束该进程"}
	}
	var sig syscall.Signal
	switch params.Signal {
	case "", "SIGTERM":
		sig = syscall.SIGTERM
	case "SIGKILL":
		sig = syscall.SIGKILL
	case "SIGINT":
		sig = syscall.SIGINT
	case "SIGHUP":
		sig = syscall.SIGHUP
	default:
		return nil, &Error{Code: "invalid_params", Message: "不支持的信号"}
	}
	if err := syscall.Kill(params.PID, sig); err != nil {
		return nil, osError(err)
	}
	return map[string]any{"pid": params.PID, "signal": params.Signal, "ok": true}, nil
}
