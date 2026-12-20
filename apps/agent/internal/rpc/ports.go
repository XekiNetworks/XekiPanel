package rpc

import (
	"bufio"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type PortInfo struct {
	Protocol string  `json:"protocol"`
	Address  string  `json:"address"`
	Port     int     `json:"port"`
	State    string  `json:"state"`
	PID      *int    `json:"pid"`
	Process  *string `json:"process"`
}

type PortListResult struct {
	Items []PortInfo `json:"items"`
	Total int        `json:"total"`
}

type portWithInode struct {
	info  PortInfo
	inode uint64
}

type socketOwner struct {
	pid     int
	process string
}

func decodeProcAddress(addrHex string, ipv6 bool) (string, bool) {
	raw, err := hex.DecodeString(addrHex)
	if err != nil {
		return "", false
	}
	if !ipv6 {
		if len(raw) != 4 {
			return "", false
		}
		return net.IPv4(raw[3], raw[2], raw[1], raw[0]).String(), true
	}
	if len(raw) != 16 {
		return "", false
	}
	ordered := make([]byte, 16)
	// /proc/net/tcp6 stores each 32-bit word in host byte order (little-endian on supported targets).
	for word := 0; word < 4; word++ {
		for offset := 0; offset < 4; offset++ {
			ordered[word*4+offset] = raw[word*4+3-offset]
		}
	}
	return net.IP(ordered).String(), true
}

func parseProcNet(path, protocol string) ([]portWithInode, error) {
	file, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	defer file.Close()

	ipv6 := strings.HasSuffix(protocol, "6")
	tcp := strings.HasPrefix(protocol, "tcp")
	result := make([]portWithInode, 0, 16)
	scanner := bufio.NewScanner(file)
	first := true
	for scanner.Scan() {
		if first {
			first = false
			continue
		}
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 {
			continue
		}
		stateHex := fields[3]
		state := ""
		if tcp {
			if stateHex != "0A" {
				continue
			}
			state = "LISTEN"
		} else {
			// 07 is UDP CLOSE (unconnected listening socket); connected UDP sockets have a remote peer.
			if stateHex != "07" {
				continue
			}
			state = "UNCONN"
		}
		addrHex, portHex, ok := strings.Cut(fields[1], ":")
		if !ok {
			continue
		}
		portValue, err := strconv.ParseUint(portHex, 16, 16)
		if err != nil || portValue == 0 {
			continue
		}
		address, ok := decodeProcAddress(addrHex, ipv6)
		if !ok {
			continue
		}
		inode, _ := strconv.ParseUint(fields[9], 10, 64)
		result = append(result, portWithInode{
			info: PortInfo{
				Protocol: protocol,
				Address:  address,
				Port:     int(portValue),
				State:    state,
			},
			inode: inode,
		})
	}
	return result, scanner.Err()
}

func resolveSocketOwners(wanted map[uint64]struct{}) map[uint64]socketOwner {
	owners := make(map[uint64]socketOwner, len(wanted))
	if len(wanted) == 0 {
		return owners
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return owners
	}
	for _, entry := range entries {
		if len(owners) == len(wanted) {
			break
		}
		if !entry.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 {
			continue
		}
		fdDir := filepath.Join("/proc", entry.Name(), "fd")
		fds, err := os.ReadDir(fdDir)
		if err != nil {
			continue
		}
		for _, fd := range fds {
			link, err := os.Readlink(filepath.Join(fdDir, fd.Name()))
			if err != nil || !strings.HasPrefix(link, "socket:[") || !strings.HasSuffix(link, "]") {
				continue
			}
			inode, err := strconv.ParseUint(link[len("socket:["):len(link)-1], 10, 64)
			if err != nil {
				continue
			}
			if _, needed := wanted[inode]; !needed {
				continue
			}
			if _, exists := owners[inode]; exists {
				continue
			}
			commRaw, _ := os.ReadFile(filepath.Join("/proc", entry.Name(), "comm"))
			owners[inode] = socketOwner{pid: pid, process: truncateRunes(strings.TrimSpace(string(commRaw)), 250)}
		}
	}
	return owners
}

func (h *Handler) listPorts() (PortListResult, *Error) {
	protocols := []struct {
		name string
		path string
	}{
		{"tcp", "/proc/net/tcp"},
		{"tcp6", "/proc/net/tcp6"},
		{"udp", "/proc/net/udp"},
		{"udp6", "/proc/net/udp6"},
	}
	all := make([]portWithInode, 0, 32)
	for _, protocol := range protocols {
		items, err := parseProcNet(protocol.path, protocol.name)
		if err != nil {
			return PortListResult{}, &Error{Code: "system_error", Message: "无法读取端口列表"}
		}
		all = append(all, items...)
	}

	wanted := make(map[uint64]struct{})
	for _, item := range all {
		if item.inode != 0 {
			wanted[item.inode] = struct{}{}
		}
	}
	owners := resolveSocketOwners(wanted)
	for i := range all {
		if owner, ok := owners[all[i].inode]; ok {
			pid := owner.pid
			process := owner.process
			all[i].info.PID = &pid
			all[i].info.Process = &process
		}
	}

	sort.SliceStable(all, func(i, j int) bool {
		if all[i].info.Port != all[j].info.Port {
			return all[i].info.Port < all[j].info.Port
		}
		if all[i].info.Protocol != all[j].info.Protocol {
			return all[i].info.Protocol < all[j].info.Protocol
		}
		return all[i].info.Address < all[j].info.Address
	})
	items := make([]PortInfo, 0, len(all))
	for _, item := range all {
		items = append(items, item.info)
	}
	return PortListResult{Items: items, Total: len(items)}, nil
}
