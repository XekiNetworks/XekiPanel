package metrics

type SystemInfo struct {
	Hostname         string `json:"hostname"`
	OS               string `json:"os"`
	Kernel           string `json:"kernel"`
	Arch             string `json:"arch"`
	CPUModel         string `json:"cpuModel"`
	CPUCores         int    `json:"cpuCores"`
	TotalMemoryBytes int64  `json:"totalMemoryBytes"`
	TotalDiskBytes   int64  `json:"totalDiskBytes"`
}

type MemoryMetrics struct {
	TotalBytes     int64   `json:"totalBytes"`
	UsedBytes      int64   `json:"usedBytes"`
	AvailableBytes int64   `json:"availableBytes"`
	CachedBytes    int64   `json:"cachedBytes"`
	UsagePercent   float64 `json:"usagePercent"`
	SwapTotalBytes int64   `json:"swapTotalBytes"`
	SwapUsedBytes  int64   `json:"swapUsedBytes"`
}

type DiskMetrics struct {
	Mount            string  `json:"mount"`
	TotalBytes       int64   `json:"totalBytes"`
	UsedBytes        int64   `json:"usedBytes"`
	AvailableBytes   int64   `json:"availableBytes"`
	UsagePercent     float64 `json:"usagePercent"`
	ReadBytesPerSec  float64 `json:"readBytesPerSec"`
	WriteBytesPerSec float64 `json:"writeBytesPerSec"`
	ReadIops         float64 `json:"readIops"`
	WriteIops        float64 `json:"writeIops"`
}

type NetworkMetrics struct {
	RxBytesPerSec float64 `json:"rxBytesPerSec"`
	TxBytesPerSec float64 `json:"txBytesPerSec"`
	RxTotalBytes  int64   `json:"rxTotalBytes"`
	TxTotalBytes  int64   `json:"txTotalBytes"`
}

type TelemetryMetrics struct {
	CPUPercent    float64        `json:"cpuPercent"`
	Load1         float64        `json:"load1"`
	Load5         float64        `json:"load5"`
	Load15        float64        `json:"load15"`
	Memory        MemoryMetrics  `json:"memory"`
	Disk          DiskMetrics    `json:"disk"`
	Network       NetworkMetrics `json:"network"`
	UptimeSeconds float64        `json:"uptimeSeconds"`
	ProcessCount  int            `json:"processCount"`
}
