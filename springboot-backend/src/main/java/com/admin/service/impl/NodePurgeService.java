package com.admin.service.impl;

import com.admin.common.lang.R;
import com.admin.common.task.AccountPauseStore;
import com.admin.common.task.UserNodeNameStore;
import com.admin.common.utils.SubNames;
import com.admin.common.utils.WebSocketServer;
import com.admin.entity.Forward;
import com.admin.entity.Inbound;
import com.admin.entity.InboundLine;
import com.admin.entity.InboundUser;
import com.admin.entity.Node;
import com.admin.entity.Tunnel;
import com.admin.mapper.ForwardMapper;
import com.admin.mapper.InboundLineMapper;
import com.admin.mapper.InboundMapper;
import com.admin.mapper.InboundUserMapper;
import com.admin.mapper.NodeMapper;
import com.admin.mapper.TunnelMapper;
import com.admin.mapper.UserTunnelMapper;
import com.admin.service.ForwardService;
import com.admin.service.InboundService;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import javax.annotation.Resource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 「停服」一台中转机:三个档位,从「随时可恢复」到「彻底不可恢复」。
 *
 *   ① stop  —— 停止服务:端口全关、协议全停,【数据库一行不动】(线路/分配/转发全部保留)。
 *               回来点一次「重推配置」(pushNodeConfig)就能原样恢复 —— 换机器之前先停一下、
 *               或者临时让这台机器别再服务,用这一档。
 *   ② node  —— 清空本机数据:在①的基础上,让节点删掉 /etc/gost 整个目录(协议、落地账号密码、
 *               转发服务、节点 secret、二进制、systemd 单元)。面板里的线路/分配/转发仍然全保留,
 *               可以直接把线路迁到新机器上;这台机器变成一台干净的空机器。
 *   ③ all   —— 清空本机和面板全部数据:在②的基础上,把面板里这台机器的线路 / 分配 / 转发 /
 *               隧道一起删掉。不可恢复。landing(落地)表不动 —— 那是中心数据,别的机器还在用。
 *
 * 【为什么①②都要节点在线】下发全靠 WebSocket;机器不在线时推空配置必然失败。①②不删库,
 * 失败重试没有副作用,但仍然拒绝 —— 让车主先确认连接,比发一半成功一半要好理解。
 *
 * 【执行顺序】先推空配置 → 再关 gost 服务 → (②③)让节点清空本机 → (③)最后删库。
 * 顺序反过来就出事:库里的转发名一删,ForwardService 那套「按名字删服务」的逻辑就再也删不掉
 * 机器上的服务了(节点上会留下一堆没有名字可删的孤儿)。
 *
 * 【不碰 landing 表】落地是中心数据,一台机器清空不影响别的机器继续用同一个落地。
 */
@Slf4j
@Service
public class NodePurgeService {

    /** ① 停止服务:只关端口,数据全留 */
    public static final String MODE_STOP = "stop";
    /** ② 清空本机:节点上的 /etc/gost 删掉,面板数据留 */
    public static final String MODE_NODE = "node";
    /** ③ 清空本机和面板:两边都删,不可恢复 */
    public static final String MODE_ALL = "all";

    @Resource
    private NodeMapper nodeMapper;
    @Resource
    private TunnelMapper tunnelMapper;
    @Resource
    private ForwardMapper forwardMapper;
    @Resource
    private InboundMapper inboundMapper;
    @Resource
    private InboundUserMapper inboundUserMapper;
    @Resource
    private InboundLineMapper inboundLineMapper;
    @Resource
    private UserTunnelMapper userTunnelMapper;
    @Resource
    private ForwardService forwardService;
    @Resource
    private InboundService inboundService;
    @Resource
    private UserNodeNameStore nodeNameStore;
    @Resource
    private AccountPauseStore accountPauseStore;
    @Resource
    private NodeAgentService nodeAgentService;
    @Resource
    private JdbcTemplate jdbc;

    /** 老接口(/node/purge)兼容:等同③,和改造前的「清空」一模一样(多了清空本机这一步) */
    public R purge(Long nodeId) {
        return stop(nodeId, MODE_ALL);
    }

