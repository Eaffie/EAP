package socket

import (
	"os"
	"runtime"
	"strconv"
	"strings"
)

// HostStats 是 1.4.0 新增的那批「机器画像」:系统名 / 核数 / 负载 / 内存总量 / 硬盘 / 连接数。
//
// 【为什么单独一个文件、全部读 /proc】这些字段老节点一个都没有,面板拿来只是「多显示几行」,
// 绝不能因为读某个文件失败就让整个上报挂掉 —— 上报一挂,那台机器在面板上就离线了。
// 所以这里每个函数都自己兜底:读不到就返回 0 / 空串,调用方不做任何判断。
//
// 用 /proc 而不是引第三方库:节点二进制是要下发到几十台机器上的,多一个依赖就多一份
// 交叉编译和体积风险;这几个文件在 Linux 上格式二十年没变过,读法稳定。
type HostStats struct {
	OS        string
	Cores     int
	Load1     float64
	Load5     float64
	Load15    float64
	MemUsed   uint64
	MemTotal  uint64
	DiskUsed  uint64
	DiskTotal uint64
	TCPCount  int
	UDPCount  int
}

// collectHostStats 采集一次,任何一项失败都只影响它自己。
func collectHostStats() HostStats {
	h := HostStats{
		OS:    readOSName(),
		Cores: runtime.NumCPU(),
	}
	h.Load1, h.Load5, h.Load15 = readLoadAvg()
	h.MemTotal, h.MemUsed = readMemInfo()
	h.DiskTotal, h.DiskUsed = readDiskUsage("/")
	h.TCPCount = countProcNetConn("/proc/net/tcp", "/proc/net/tcp6")
	h.UDPCount = countProcNetConn("/proc/net/udp", "/proc/net/udp6")
	return h
}

// readOSName 读 /etc/os-release 的 PRETTY_NAME(如 "Ubuntu 22.04.4 LTS"),
// 没有这个文件(精简镜像 / 非发行版)就退到 /proc/version 里的内核版本。
func readOSName() string {
	if b, err := os.ReadFile("/etc/os-release"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "PRETTY_NAME=") {
				continue
			}
			name := strings.Trim(strings.TrimPrefix(line, "PRETTY_NAME="), "\"'")
			name = strings.TrimSpace(name)
			if name != "" {
				return clipRunes(name, 64)
			}
		}
	}
	if b, err := os.ReadFile("/proc/version"); err == nil {
		// "Linux version 5.15.0-144-generic (buildd@lcy02) ..." → "Linux 5.15.0-144-generic"
		fields := strings.Fields(string(b))
		if len(fields) >= 3 {
			return clipRunes(fields[0]+" "+fields[2], 64)
		}
	}
	return ""
}

// readLoadAvg 读 /proc/loadavg 的前三个数(1/5/15 分钟平均负载)。
func readLoadAvg() (float64, float64, float64) {
	b, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return 0, 0, 0
	}
	fields := strings.Fields(string(b))
	var out [3]float64
	for i := 0; i < 3 && i < len(fields); i++ {
		v, err := strconv.ParseFloat(fields[i], 64)
		if err != nil {
			return out[0], out[1], out[2]
		}
		out[i] = v
	}
	return out[0], out[1], out[2]
}

// readMemInfo 从 /proc/meminfo 算「已用 / 总量」,单位字节。
// 已用 = MemTotal - MemAvailable(和 free -h 的 used 口径一致);
// 内核太老没有 MemAvailable 时用 MemFree+Buffers+Cached 兜底。
func readMemInfo() (total, used uint64) {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	var memTotal, memAvail, memFree, buffers, cached uint64
	haveAvail := false
	for _, line := range strings.Split(string(b), "\n") {
		key, val, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		kb, err := parseMeminfoKB(val)
		if err != nil {
			continue
		}
		switch key {
		case "MemTotal":
			memTotal = kb
		case "MemAvailable":
			memAvail, haveAvail = kb, true
		case "MemFree":
			memFree = kb
		case "Buffers":
			buffers = kb
		case "Cached":
			cached = kb
		}
	}
	if memTotal == 0 {
		return 0, 0
	}
	if !haveAvail {
		memAvail = memFree + buffers + cached
	}
	if memAvail > memTotal {
		memAvail = memTotal
	}
	return memTotal, memTotal - memAvail
}

// parseMeminfoKB 把 "  4026531840 kB" 这种值转成字节。
func parseMeminfoKB(v string) (uint64, error) {
	fields := strings.Fields(v)
	if len(fields) == 0 {
		return 0, strconv.ErrSyntax
	}
	n, err := strconv.ParseUint(fields[0], 10, 64)
	if err != nil {
		return 0, err
	}
	return n * 1024, nil
}

// countProcNetConn 数 /proc/net/{tcp,tcp6,udp,udp6} 里的连接行数(去掉表头)。
// 每个文件第一行是表头(含 local_address),空行不算。
func countProcNetConn(paths ...string) int {
	n := 0
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			if strings.TrimSpace(line) == "" || strings.Contains(line, "local_address") {
				continue
			}
			n++
		}
	}
	return n
}

// clipRunes 按字符(不是字节)截断,避免把中文系统名截成半个字。
func clipRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
