package com.admin.service.impl;

import com.admin.common.dto.GostDto;
import com.admin.common.lang.R;
import com.admin.common.task.GostVersionService;
import com.admin.common.utils.WebSocketServer;
import com.admin.entity.Node;
import com.admin.mapper.NodeMapper;
import com.alibaba.fastjson.JSON;
import com.alibaba.fastjson.JSONArray;
import com.alibaba.fastjson.JSONObject;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import javax.annotation.Resource;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * 和「节点端程序自己」打交道的三条命令(都要求节点在线,且节点端 >= 1.3.0):
 *
 *   1) updateSelf —— 自更新:面板下发 release 里二进制的地址,节点自己下载/校验/备份/替换,
 *      3 秒后退出由 systemd 拉起新程序。这是「以后改节点端不用再人工重装」的开关。
 *   2) selfClean  —— 停服弹窗的②③:把机器上的 /etc/gost 整个删掉 + 删 systemd 单元。
 *   3) reportNow  —— 推完转发后要一份「这台机器现在真在听哪些端口」,用来校验有没有真的起来。
 *
 * 【为什么单独立一个类】这三个动作都不属于「转发」「协议」任何一边的业务,
 * 放进去会跟 InboundServiceImpl / ForwardServiceImpl 互相注入(那一对已经够绕了)。
 * 这里只依赖 NodeMapper + WebSocketServer,谁都能注入它,不会成环。
 */
@Slf4j
@Service
public class NodeAgentService {

    /** 认识 UpdateSelf / SelfClean / ReportNow 的最低节点端版本(见 go-gost/main.go 的 agentVersion) */
    public static final String MIN_AGENT_VERSION = "1.3.0";

    /**
     * 二进制资产地址。和 install.sh 用的【同一个地址】:
     * CI 的 update-release-gost job 会把新编出来的 gost-amd64 / gost-arm64 覆盖上传到 release,
     * 所以 latest/download/<资产名> 永远指向当前 main 的构建,面板不用记版本号。
     */
    private static final String RELEASE_DOWNLOAD =
            "https://github.com/Eaffie/EAP/releases/latest/download/";

    /** 节点自己下载最多等 120 秒;面板这边留 30 秒余量,免得先超时把成功报成失败 */
    private static final int UPDATE_TIMEOUT_SECONDS = 150;

    @Resource
    private NodeMapper nodeMapper;

    // ==================== 通用 ====================

    /** 节点程序是不是真的连着面板(库里的 status 字段不代表实时连接) */
    public static boolean online(Long nodeId) {
        return nodeId != null && WebSocketServer.connectedNodeIds().contains(nodeId);
    }

    public static boolean supportsAgentVersion(String version) {
        return version != null && !version.trim().isEmpty()
                && GostVersionService.compare(version, MIN_AGENT_VERSION) >= 0;
    }

    /** 节点离线时的统一说法 */
    public static String offlineReason() {
        return "中转机不在线,无法执行:面板显示「在线」只代表库里的状态,"
                + "这条命令要发给机器上的节点程序,得等它真的连上面板再试";
    }

    // ==================== ① 自更新 ====================

    /**
     * 让节点把自己升级到 release 里的最新二进制。
     * 返回 data = {from, to, nodeMessage}。
     */
    public R updateSelf(Long nodeId) {
        Node node = nodeId == null ? null : nodeMapper.selectById(nodeId);
        if (node == null) {
            return R.err("节点不存在");
        }
        if (!online(nodeId)) {
            return R.err(offlineReason());
        }
        String from = node.getVersion() == null ? "" : node.getVersion().trim();
        if (!supportsAgentVersion(from)) {
            return R.err("这台机器上的节点端是 " + (from.isEmpty() ? "未知版本" : from)
                    + ",太旧了(自更新要 " + MIN_AGENT_VERSION + " 及以上)—— 请先用安装命令重装一次节点端,以后就能在面板里升级");
        }
        String to = GostVersionService.latest();
        if (!GostVersionService.isOlder(from, to)) {
            return R.err("已经是最新版本(" + from + "),不用升级");
        }

        JSONObject payload = new JSONObject();
        payload.put("url", RELEASE_DOWNLOAD + "gost-amd64");
        // 节点按自己的 GOARCH 选:arm64 机器用这个,其余用 url
        payload.put("url_arm64", RELEASE_DOWNLOAD + "gost-arm64");
        payload.put("version", to);

        GostDto r = WebSocketServer.send_msg(nodeId, payload, "UpdateSelf", UPDATE_TIMEOUT_SECONDS);
        if (r == null || r.getCode() == null || r.getCode() != 1) {
            String why = r == null || r.getMsg() == null ? "节点无响应" : r.getMsg();
            log.warn("节点 {} 自更新失败: {}", nodeId, why);
            return R.err("升级失败:" + why);
        }

        JSONObject data = new JSONObject();
        data.put("nodeId", nodeId);
        data.put("nodeName", node.getName());
        data.put("from", from);
        data.put("to", to);
        data.put("nodeMessage", r.getMsg());
        log.info("节点 {}「{}」开始自更新 {} → {}: {}", nodeId, node.getName(), from, to, r.getMsg());
        return R.ok(data);
    }

