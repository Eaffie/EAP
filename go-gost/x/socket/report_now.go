package socket

import (
	"encoding/json"
	"net"
	"os"
	"strconv"
	"strings"

	"github.com/go-gost/x/config"
)

// ReportNow:立刻回报一次「这台机器现在到底在听哪些端口」。
//
// 【为什么需要】面板「重推配置」是逐条把转发推给节点的,单条失败只计数 —— 车主看到的
// 是「12 条已重推」,而那台机器上可能只起来了 9 个端口。以前没有任何办法确认,
// 只能等车友来说连不上。有了 ReportNow,面板推完可以立刻要一份真实清单,
// 拿库里的 forward.in_port 对一遍,缺的自动补推一次,还缺就明确告诉车主是哪几个端口。
//
// 回报内容:
//   - system          :和平时上报一样的系统信息(CPU/内存/流量/sing-box 状态/IPv6…)
//   - services        :gost 当前加载的全部服务(名字 + 监听地址 + 端口 + 是否暂停)
//   - singbox_inbounds: sing-box 配置里的入站条数(0 = 这台机器没有协议在跑)
//   - version         :节点程序版本
//
// 服务清单读的是 gost 自己的配置对象(config.Global().Services),不是 /proc ——
// 服务建好了但被暂停(Close 掉了监听)时端口当然不在,标出来交给面板按库里状态判断。
type reportNowService struct {
	Name   string `json:"name"`
	Addr   string `json:"addr"`
	Port   int    `json:"port"`
	Paused bool   `json:"paused,omitempty"`
}

// handleReportNow 处理面板下发的「立即回报」命令。不改任何配置,纯读。
func (w *WebSocketReporter) handleReportNow(data interface{}) (map[string]interface{}, error) {
	return map[string]interface{}{
		"version":          w.version,
		"system":           w.collectSystemInfo(),
		"services":         collectReportServices(),
		"singbox_inbounds": singboxInboundCount(),
	}, nil
}

// collectReportServices 把 gost 当前的服务清单整理成 {name, addr, port, paused}。
func collectReportServices() []reportNowService {
	out := make([]reportNowService, 0)
	cfg := config.Global()
	if cfg == nil {
		return out
	}
	for _, s := range cfg.Services {
		if s == nil || strings.TrimSpace(s.Name) == "" {
			continue
		}
		out = append(out, reportNowService{
			Name:   s.Name,
			Addr:   s.Addr,
			Port:   portOfAddr(s.Addr),
			Paused: isPausedConfig(s),
		})
	}
	return out
}

// portOfAddr 从监听地址里取端口:":20001" / "0.0.0.0:20001" / "[::]:20001" 都认。
func portOfAddr(addr string) int {
	if addr == "" {
		return 0
	}
	if _, port, err := net.SplitHostPort(addr); err == nil {
		if n, err := strconv.Atoi(port); err == nil {
			return n
		}
		return 0
	}
	// 兜底:异常写法(少了方括号的 IPv6 等)就取最后一个冒号后面的数字
	if i := strings.LastIndex(addr, ":"); i >= 0 && i+1 < len(addr) {
		if n, err := strconv.Atoi(strings.TrimSpace(addr[i+1:])); err == nil {
			return n
		}
	}
	return 0
}

// singboxInboundCount sing-box 配置里有几条入站(读文件,文件不在/坏了就是 0)。
func singboxInboundCount() int {
	b, err := os.ReadFile(singboxConfigPath())
	if err != nil {
		return 0
	}
	var cfg struct {
		Inbounds []json.RawMessage `json:"inbounds"`
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return 0
	}
	return len(cfg.Inbounds)
}
