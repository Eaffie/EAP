package socket

import (
	"context"
	"debug/elf"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// UpdateSelf:节点自己把二进制换成面板给的新版本,然后退出让 systemd 拉起新程序。
//
// 【为什么要节点自己干】面板没法 SSH 进机器,以前每次改节点端都要车主挨台跑安装脚本
// (12 台机器 = 12 次人工 + 12 次中断)。从 1.3.0 起节点能自己更新:面板把 release 里的
// 下载地址发下来,节点下载 → 校验 → 备份 → 替换 → 退出,Restart=always 拉起来就是新版。
//
// 【为什么校验这么啰嗦】这条命令会把正在跑的 gost 换掉,换错了那台机器上所有线路全部中断,
// 只能人工去装。所以宁可失败也不能把坏文件装上去:
//   1. 大小 > 1MB(镜像 / GitHub 出错时回的是几百字节的 HTML 错误页);
//   2. 是 ELF,而且 e_machine 和本机架构一致(防止拿到另一种架构的包,装上去 exec 直接崩);
//   3. 新程序能跑起来(gost.new -V 退出码 0),才敢动旧程序;
//   4. 换之前先把旧程序备份成 gost.bak,替换用同目录 rename(原子,不会出现半个文件)。
// 任一步失败都删掉 gost.new 并原样返回失败原因,旧程序完全没动过 —— 面板能原样重试。

type updateSelfRequest struct {
	URL      string `json:"url"`                 // 本机架构的下载地址(面板按 amd64 填)
	URLArm64 string `json:"url_arm64,omitempty"` // arm64 机器用的地址(节点自己按 GOARCH 选)
	Version  string `json:"version,omitempty"`   // 只用于回话文案,不参与校验
	SHA256   string `json:"sha256,omitempty"`    // 预留:面板目前不发,发了就校验
}

const (
	// 比这个小的不可能是 gost(UPX 压完也有 6MB 以上;错误页通常只有几百字节)
	updateMinSize = 1 << 20
	// 下载总超时(含重定向):30MB 的二进制在国内机慢的时候也要几十秒
	updateDownloadTimeout = 120 * time.Second
	// 回复 OK 之后等几秒再退出:让响应真的写回面板,也避免面板那边看到连接立刻断
	updateExitDelay = 3 * time.Second
	// 校验新程序(gost.new -V)的超时
	updateVerifyTimeout = 20 * time.Second
)

// nodeBinaryPath 本进程的可执行文件路径(/etc/gost/gost)。
// 用 os.Executable 而不是写死路径:装到别处(测试目录)时也能正确替换自己。
func nodeBinaryPath() string {
	if exe, err := os.Executable(); err == nil && exe != "" {
		if resolved, err2 := filepath.EvalSymlinks(exe); err2 == nil {
			return resolved
		}
		return exe
	}
	return filepath.Join(installDir, "gost")
}

// handleUpdateSelf 处理面板下发的自更新命令。
// 返回的一句话会作为响应 message 回给面板(面板会记日志并展示给车主)。
func (w *WebSocketReporter) handleUpdateSelf(data interface{}) (string, error) {
	jsonData, err := json.Marshal(data)
	if err != nil {
		return "", fmt.Errorf("序列化更新参数失败: %v", err)
	}
	var req updateSelfRequest
	if err := json.Unmarshal(jsonData, &req); err != nil {
		return "", fmt.Errorf("解析更新参数失败: %v", err)
	}

	url := strings.TrimSpace(req.URL)
	if runtime.GOARCH == "arm64" && strings.TrimSpace(req.URLArm64) != "" {
		url = strings.TrimSpace(req.URLArm64)
	}
	if !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "http://") {
		return "", fmt.Errorf("下载地址不合法: %q", url)
	}

	exe := nodeBinaryPath()
	dir := filepath.Dir(exe)
	tmp := filepath.Join(dir, "gost.new")
	bak := filepath.Join(dir, "gost.bak")

	// 之前失败留下的半截文件先清掉,免得干扰本次校验
	os.Remove(tmp)

	size, err := downloadToFile(url, tmp)
	if err != nil {
		os.Remove(tmp)
		return "", fmt.Errorf("下载失败: %v", err)
	}
	// 后面任何一步失败都要把这个临时文件删掉(gost.new 留在目录里会让人误以为装好了)
	success := false
	defer func() {
		if !success {
			os.Remove(tmp)
		}
	}()

	if size <= updateMinSize {
		return "", fmt.Errorf("下载到的文件只有 %d 字节,不是 gost 程序(多半是镜像或 GitHub 返回了错误页)", size)
	}
	if err := verifyGostELF(tmp); err != nil {
		return "", err
	}
	if err := os.Chmod(tmp, 0755); err != nil {
		return "", fmt.Errorf("设置可执行权限失败: %v", err)
	}
	// 真跑一下新程序:架构对但依赖/损坏的二进制在这里就暴露,不会等到替换后才崩
	if out, err := runWithTimeout(updateVerifyTimeout, tmp, "-V"); err != nil {
		return "", fmt.Errorf("新程序跑不起来(%v): %s", err, strings.TrimSpace(out))
	}

	// 备份旧程序:替换之后如果新程序起不来,机器上还有 gost.bak 可以手工换回
	if _, err := os.Stat(exe); err == nil {
		if err := copyFile(exe, bak); err != nil {
			return "", fmt.Errorf("备份旧程序失败(磁盘满了?),没有更新: %v", err)
		}
	}
	// 同目录 rename:原子替换,不会出现「文件写了一半」
	if err := os.Rename(tmp, exe); err != nil {
		return "", fmt.Errorf("替换程序失败(旧程序没动): %v", err)
	}
	success = true
	_ = os.Chmod(exe, 0755)

	target := strings.TrimSpace(req.Version)
	if target == "" {
		target = "新版本"
	} else if !strings.HasPrefix(target, "v") && !strings.HasPrefix(target, "V") {
		target = "v" + target
	}

	fmt.Printf("⬆️ 节点程序已更新到 %s,3 秒后退出由 systemd 拉起新程序\n", target)
	// 非 0 退出:install.sh 的单元是 Restart=always,老机器上万一还是 on-failure,0 退出不会被拉起
	go func() {
		time.Sleep(updateExitDelay)
		os.Exit(1)
	}()

	return fmt.Sprintf("已更新到 %s,3 秒后重启", target), nil
}

