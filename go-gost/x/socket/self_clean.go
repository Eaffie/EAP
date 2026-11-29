package socket

import (
	"fmt"
	"os"
	"time"
)

// SelfClean:把这台机器上属于 EAP 的东西全删掉(停服弹窗的②③两步由面板下发)。
//
// 【清什么】/etc/gost 整个目录 —— 所有协议(sing-box.json)、落地账号密码、转发服务(gost.json)、
// 节点自己的 secret(config.json)、两个二进制、自签证书;外加两个 systemd 单元。
// 面板那边的线路 / 分配 / 转发一条不动(mode=②),或者由面板随后自己删库(mode=③)。
//
// 【顺序为什么必须是 先 disable → 删单元 → 再删目录 → 最后退出】
// 这台机器的 gost 单元是 Restart=always。只删目录不 disable 的话,进程退出后 systemd 立刻按单元
// 再拉起 /etc/gost/gost —— 文件已经没了,就变成 203/EXEC 失败 → 重启限流 → 满屏 failed,
// 面板上还会看到这台机器反复上线又掉线。先 disable 删掉单元,进程退出后就没有人再拉它了。
//
// 【为什么先回话再动手】清理过程中本进程还活着但目录正在被删,这时候再回任何消息都可能失败;
// 先把「开始清理」回给面板(面板据此才去删库),2 秒后再动手。
const selfCleanDelay = 2 * time.Second

// 要删的 systemd 单元(gost 是节点程序本体,sing-box 是协议侧;二进制都放在 /etc/gost 里)
var selfCleanUnits = []string{
	"/etc/systemd/system/gost.service",
	"/etc/systemd/system/sing-box.service",
	"/etc/systemd/system/gost.service.d",
	"/etc/systemd/system/sing-box.service.d",
}

// handleSelfClean 处理面板下发的清空本机命令。
func (w *WebSocketReporter) handleSelfClean(data interface{}) (string, error) {
	go func() {
		// 给响应留时间真的写回面板;面板拿到 OK 才会去删库(mode=③)
		time.Sleep(selfCleanDelay)
		cleanSelf()
		fmt.Println("🧹 本机数据已清空,退出进程(单元已删除,systemd 不会再拉起)")
		os.Exit(0)
	}()
	return "正在清空本机(gost + sing-box + /etc/gost),马上断开", nil
}

// cleanSelf 执行真正的清理。任何一步失败都只打印,继续往下走 ——
// 停在半路会把 secret / 落地密码留在盘上,那比「单元没删干净」危险得多。
func cleanSelf() {
	// 1. 先禁止开机自启
	if err := runSystemctl("disable", "gost"); err != nil {
		fmt.Printf("⚠️ systemctl disable gost 失败(继续): %v\n", err)
	}
	// sing-box 的二进制/go 进 /etc/gost 一起删,不先停掉它会一直按旧配置跑
	if err := runSystemctl("stop", "sing-box"); err != nil {
		fmt.Printf("⚠️ systemctl stop sing-box 失败(继续): %v\n", err)
	}
	if err := runSystemctl("disable", "sing-box"); err != nil {
		fmt.Printf("⚠️ systemctl disable sing-box 失败(继续): %v\n", err)
	}

	// 2. 删单元文件
	for _, p := range selfCleanUnits {
		if err := os.RemoveAll(p); err != nil {
			fmt.Printf("⚠️ 删除 %s 失败: %v\n", p, err)
		}
	}
	// target 的 .wants 里可能还留着软链接(disable 失败时就会有)
	runWithTimeout(10*time.Second, "find", "/etc/systemd", "/run/systemd", "-name", "gost.service", "-delete")
	runWithTimeout(10*time.Second, "find", "/etc/systemd", "/run/systemd", "-name", "sing-box.service", "-delete")
	if err := runSystemctl("daemon-reload"); err != nil {
		fmt.Printf("⚠️ systemctl daemon-reload 失败: %v\n", err)
	}
	runSystemctl("reset-failed")

	// 3. 删目录(二进制 + 配置 + 证书 + 节点 secret)
	if err := os.RemoveAll(installDir); err != nil {
		fmt.Printf("⚠️ 删除 %s 失败: %v\n", installDir, err)
	}
}

// runSystemctl 跑一条 systemctl 子命令并返回错误(输出一起带进错误里,方便面板日志排查)。
func runSystemctl(args ...string) error {
	out, err := runWithTimeout(20*time.Second, "systemctl", args...)
	if err != nil {
		return fmt.Errorf("%v: %s", err, out)
	}
	return nil
}