    /**
     * 删除中转机前的级联清理:这台机器的一切都不要了。
     *
     * 删之前先把它作为入口的隧道、隧道下全部转发、机器上的入站/分配/线路/名字/暂停记录一起清掉,
     * 免得删到一半被「还有隧道在用」挡住。节点在线且版本够就顺手让它清空本机(失败不影响删除)。
     *
     * 【和 stop(MODE_ALL) 的区别】这里不推空配置、不逐条删远端服务 —— 机器都要从面板上消失了,
     * 还向它下发命令没有意义;真在线时给一条 SelfClean 让它自己把目录删干净即可。
     */
    public R deleteCascade(Long nodeId) {
        Node node = nodeMapper.selectById(nodeId);
        if (node == null) {
            return R.err("中转机不存在");
        }

        List<Tunnel> tunnels = tunnelMapper.selectList(new QueryWrapper<Tunnel>().eq("in_node_id", nodeId));
        List<Long> tunnelIds = new ArrayList<>();
        if (tunnels != null) {
            for (Tunnel t : tunnels) {
                tunnelIds.add(t.getId());
            }
        }
        List<Forward> forwards = tunnelIds.isEmpty() ? new ArrayList<>()
                : forwardMapper.selectList(new QueryWrapper<Forward>().in("tunnel_id", tunnelIds));
        if (forwards == null) {
            forwards = new ArrayList<>();
        }
        Set<Long> forwardIds = new LinkedHashSet<>();
        for (Forward f : forwards) {
            forwardIds.add(f.getId());
        }

        // 在线 + 版本够 → 让它自己把 /etc/gost 删干净。失败不管:面板这边照删。
        try {
            if (WebSocketServer.connectedNodeIds().contains(nodeId)
                    && NodeAgentService.supportsAgentVersion(node.getVersion())) {
                nodeAgentService.selfClean(nodeId);
                log.info("删除中转机[{}]:已通知本机清空", nodeId);
            }
        } catch (Exception ex) {
            log.warn("删除中转机[{}]:通知本机清空失败(不影响删除) {}", nodeId, ex.getMessage());
        }

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("tunnelCount", tunnelIds.size());
        data.put("forwardCount", forwardIds.size());
        deletePanelData(nodeId, node, tunnels, tunnelIds, forwards, forwardIds, data);
        return R.ok(data);
    }

