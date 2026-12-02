//go:build linux

package socket

import (
	"encoding/binary"
	"fmt"
	"net"
	"syscall"
	"time"
)

// UDP traceroute(标准库 + syscall,不依赖机器上装没装 traceroute/mtr)。
//
// 原理:从本机用 UDP 往目标发一个包,把 IP_TTL 设成 1、2、3…;途中的路由器把 TTL 减到 0
// 时会回一个 ICMP Time Exceeded(内含被丢弃包的 IP 头 + 前 8 字节 UDP 头),
// 从这段里取出我们的源端口就能把「这个 ICMP 是哪一发探针的」对上,发送方 IP 就是这一跳。
// 目标端口不通时回 ICMP Port Unreachable(type 3 code 3),那就是到了终点。
//
// 【为什么每跳/每发都新建 UDP socket】源端口是唯一的关联键。复用同一个 socket 时,
// 上一跳迟到的 ICMP 会被算到当前 TTL 上。新建 socket 拿到的临时端口天然区分每一发探针;
// 每跳 3 发、最多 30 跳,总共 90 个 socket,开销量级完全可接受。
//
// 【权限】原始套接字要 CAP_NET_RAW(root)。失败时原样带回错误(例如 permission denied),
// 不影响进程,也不影响其它命令。

// 探针目标端口:固定一个高位端口即可(目标机几乎不可能在这个端口上监听)。
// 用 TTL 做偏移只是为了绕开个别路径上的 UDP 限速/哈希,不是必须。
const lineProbeBasePort = 33434

// traceRoute 对单个目标做一次 traceroute。
// 返回已经拿到的跳;err 只在「整轮失败」或「预算用完」时非空(有跳也能带着 err 一起回)。
func traceRoute(target string, deadline time.Time) (hops []lineHop, err error) {
	dstIP := net.ParseIP(target)
	if dstIP == nil || dstIP.To4() == nil {
		return nil, fmt.Errorf("目标地址无效: %s", target)
	}
	dst4 := dstIP.To4()

	// 原始 ICMP 套接字:收所有 ICMP,再按「内含的 UDP 源端口」过滤。
	fd, serr := syscall.Socket(syscall.AF_INET, syscall.SOCK_RAW, syscall.IPPROTO_ICMP)
	if serr != nil {
		return nil, fmt.Errorf("创建原始套接字失败(需要 root/CAP_NET_RAW): %v", serr)
	}
	defer syscall.Close(fd)

	// 收包超时给 80ms:循环里轮询,既能及时响应,又不会把 CPU 打满。
	tv := syscall.NsecToTimeval(int64(80 * time.Millisecond))
	_ = syscall.SetsockoptTimeval(fd, syscall.SOL_SOCKET, syscall.SO_RCVTIMEO, &tv)

	buf := make([]byte, 1500)
	reached := false

	for ttl := 1; ttl <= lineDetectMaxHops; ttl++ {
		if time.Now().After(deadline) {
			return hops, fmt.Errorf("超过 %d 秒预算,提前结束", int(lineDetectBudget/time.Second))
		}
		if reached {
			break
		}

		// 这一跳的 3 发探针
		conns := make([]*net.UDPConn, 0, lineDetectProbesHop)
		ports := make(map[uint16]struct{}, lineDetectProbesHop)
		for i := 0; i < lineDetectProbesHop; i++ {
			conn, perr := net.DialUDP("udp4", nil, &net.UDPAddr{
				IP:   dst4,
				Port: lineProbeBasePort + ttl,
			})
			if perr != nil {
				continue
			}
			raw, cerr := conn.SyscallConn()
			if cerr != nil {
				conn.Close()
				continue
			}
			var setErr error
			_ = raw.Control(func(f uintptr) {
				setErr = syscall.SetsockoptInt(int(f), syscall.IPPROTO_IP, syscall.IP_TTL, ttl)
			})
			if setErr != nil {
				conn.Close()
				continue
			}
			if la, ok := conn.LocalAddr().(*net.UDPAddr); ok && la != nil && la.Port > 0 {
				ports[uint16(la.Port)] = struct{}{}
			}
			if _, werr := conn.Write([]byte{0}); werr != nil {
				conn.Close()
				continue
			}
			conns = append(conns, conn)
		}
		if len(conns) == 0 {
			continue
		}

		hopIP := ""
		hopDeadline := time.Now().Add(lineDetectProbeWait)
	waitLoop:
		for time.Now().Before(hopDeadline) {
			if time.Now().After(deadline) {
				break
			}
			n, from, rerr := syscall.Recvfrom(fd, buf, 0)
			if rerr != nil {
				if rerr == syscall.EINTR || rerr == syscall.EAGAIN || rerr == syscall.EWOULDBLOCK {
					continue
				}
				// 其它读错误(比如套接字被关)直接收工,已经拿到的跳仍然有效
				break
			}
			if n <= 0 {
				continue
			}
			typ, code, udpSrcPort, quotedDst, ok := parseICMPQuote(buf[:n])
			if !ok {
				continue
			}
			if _, mine := ports[udpSrcPort]; !mine {
				continue
			}
			if typ == 11 || (typ == 3 && code != 3) {
				// 一跳有回应就够了,不再等其它两发
				hopIP = sockaddrIPv4(from)
				break waitLoop
			}
			if typ == 3 && code == 3 {
				// Port Unreachable:已经到了目标。用 ICMP 里的目的地址更准(等于 target)
				if quotedDst != nil {
					hopIP = quotedDst.String()
				} else {
					hopIP = dst4.String()
				}
				reached = true
				break waitLoop
			}
		}

		for _, c := range conns {
			c.Close()
		}
		if hopIP == "" {
			// 这一跳没有回应(常见:骨干路由器不回 ICMP)。不写空跳,保留真实 TTL 序号。
			continue
		}
		hops = append(hops, lineHop{TTL: ttl, IP: hopIP})
		if hopIP == dst4.String() {
			reached = true
		}
	}

	if len(hops) == 0 {
		return nil, fmt.Errorf("没有收到任何 ICMP 回应(可能被防火墙拦截)")
	}
	return hops, nil
}

