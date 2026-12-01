//go:build linux

package socket

import "syscall"

// readDiskUsage 取 "/" 所在分区的总容量和已用量(字节)。
//
// 已用 = 总块数 - 普通用户可用块数(和 df 的口径一致:ext4 给 root 预留的 5%
// 算在已用里,否则面板显示 95% 而 df 显示 100%,车主会以为面板算错了)。
// 读不到就返回 0/0,面板那边显示「—」。
func readDiskUsage(path string) (total, used uint64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0
	}
	bs := uint64(st.Bsize)
	if bs == 0 {
		return 0, 0
	}
	total = st.Blocks * bs
	free := st.Bavail * bs
	if free > total {
		free = total
	}
	return total, total - free
}