    /**
     * 停服。mode 见 MODE_* ;不认识的值一律拒绝(不会默默当成最轻的那档)。
     * 返回 data 里带 mode / forwardClosed / forwardFailed / selfClean / (③ 才有的一堆 xxxDeleted)。
     */
    public R stop(Long nodeId, String mode) {
        if (nodeId == null) {
            return R.err("缺少节点 id");
        }
        String m = mode == null ? "" : mode.trim().toLowerCase();
        if (!MODE_STOP.equals(m) && !MODE_NODE.equals(m) && !MODE_ALL.equals(m)) {
            return R.err("不支持的操作:" + mode + "(只认 " + MODE_STOP + " / " + MODE_NODE + " / " + MODE_ALL + ")");
        }
        Node node = nodeMapper.selectById(nodeId);
        if (node == null) {
            return R.err("节点不存在");
        }
        // 机器必须在线:下面每一条命令都是发给它执行的
        Set<Long> online = WebSocketServer.connectedNodeIds();
        if (!online.contains(nodeId)) {
            return R.err("中转机不在线,无法停服:请等这台机器上的节点程序连上面板再试"
                    + "(面板显示「在线」只代表库里的状态,停服要看节点程序有没有真的连着)");
        }
        // ②③ 要删节点上的目录,老版本节点不认识这条命令 —— 提前挡住,免得出到一半才发现
        if ((MODE_NODE.equals(m) || MODE_ALL.equals(m))
                && !NodeAgentService.supportsAgentVersion(node.getVersion())) {
            return R.err("这台机器上的节点端是 " + (node.getVersion() == null ? "未知版本" : node.getVersion())
                    + ",不会清空本机(要 " + NodeAgentService.MIN_AGENT_VERSION + " 及以上);"
                    + "只想让它现在不对外服务,请选「停止服务」");
        }

        // 这台机器作为入口的隧道 → 隧道下全部转发
        List<Tunnel> tunnels = tunnelMapper.selectList(new QueryWrapper<Tunnel>().eq("in_node_id", nodeId));
        List<Long> tunnelIds = new ArrayList<>();
        if (tunnels != null) {
            for (Tunnel t : tunnels) {
                tunnelIds.add(t.getId());
            }
        }
        List<Forward> forwards = tunnelIds.isEmpty() ? new ArrayList<>()
                : forwardMapper.selectList(new QueryWrapper<Forward>().in("tunnel_id", tunnelIds));
        if (forwards == null) {
            forwards = new ArrayList<>();
        }

        // ---------- 1. 停协议:推一份空 sing-box 配置(所有入站消失,落地账号密码随之从 sing-box.json 消失) ----------
        R push = inboundService.pushNodeSingboxEmpty(nodeId);
        if (push.getCode() != 0) {
            return push;
        }

        // ---------- 2. 关转发:逐条删节点上的 gost 服务,【不删库】 ----------
        int forwardClosed = 0;
        int forwardFailed = 0;
        List<String> forwardFailReasons = new ArrayList<>();
        Set<Long> forwardIds = new LinkedHashSet<>();
        for (Forward f : forwards) {
            forwardIds.add(f.getId());
            try {
                R r = forwardService.deleteForwardServices(f);
                if (r != null && r.getCode() == 0) {
                    forwardClosed++;
                } else {
                    forwardFailed++;
                    forwardFailReasons.add("转发[" + f.getId() + " 端口 " + f.getInPort() + "]"
                            + (r == null ? "无响应" : r.getMsg()));
                }
            } catch (Exception e) {
                // 单条炸了不能拖垮整批(和 pushNodeConfig 一个口径)
                forwardFailed++;
                forwardFailReasons.add("转发[" + f.getId() + "]"
                        + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
                log.warn("停服节点 {} 时关闭转发 {} 失败: {}", nodeId, f.getId(), e.getMessage());
            }
        }

        // ---------- 3. 清空本机(②③):节点自己删 /etc/gost + systemd 单元 ----------
        boolean selfCleaned = false;
        String selfCleanMsg = null;
        if (MODE_NODE.equals(m) || MODE_ALL.equals(m)) {
            R r = nodeAgentService.selfClean(nodeId);
            if (r.getCode() != 0) {
                // 本机没清掉就不要接着删库(③):机器上还留着 secret 和配置,面板先别丢名字
                return R.err("本机数据没清掉:" + r.getMsg()
                        + "。这台机器的转发已经关了、协议已经停了,面板里的数据【一条都没删】,可以重试");
            }
            selfCleaned = true;
            Map<String, Object> d = r.getData() instanceof Map ? (Map<String, Object>) r.getData() : null;
            selfCleanMsg = d == null ? null : String.valueOf(d.get("nodeMessage"));
        }

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("mode", m);
        data.put("nodeId", nodeId);
        data.put("nodeName", node.getName());
        data.put("forwardTotal", forwards.size());
        data.put("forwardClosed", forwardClosed);
        data.put("forwardFailed", forwardFailed);
        data.put("forwardFailReasons", forwardFailReasons);
        data.put("selfClean", selfCleaned);
        data.put("selfCleanMsg", selfCleanMsg);

        // ---------- 4. ③ 才删库 ----------
        if (MODE_ALL.equals(m)) {
            deletePanelData(nodeId, node, tunnels, tunnelIds, forwards, forwardIds, data);
        } else {
            log.info("停服节点 {}「{}」(mode={}):协议已停、转发关闭 {} 条(失败 {}),数据库未动",
                    nodeId, node.getName(), m, forwardClosed, forwardFailed);
        }
        return R.ok(data);
    }

    /**
     * ③ 删面板数据:入站 / 分配 / 线路 / 转发 / 隧道 / 车友起的名字 / 暂停记录 / 线路限速。
     * 和改造前的 purge 删库部分完全一样,只是转发行改由这里统一删(节点上的服务在上一步已经关了)。
     */
    private void deletePanelData(Long nodeId, Node node, List<Tunnel> tunnels, List<Long> tunnelIds,
                                 List<Forward> forwards, Set<Long> forwardIds, Map<String, Object> data) {
        List<String> errors = new ArrayList<>();

        // 4.1 该机器上的入站(先查出来:下面的 inbound_user / 别名清理都要用)
        List<Inbound> inbounds = inboundMapper.selectList(new QueryWrapper<Inbound>().eq("node_id", nodeId));
        if (inbounds == null) {
            inbounds = new ArrayList<>();
        }
        List<Long> inboundIds = new ArrayList<>();
        for (Inbound in : inbounds) {
            inboundIds.add(in.getId());
        }

        // 4.2 inbound_user(车友在这台机器各入站里的凭证 + 分配)
        List<InboundUser> inboundUsers = inboundIds.isEmpty() ? new ArrayList<>()
                : inboundUserMapper.selectList(new QueryWrapper<InboundUser>().in("inbound_id", inboundIds));
        if (inboundUsers == null) {
            inboundUsers = new ArrayList<>();
        }
        int inboundUserDeleted = 0;
        if (!inboundIds.isEmpty()) {
            inboundUserDeleted = inboundUserMapper.delete(new QueryWrapper<InboundUser>().in("inbound_id", inboundIds));
        }

        // 4.3 inbound_line(车友 × 这台机器 × 落地的线路,含各自的订阅 token / 配额)
        List<InboundLine> lines = inboundLineMapper.selectList(new QueryWrapper<InboundLine>().eq("node_id", nodeId));
        if (lines == null) {
            lines = new ArrayList<>();
        }
        int inboundLineDeleted = inboundLineMapper.delete(new QueryWrapper<InboundLine>().eq("node_id", nodeId));

        // 4.4 inbound(协议本身)
        int inboundDeleted = inboundMapper.delete(new QueryWrapper<Inbound>().eq("node_id", nodeId));

        // 4.5 forward 行(节点上的服务上一步已经关了)
        int forwardDeleted = 0;
        if (!tunnelIds.isEmpty()) {
            forwardDeleted = forwardMapper.delete(new QueryWrapper<Forward>().in("tunnel_id", tunnelIds));
        }

        // 4.6 user_tunnel(车友在这台机器隧道上的权限/额度)
        int userTunnelDeleted = 0;
        if (!tunnelIds.isEmpty()) {
            userTunnelDeleted = userTunnelMapper.delete(
                    new QueryWrapper<com.admin.entity.UserTunnel>().in("tunnel_id", tunnelIds));
        }

        // 4.7 tunnel(这台机器的隧道;自动隧道 inbound-tunnel-nodeX 以后需要时会自动重建)
        int tunnelDeleted = tunnelMapper.delete(new QueryWrapper<Tunnel>().eq("in_node_id", nodeId));

        // 4.8 车友给这台机器起的名字:线路别名(机器|落地)、协议名、转发名
        //     (三个计数都是【真删掉的行数】,不是尝试次数;表不可用时是 0)
        int aliasDeleted = 0;
        for (InboundLine l : lines) {
            try {
                aliasDeleted += nodeNameStore.deleteUserLine(l.getUserId(), SubNames.lineKey(nodeId, l.getLandingId()));
            } catch (Exception e) {
                errors.add("清线路别名(车友 " + l.getUserId() + ")失败:" + e.getMessage());
            }
        }
        int nodeNameDeleted = 0;
        for (InboundUser iu : inboundUsers) {
            try {
                nodeNameDeleted += nodeNameStore.deleteUserInbound(iu.getUserId(), iu.getInboundId());
            } catch (Exception e) {
                errors.add("清协议名(车友 " + iu.getUserId() + ")失败:" + e.getMessage());
            }
        }
        int forwardNameDeleted = 0;
        for (Long fid : forwardIds) {
            forwardNameDeleted += nodeNameStore.deleteForward(fid);
        }

        // 4.9 这台机器上过期的自动暂停状态(forward 没了,这些记录以后不该再影响同 id 的新转发)
        for (Long fid : forwardIds) {
            accountPauseStore.remove(fid);
        }
        int staleStateDeleted = 0;
        if (!forwardIds.isEmpty()) {
            try {
                staleStateDeleted = jdbc.update("DELETE FROM `auto_pause_skip` WHERE `forward_id` IN ("
                        + placeholders(forwardIds.size()) + ")", forwardIds.toArray());
            } catch (Exception e) {
                errors.add("清自动暂停跳过记录失败:" + e.getMessage());
            }
        }

        // 4.10 线路级限速规则(绑在这台机器上的;普通规则 node_id 为空,不受影响)
        int lineSpeedDeleted = 0;
        try {
            lineSpeedDeleted = jdbc.update("DELETE FROM `speed_limit` WHERE `node_id` = ?", nodeId);
        } catch (Exception e) {
            errors.add("清线路级限速失败:" + e.getMessage());
        }

        data.put("inboundDeleted", inboundDeleted);
        data.put("inboundUserDeleted", inboundUserDeleted);
        data.put("inboundLineDeleted", inboundLineDeleted);
        data.put("forwardDeleted", forwardDeleted);
        data.put("tunnelDeleted", tunnelDeleted);
        data.put("userTunnelDeleted", userTunnelDeleted);
        data.put("aliasDeleted", aliasDeleted);
        data.put("nodeNameDeleted", nodeNameDeleted);
        data.put("forwardNameDeleted", forwardNameDeleted);
        data.put("lineSpeedDeleted", lineSpeedDeleted);
        data.put("staleStateDeleted", staleStateDeleted);
        data.put("errors", errors);
        log.warn("清空节点 {}「{}」:协议 {} 条、分配 {} 条、线路 {} 条、转发 {} 条、隧道 {} 条,本机已清空",
                nodeId, node.getName(), inboundDeleted, inboundUserDeleted, inboundLineDeleted,
                forwardDeleted, tunnelDeleted);
    }

    private static String placeholders(int n) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('?');
        }
        return sb.toString();
    }
}