// sockaddrIPv4 把 Recvfrom 回来的地址转成点分字符串;认不出就是空串。
func sockaddrIPv4(sa syscall.Sockaddr) string {
	if v4, ok := sa.(*syscall.SockaddrInet4); ok {
		return net.IPv4(v4.Addr[0], v4.Addr[1], v4.Addr[2], v4.Addr[3]).String()
	}
	return ""
}

// parseICMPQuote 从收到的原始 IP 包里取 ICMP 类型/code,以及内含 UDP 头的源端口和目的地址。
// ok=false 表示这个包不是我们要的(不是 ICMP 差错、不含完整的内层 IP+UDP 头)。
func parseICMPQuote(pkt []byte) (typ, code int, udpSrcPort uint16, quotedDst net.IP, ok bool) {
	if len(pkt) < 20 {
		return 0, 0, 0, nil, false
	}
	ihl := int(pkt[0]&0x0f) * 4
	if ihl < 20 || len(pkt) < ihl+8 {
		return 0, 0, 0, nil, false
	}
	typ = int(pkt[ihl])
	code = int(pkt[ihl+1])
	// 只认 ICMP 差错:11 = Time Exceeded,3 = Destination Unreachable
	if typ != 11 && typ != 3 {
		return 0, 0, 0, nil, false
	}
	// 内层:被丢弃的原始 IP 头 + 至少 8 字节
	inner := pkt[ihl+8:]
	if len(inner) < 20 {
		return 0, 0, 0, nil, false
	}
	innerIHL := int(inner[0]&0x0f) * 4
	if innerIHL < 20 || len(inner) < innerIHL+8 {
		return 0, 0, 0, nil, false
	}
	if inner[9] != 17 { // 不是 UDP(理论上不会发生)
		return 0, 0, 0, nil, false
	}
	udp := inner[innerIHL:]
	udpSrcPort = binary.BigEndian.Uint16(udp[0:2])
	quotedDst = net.IPv4(inner[16], inner[17], inner[18], inner[19])
	return typ, code, udpSrcPort, quotedDst, true
}