    // ==================== ② 清空本机 ====================

    /**
     * 让节点删掉自己的 /etc/gost + systemd 单元(停服弹窗的②③)。
     * 返回 data = {nodeMessage};节点会先回 OK 再动手(约 2 秒后开始)。
     */
    public R selfClean(Long nodeId) {
        Node node = nodeId == null ? null : nodeMapper.selectById(nodeId);
        if (node == null) {
            return R.err("节点不存在");
        }
        if (!online(nodeId)) {
            return R.err(offlineReason());
        }
        if (!supportsAgentVersion(node.getVersion())) {
            return R.err("这台机器上的节点端是 " + (node.getVersion() == null ? "未知版本" : node.getVersion())
                    + ",不会清空本机命令(要 " + MIN_AGENT_VERSION + " 及以上);"
                    + "只想让它现在不对外服务,请用「停止服务」");
        }

        GostDto r = WebSocketServer.send_msg(nodeId, new JSONObject(), "SelfClean");
        if (r == null || r.getCode() == null || r.getCode() != 1) {
            String why = r == null || r.getMsg() == null ? "节点无响应" : r.getMsg();
            log.warn("节点 {} 清空本机失败: {}", nodeId, why);
            return R.err("清空本机失败:" + why);
        }
        log.warn("节点 {}「{}」已收到清空本机命令({}):{}", nodeId, node.getName(), node.getVersion(), r.getMsg());
        JSONObject data = new JSONObject();
        data.put("nodeId", nodeId);
        data.put("nodeName", node.getName());
        data.put("nodeMessage", r.getMsg());
        return R.ok(data);
    }

    // ==================== ③ 立即回报(端口校验) ====================

    /** 节点回报的一份快照 */
    public static class NodeReport {
        /** 这台机器上 gost 当前加载的监听端口 */
        public final Set<Integer> ports = new LinkedHashSet<>();
        /** sing-box 配置里的入站条数 */
        public int singboxInbounds;
        /** 节点上报的服务条数(含暂停的) */
        public int serviceCount;
        /** 节点程序版本 */
        public String version;
    }

    /**
     * 让节点立刻回报一次服务清单。
     *
     * 【老节点怎么办】1.2.7 不认识 ReportNow,会回「未知命令类型」或干脆超时 ——
     * 这两种情况都返回 null,调用方(pushNodeConfig)据此跳过校验,绝不能因此报错:
     * 推配置本身已经成功了,校验只是加分项。
     */
    public NodeReport reportNow(Long nodeId) {
        if (nodeId == null) {
            return null;
        }
        GostDto r = WebSocketServer.send_msg(nodeId, new JSONObject(), "ReportNow");
        if (r == null || r.getCode() == null || r.getCode() != 1 || r.getData() == null) {
            return null;
        }
        JSONObject data;
        try {
            data = JSON.parseObject(JSON.toJSONString(r.getData()));
        } catch (Exception e) {
            return null;
        }
        if (data == null) {
            return null;
        }
        NodeReport report = new NodeReport();
        report.version = data.getString("version");
        report.singboxInbounds = data.getIntValue("singbox_inbounds");
        JSONArray services = data.getJSONArray("services");
        if (services != null) {
            report.serviceCount = services.size();
            for (int i = 0; i < services.size(); i++) {
                JSONObject svc = services.getJSONObject(i);
                if (svc == null) {
                    continue;
                }
                int port = svc.getIntValue("port");
                if (port > 0) {
                    report.ports.add(port);
                }
            }
        }
        return report;
    }
}