// downloadToFile 下载到 dest(跟随重定向,120 秒总超时),返回字节数。
func downloadToFile(url, dest string) (int64, error) {
	client := &http.Client{Timeout: updateDownloadTimeout}
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "EAP-Agent")
	req.Header.Set("Accept", "application/octet-stream")

	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("HTTP %d %s", resp.StatusCode, url)
	}

	f, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0755)
	if err != nil {
		return 0, err
	}
	n, copyErr := io.Copy(f, resp.Body)
	syncErr := f.Sync()
	closeErr := f.Close()
	if copyErr != nil {
		return n, copyErr
	}
	if syncErr != nil {
		return n, syncErr
	}
	if closeErr != nil {
		return n, closeErr
	}
	return n, nil
}

// verifyGostELF 校验是 ELF、且架构和本机一致。
// 先读前 4 字节的 \x7fELF(和 install.sh 的检查同一个口径),再用 debug/elf 读 e_machine。
func verifyGostELF(path string) error {
	head := make([]byte, 4)
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("读取新程序失败: %v", err)
	}
	_, readErr := io.ReadFull(f, head)
	f.Close()
	if readErr != nil {
		return fmt.Errorf("读取新程序失败: %v", readErr)
	}
	if string(head) != "\x7fELF" {
		return fmt.Errorf("下载到的不是可执行程序(前 4 字节不是 ELF),已丢弃")
	}

	ef, err := elf.Open(path)
	if err != nil {
		return fmt.Errorf("解析 ELF 失败: %v", err)
	}
	defer ef.Close()

	var want elf.Machine
	switch runtime.GOARCH {
	case "amd64":
		want = elf.EM_X86_64
	case "arm64":
		want = elf.EM_AARCH64
	default:
		return nil // 其它架构不做检查(本项目的 release 只出 amd64 / arm64)
	}
	if ef.Machine != want {
		return fmt.Errorf("下载到的程序架构不对(本机 %s,文件 %s),已丢弃", runtime.GOARCH, ef.Machine)
	}
	return nil
}

// runWithTimeout 跑一个外部命令并返回合并输出,超时就杀掉。
func runWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	return string(out), err
}

// copyFile 复制文件(保留 0755 权限),用于备份旧程序。
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Chmod(dst, 0755)
}
