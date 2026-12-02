package com.admin.monitor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.Resource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 总览数据:管理员的监控页和公开状态页共用 */
@Component
public class OverviewService {

    @Resource
    private JdbcTemplate jdbc;
    @Resource
    private NodeUsage nodeUsage;

    /** 三网历史色块:每个目标最多给这么多点(前端一排色块放得下的量) */
    static final int PROBE_HISTORY_POINTS = 16;
    /** 往回取多长的历史。探测 5 分钟一个点,16 个点 80 分钟,取 3 小时足够填满且留出停机空窗 */
    static final long PROBE_HISTORY_SPAN_MS = 3 * 60 * 60 * 1000L;

    /** 状态页也用这份数据,publicOnly=true 时去掉 IP、到期、额度这些不该公开的 */
    public List<Map<String, Object>> build(boolean publicOnly) {
        long now = System.currentTimeMillis();
        List<Map<String, Object>> nodes = jdbc.queryForList(
                // 到期 / 额度 / 状态页显示已经从 monitor_node_meta 搬进 node 表(见 NodeMetaSchema),
                // 这里直接读 node,不再 JOIN 老表:编辑转发机保存后总览立刻就是新值
                "SELECT n.id, n.name, n.server_ip serverIp, n.server_ipv6 serverIpv6, n.status, n.version, n.region, " +
                        "n.expire_date expireDate, n.quota_gb quotaGb, " +
                        "COALESCE(n.reset_day,1) resetDay, COALESCE(n.traffic_mode,'both') trafficMode, " +
                        "COALESCE(n.public_show,1) publicShow, n.public_name publicName " +
                        "FROM node n ORDER BY n.id");
        Map<Long, Map<String, Object>> latest = new java.util.HashMap<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT x.node_id, x.cpu_avg cpu, x.mem_avg mem, x.rx DIV 60 rxRate, x.tx DIV 60 txRate, " +
                        // 1.4.0 的机器画像;1.3.0 的节点这三类列是默认值 0 / 空串,前端按「—」显示
                        "x.os, x.cores, x.load1, x.load5, x.load15, x.mem_used memUsed, x.mem_total memTotal, " +
                        "x.disk_used diskUsed, x.disk_total diskTotal, x.uptime, x.tcp_count tcpCount, x.udp_count udpCount " +
                        "FROM monitor_metric x " +
                        "JOIN (SELECT node_id, MAX(ts) ts FROM monitor_metric WHERE gran = 1 AND ts >= ? GROUP BY node_id) y " +
                        "ON x.node_id = y.node_id AND x.ts = y.ts AND x.gran = 1", now - 3 * 60_000L)) {
            latest.put(((Number) r.get("node_id")).longValue(), r);
        }
        Map<Long, List<Map<String, Object>>> probes = new java.util.HashMap<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT p.node_id, t.id targetId, t.name, t.scope scope, ROUND(p.avg_ms,1) avg, ROUND(p.loss,1) loss FROM monitor_probe p " +
                        "JOIN (SELECT node_id, target_id, MAX(ts) ts FROM monitor_probe WHERE gran = 1 AND ts >= ? GROUP BY node_id, target_id) q " +
                        "ON p.node_id = q.node_id AND p.target_id = q.target_id AND p.ts = q.ts AND p.gran = 1 " +
                        "JOIN monitor_probe_target t ON t.id = p.target_id ORDER BY t.sort, t.id", now - 15 * 60_000L)) {
            probes.computeIfAbsent(((Number) r.get("node_id")).longValue(), k -> new java.util.ArrayList<>()).add(r);
        }
        // 三网历史色块:最近若干个点的延迟/丢包,前端画成一排小方块
        Map<Long, Map<Integer, List<Map<String, Object>>>> probeHistory = probeHistory(now);
        Map<Long, Long> since = new java.util.HashMap<>();
        for (Map<String, Object> n : nodes) {
            since.put(((Number) n.get("id")).longValue(), NodeUsage.cycleStart(((Number) n.get("resetDay")).intValue()));
        }
        Map<Long, long[]> used = nodeUsage.usageSince(since);
        // 三网线路类型:单独一条查询 + 内部 try/catch,列没加出来时只是四列为 null,不影响总览
        Map<Long, Map<String, Object>> lines = LineDetectService.loadLineInfo(jdbc);

        List<Map<String, Object>> out = new java.util.ArrayList<>();
        for (Map<String, Object> n : nodes) {
            long id = ((Number) n.get("id")).longValue();
            if (publicOnly && ((Number) n.get("publicShow")).intValue() == 0) {
                continue;
            }
            Map<String, Object> o = new java.util.LinkedHashMap<>();
            o.put("id", id);
            Object pn = n.get("publicName");
            o.put("name", publicOnly && pn != null ? pn : n.get("name"));
            o.put("online", n.get("status") != null && ((Number) n.get("status")).intValue() == 1);
            Map<String, Object> l = latest.get(id);
            o.put("cpu", l == null ? null : l.get("cpu"));
            o.put("mem", l == null ? null : l.get("mem"));
            o.put("rxRate", l == null ? null : l.get("rxRate"));
            o.put("txRate", l == null ? null : l.get("txRate"));
            // 瞬时速度(节点最近一次上报的窗口):页面「网速」用它,测速时数字立刻动。
            // 拿不到就退回分钟平均,绝不给 null。纯内存读取,不查库。
            long[] live = com.admin.monitor.MetricCollector.liveSpeed(((Number) id).longValue());
            o.put("rxNow", live == null ? (l == null ? null : l.get("rxRate")) : live[0]);
            o.put("txNow", live == null ? (l == null ? null : l.get("txRate")) : live[1]);
            o.put("probes", probes.getOrDefault(id, List.of()));
            // 地区:只用来给延迟上色(前端按地区分档),公开状态页也带 —— 不是敏感信息
            o.put("region", n.get("region"));
            // 1.4.0 的机器画像。
            // 【「有没有报」看 cores,不看值本身】负载 0.00、TCP 0 都是合法数据(机器真的闲着),
            // 用「等于 0 就算没报」会把它们显示成「—」。cores 只有 1.4.0 及以上才会报,
            // 拿它当整批字段的开关:有 cores 就原样给(哪怕全是 0),没有就全给 null 让前端显示「—」。
            // 这些字段(系统 / 核数 / 内存与硬盘的绝对量 / 开机时长)公开状态页也要用来画新版卡片,
            // 都不涉及隐私;负载和连接数只给管理员。
            boolean hasStat = l != null && l.get("cores") != null && ((Number) l.get("cores")).longValue() > 0;
            o.put("os", l == null ? null : blankToNull(l.get("os")));
            o.put("cores", hasStat ? l.get("cores") : null);
            o.put("memUsed", hasStat ? l.get("memUsed") : null);
            o.put("memTotal", hasStat ? l.get("memTotal") : null);
            o.put("diskUsed", hasStat ? l.get("diskUsed") : null);
            o.put("diskTotal", hasStat ? l.get("diskTotal") : null);
            // uptime 是 1.3.0 就有的老字段,一直有值;0 只可能是没读到
            o.put("uptime", l == null ? null : zeroToNull(l.get("uptime")));
            // 状态页也要画延迟色块和「节点需升级」提示:给版本支持标记,但不给版本号本身
            o.put("probeSupported", ProbeService.supports(n.get("version") == null ? null : n.get("version").toString()));
            // 三网线路类型:null = 还没测过(前端显示「线路:未测」);
            // lineSupported=false = 节点端 < 1.4.1,显示「线路:需升级节点端」
            Map<String, Object> line = lines.get(id);
            o.put("lineCt", line == null ? null : line.get("line_ct"));
            o.put("lineCu", line == null ? null : line.get("line_cu"));
            o.put("lineCm", line == null ? null : line.get("line_cm"));
            // 借道明细:via_ct/via_cu/via_cm 时「借的是哪条线」的档次代号(cmi/9808/cn2…)
            o.put("lineCtVia", line == null ? null : line.get("line_ct_via"));
            o.put("lineCuVia", line == null ? null : line.get("line_cu_via"));
            o.put("lineCmVia", line == null ? null : line.get("line_cm_via"));
            o.put("lineChecked", line == null ? null : line.get("line_checked"));
            o.put("lineSupported", LineDetectService.supports(n.get("version") == null ? null : n.get("version").toString()));
            o.put("probeHistory", probeHistory.getOrDefault(id, Map.of()));
            long[] u = used.getOrDefault(id, new long[]{0, 0});
            o.put("cycleRx", u[0]);
            o.put("cycleTx", u[1]);
            if (!publicOnly) {
                o.put("load1", hasStat ? l.get("load1") : null);
                o.put("load5", hasStat ? l.get("load5") : null);
                o.put("load15", hasStat ? l.get("load15") : null);
                o.put("tcpCount", hasStat ? l.get("tcpCount") : null);
                o.put("udpCount", hasStat ? l.get("udpCount") : null);
                o.put("serverIp", n.get("serverIp"));
                // 公网 IPv6:和 IPv4 同一行显示(只有管理员看得到,状态页不给)
                o.put("serverIpv6", blankToNull(n.get("serverIpv6")));
                o.put("version", n.get("version"));
                o.put("expireDate", n.get("expireDate") == null ? null : n.get("expireDate").toString());
                o.put("quotaGb", n.get("quotaGb"));
                o.put("resetDay", n.get("resetDay"));
                o.put("trafficMode", n.get("trafficMode"));
                o.put("publicShow", ((Number) n.get("publicShow")).intValue() == 1);
                o.put("publicName", pn);
                o.put("cycleUsed", NodeUsage.counted(u[0], u[1], String.valueOf(n.get("trafficMode"))));
            }
            out.add(o);
        }
        return out;
    }

    /**
     * 每台机器每个目标最近 PROBE_HISTORY_POINTS 个采样点(按时间正序)。
     *
     * 【为什么在总览里一次给全,而不是让前端再调 /monitor/probes】
     * 卡片上 3 个目标 × 8 台机器 = 24 次请求,而且每次都要重新算一遍分页窗口;
     * 这里一条 SQL 取完(3 小时内 8 台约 600 行),前端拿到的直接就是能画的数组。
     */
    private Map<Long, Map<Integer, List<Map<String, Object>>>> probeHistory(long now) {
        Map<Long, Map<Integer, List<Map<String, Object>>>> out = new HashMap<>();
        try {
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT node_id, target_id, ROUND(avg_ms,1) avg, ROUND(loss,1) loss FROM monitor_probe " +
                            "WHERE gran = 1 AND ts >= ? ORDER BY node_id, target_id, ts",
                    now - PROBE_HISTORY_SPAN_MS);
            for (Map<String, Object> r : rows) {
                long nodeId = ((Number) r.get("node_id")).longValue();
                int targetId = ((Number) r.get("target_id")).intValue();
                Map<String, Object> point = new LinkedHashMap<>();
                point.put("avg", r.get("avg"));
                point.put("loss", r.get("loss"));
                List<Map<String, Object>> list = out
                        .computeIfAbsent(nodeId, k -> new LinkedHashMap<>())
                        .computeIfAbsent(targetId, k -> new ArrayList<>());
                list.add(point);
                // 只要最近的 N 个:多了从头部丢掉(数据量小,ArrayList 头删够用)
                if (list.size() > PROBE_HISTORY_POINTS) {
                    list.remove(0);
                }
            }
        } catch (Exception e) {
            // 历史拿不到不影响总览其它字段,前端会退回用最新一个点画一个块
        }
        return out;
    }

    /** 1.3.0 的节点 os 列是空串,当成「没有」而不是「系统名叫空」 */
    private static Object blankToNull(Object v) {
        return v == null || v.toString().trim().isEmpty() ? null : v;
    }

    /** 0 = 节点没报这一项(老节点 / 读文件失败),输出 null 让前端显示「—」 */
    private static Object zeroToNull(Object v) {
        if (v == null) {
            return null;
        }
        if (v instanceof Number && ((Number) v).doubleValue() == 0) {
            return null;
        }
        return v;
    }
}
