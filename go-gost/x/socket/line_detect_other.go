//go:build !linux

package socket

import (
	"errors"
	"time"
)

// 非 Linux 平台(本地 go vet / 开发机)不实现 traceroute:
// 节点端只跑 Linux,这里给一个明确失败的结果,保证跨平台能编译、不崩。
func traceRoute(target string, deadline time.Time) ([]lineHop, error) {
	_ = target
	_ = deadline
	return nil, errors.New("traceroute 只支持 Linux")
}
