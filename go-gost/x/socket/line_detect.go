package socket

import (
	"sync/atomic"
	"time"
)

// 三网线路类型检测:对三个固定目标各做一次 UDP traceroute,把【每跳 IP】原样回传。
//
// 【为什么只回 IP、不算 AS】AS 归属是「当前视角」的问题:同一个 IP 在不同 BGP 表里
// 可能属于不同的 origin AS,面板侧还有一张可维护的前缀表。节点只负责把「路上经过了
// 哪些 IP」如实带回来,判定放在面板做 —— 以后改判定规则不用再升级 8 台机器。
//
// 【为什么是异步的】节点处理命令是串行读循环(见 websocket_reporter.go 的 routeCommand),
// 一次 traceroute 最多 80 秒;同步跑会把车主改转发、建协议这些命令全堵在后面,
// 而且面板 send_msg 默认只等 10 秒。所以这里收到命令只回一个「已开始」,
// 真正的结果作为独立的 LineDetectResult 消息再发一次(带原 requestId)。
//
// 目标写死:电信 / 联通 / 移动各一个国内骨干测速点。不让车主改 —— 这条功能回答的是
// 「这台机器的回程走的是哪家、什么档次」,目标一变就没有可比性了。

const (
	lineDetectMaxHops   = 30
	lineDetectProbesHop = 3
	lineDetectProbeWait = time.Second
	lineDetectBudget    = 80 * time.Second
)

type lineTarget struct {
	Carrier string
	IP      string
}

// 固定目标(顺序 = 回传 results 的顺序,面板按下标/运营商名取)
var lineTargets = []lineTarget{
	{"ct", "202.96.209.133"},  // 电信·上海
	{"cu", "221.179.155.161"}, // 联通·北京
	{"cm", "211.136.192.6"},   // 移动·广东
}

type lineHop struct {
	TTL int    `json:"ttl"`
	IP  string `json:"ip"`
}

type lineResult struct {
	Carrier string    `json:"carrier"`
	OK      bool      `json:"ok"`
	Hops    []lineHop `json:"hops,omitempty"`
	MS      int64     `json:"ms"`
	Err     string    `json:"err,omitempty"`
}

type lineDetectReport struct {
	Ts      int64        `json:"ts"`
	Results []lineResult `json:"results"`
}

// 同一时刻只跑一轮:12 小时一次 + 重连补测有可能撞在一起,两轮同时抓包只会互相干扰。
var lineDetecting int32

// handleLineDetect 收到面板命令:起一个旁路 goroutine,立刻回「已开始」。
// 任何失败都不返回 error —— 让命令通道保持成功语义,失败原因放在结果里回传。
func (w *WebSocketReporter) handleLineDetect(requestID string) (map[string]interface{}, error) {
	if !atomic.CompareAndSwapInt32(&lineDetecting, 0, 1) {
		return map[string]interface{}{"started": false, "reason": "already running"}, nil
	}
	go func() {
		defer atomic.StoreInt32(&lineDetecting, 0)
		report := runLineDetect()
		w.sendResponse(CommandResponse{
			Type:      "LineDetectResult",
			Success:   true,
			Message:   "OK",
			Data:      report,
			RequestId: requestID,
		})
	}()
	return map[string]interface{}{"started": true, "targets": len(lineTargets)}, nil
}

// runLineDetect 三个运营商并发测,整体不超过 lineDetectBudget。
func runLineDetect() lineDetectReport {
	start := time.Now()
	deadline := start.Add(lineDetectBudget)
	results := make([]lineResult, len(lineTargets))
	done := make(chan int, len(lineTargets))

	for i := range lineTargets {
		go func(i int) {
			t := lineTargets[i]
			began := time.Now()
			hops, err := traceRoute(t.IP, deadline)
			r := lineResult{
				Carrier: t.Carrier,
				Hops:    hops,
				MS:      time.Since(began).Milliseconds(),
			}
			if len(hops) > 0 {
				// 有跳就算测到了;截止时间到了也把已有的带回去,只附一句说明
				r.OK = true
				if err != nil {
					r.Err = err.Error()
				}
			} else {
				r.OK = false
				if err != nil {
					r.Err = err.Error()
				} else {
					r.Err = "no reply"
				}
			}
			results[i] = r
			done <- i
		}(i)
	}
	for range lineTargets {
		<-done
	}
	return lineDetectReport{Ts: start.UnixMilli(), Results: results}
}
