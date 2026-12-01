//go:build !linux

package socket

// readDiskUsage 非 Linux 平台(本地调试用)不读分区,直接返回 0/0。
// 真正下发的节点程序都是 linux 构建,这里只是个占位,保证 go build 能在 Windows/macOS 上跑。
func readDiskUsage(path string) (total, used uint64) {
	return 0, 0
}
