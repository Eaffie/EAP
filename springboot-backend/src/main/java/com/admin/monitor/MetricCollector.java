package com.admin.monitor;

import com.alibaba.fastjson.JSONObject;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import javax.annotation.PostConstruct;
import javax.annotation.Resource;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 把节点每 2 秒报一次的系统信息攒成「每分钟一条」存库,再汇总成「每小时一条」。
 *
 * 节点那边一行不用改:CPU/内存/累计收发字节本来就在报,之前只是转给浏览器、没存。
 * 写库只在定时任务里做,收消息的线程只动内存,不拖慢 WebSocket。
 */
@Slf4j
@Component
public class MetricCollector {

    static final long MINUTE = 60_000L;
    static final long HOUR = 3_600_000L;
    static final int GRAN_MIN = 1;
    static final int GRAN_HOUR = 60;

    private static MetricCollector INSTANCE;

    @Resource
    private JdbcTemplate jdbc;

    /** 当前这一分钟还在攒的桶 */
    private final Map<Long, Bucket> open = new ConcurrentHashMap<>();
    /** 已经攒完、等着写库的桶 */
    private final List<Bucket> done = new ArrayList<>();
    /** 每个节点上一次的累计收发字节,用来算差值 */
    private final Map<Long, long[]> lastCounters = new ConcurrentHashMap<>();

    /**
     * 每个节点「上一次上报时算出来的瞬时速度」= {rxBps, txBps}。
     * 纯内存、随上报顺手写一格,不给数据库加任何负担。
     * 页面要「测速时数字马上涨」就得看它 —— 分钟平均要等这一分钟走完才动。
     */
    private static final Map<Long, long[]> liveSpeed = new ConcurrentHashMap<>();

    /** 节点最近一次上报的瞬时速度(字节/秒)。没上报过 = null */
    public static long[] liveSpeed(long nodeId) {
        long[] v = liveSpeed.get(nodeId);
        return v == null ? null : new long[]{v[0], v[1]};
    }

    static class Bucket {
        final long nodeId;
        final long ts;
        double cpuSum, cpuMax, memSum;
        long rx, tx;
        int n;

        // 1.4.0 的新字段:不是时间序列,只是「这一分钟里这台机器长什么样」。
        // 节点每 2 秒报一次,这里取最后一次有效的值;1.3.0 的节点报不出这些,留下默认值 0 / 空。
        String os = "";
        int cores, tcpCount, udpCount;
        double load1, load5, load15;
        long memUsed, memTotal, diskUsed, diskTotal, uptime;

        Bucket(long nodeId, long ts) {
            this.nodeId = nodeId;
            this.ts = ts;
        }
    }

    @PostConstruct
    void init() {
        INSTANCE = this;
    }

    /** WebSocketServer 收到节点系统信息时调用。任何异常都吞掉,不能影响原有的广播 */
    public static void onNodeInfo(Long nodeId, JSONObject info) {
        MetricCollector c = INSTANCE;
        if (c == null || nodeId == null || info == null || !info.containsKey("memory_usage")) {
            return;
        }
        try {
            c.add(nodeId, info, System.currentTimeMillis());
            if (info.containsKey("probe")) {
                ProbeService.onProbeReport(nodeId, info.getJSONObject("probe"));
            }
        } catch (Exception e) {
            log.debug("记录节点指标失败: {}", e.getMessage());
        }
    }

    void add(long nodeId, JSONObject info, long now) {
        double cpu = info.getDoubleValue("cpu_usage");
        double mem = info.getDoubleValue("memory_usage");
        long rx = info.getLongValue("bytes_received");
        long tx = info.getLongValue("bytes_transmitted");

        // 累计值变小 = 节点重启或网卡计数清零,这一次的差值算 0,从新值重新开始算
        long[] last = lastCounters.put(nodeId, new long[]{rx, tx});
        long dRx = 0, dTx = 0;
        if (last != null && rx >= last[0] && tx >= last[1]) {
            dRx = rx - last[0];
            dTx = tx - last[1];
        }
        // 瞬时速度:节点 2 秒报一次,差值 / 2 秒。累计值变小(重启/清零)就归零,
        // 不让一个负数把页面上的速度顶成天文数字。
        long[] prevLive = liveSpeed.get(nodeId);
        long dtMs = 2000;
        if (prevLive != null && prevLive.length > 2 && prevLive[2] > 0) {
            dtMs = Math.max(500, Math.min(10_000, now - prevLive[2]));
        }
        if (last != null) {
            long rxBps = rx >= last[0] ? (rx - last[0]) * 1000L / dtMs : 0;
            long txBps = tx >= last[1] ? (tx - last[1]) * 1000L / dtMs : 0;
            liveSpeed.put(nodeId, new long[]{rxBps, txBps, now});
        } else {
            liveSpeed.put(nodeId, new long[]{0, 0, now});
        }

        long minute = now / MINUTE * MINUTE;
        synchronized (this) {
            Bucket b = open.get(nodeId);
            if (b == null || b.ts != minute) {
                if (b != null) {
                    done.add(b);
                }
                b = new Bucket(nodeId, minute);
                open.put(nodeId, b);
            }
            b.cpuSum += cpu;
            b.cpuMax = Math.max(b.cpuMax, cpu);
            b.memSum += mem;
            b.rx += dRx;
            b.tx += dTx;
            b.n++;
            applyHostStats(b, info);
        }
    }

    /**
     * 把 1.4.0 的字段写进这一分钟的桶。
     *
     * 【为什么只在「值有效」时才覆盖】节点 2 秒报一次,其中任何一次读到空值(比如 /proc 某一瞬间
     * 读失败)都不该把这一分钟已经拿到的真实值冲成 0。判断依据:
     *   - 有 cores = 这台机器至少报了新字段(1.3.0 一定是 0);
     *   - 内存/硬盘成对出现,总量为 0 视为没报。
     */
    private static void applyHostStats(Bucket b, JSONObject info) {
        String os = info.getString("os");
        if (os != null && !os.trim().isEmpty()) {
            b.os = os.trim();
        }
        int cores = info.getIntValue("cores");
        if (cores > 0) {
            b.cores = cores;
            b.load1 = info.getDoubleValue("load1");
            b.load5 = info.getDoubleValue("load5");
            b.load15 = info.getDoubleValue("load15");
            b.tcpCount = info.getIntValue("tcpCount");
            b.udpCount = info.getIntValue("udpCount");
        }
        long memTotal = info.getLongValue("memTotal");
        if (memTotal > 0) {
            b.memTotal = memTotal;
            b.memUsed = info.getLongValue("memUsed");
        }
        long diskTotal = info.getLongValue("diskTotal");
        if (diskTotal > 0) {
            b.diskTotal = diskTotal;
            b.diskUsed = info.getLongValue("diskUsed");
        }
        long uptime = info.getLongValue("uptime");
        if (uptime > 0) {
            b.uptime = uptime;
        }
    }

    /** 把已经过去的那些分钟写库。节点掉线后它最后那个桶也要靠这里收走 */
    List<Bucket> drain(long now) {
        long minute = now / MINUTE * MINUTE;
        List<Bucket> out;
        synchronized (this) {
            Iterator<Map.Entry<Long, Bucket>> it = open.entrySet().iterator();
            while (it.hasNext()) {
                Bucket b = it.next().getValue();
                if (b.ts < minute) {
                    done.add(b);
                    it.remove();
                }
            }
            out = new ArrayList<>(done);
            done.clear();
        }
        return out;
    }

    @Scheduled(fixedDelay = 20_000, initialDelay = 60_000)
    public void flush() {
        List<Bucket> list = drain(System.currentTimeMillis());
        if (list.isEmpty()) {
            return;
        }
        try {
            jdbc.batchUpdate(
                    "INSERT INTO monitor_metric (node_id, gran, ts, cpu_avg, cpu_max, mem_avg, rx, tx, samples, " +
                            "os, cores, load1, load5, load15, mem_used, mem_total, disk_used, disk_total, uptime, tcp_count, udp_count) " +
                            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE " +
                            // 同一分钟写两次(比如重连前后各攒了一个桶)就合并,不覆盖。
                            // 新字段不是累加量:只有这次真的报上来了才覆盖,否则保留这一分钟里已经拿到的值
                            "cpu_avg=(cpu_avg*samples+VALUES(cpu_avg)*VALUES(samples))/(samples+VALUES(samples))," +
                            "mem_avg=(mem_avg*samples+VALUES(mem_avg)*VALUES(samples))/(samples+VALUES(samples))," +
                            "cpu_max=GREATEST(cpu_max,VALUES(cpu_max)), rx=rx+VALUES(rx), tx=tx+VALUES(tx), samples=samples+VALUES(samples)," +
                            "os=IF(VALUES(os) IS NULL OR VALUES(os)='', os, VALUES(os))," +
                            "cores=IF(VALUES(cores)>0, VALUES(cores), cores)," +
                            "load1=IF(VALUES(cores)>0, VALUES(load1), load1)," +
                            "load5=IF(VALUES(cores)>0, VALUES(load5), load5)," +
                            "load15=IF(VALUES(cores)>0, VALUES(load15), load15)," +
                            "tcp_count=IF(VALUES(cores)>0, VALUES(tcp_count), tcp_count)," +
                            "udp_count=IF(VALUES(cores)>0, VALUES(udp_count), udp_count)," +
                            "mem_used=IF(VALUES(mem_total)>0, VALUES(mem_used), mem_used)," +
                            "mem_total=IF(VALUES(mem_total)>0, VALUES(mem_total), mem_total)," +
                            "disk_used=IF(VALUES(disk_total)>0, VALUES(disk_used), disk_used)," +
                            "disk_total=IF(VALUES(disk_total)>0, VALUES(disk_total), disk_total)," +
                            "uptime=IF(VALUES(uptime)>0, VALUES(uptime), uptime)",
                    list, list.size(), (ps, b) -> {
                        ps.setLong(1, b.nodeId);
                        ps.setInt(2, GRAN_MIN);
                        ps.setLong(3, b.ts);
                        ps.setDouble(4, b.cpuSum / b.n);
                        ps.setDouble(5, b.cpuMax);
                        ps.setDouble(6, b.memSum / b.n);
                        ps.setLong(7, b.rx);
                        ps.setLong(8, b.tx);
                        ps.setInt(9, b.n);
                        if (b.os == null || b.os.isEmpty()) {
                            ps.setString(10, "");
                        } else {
                            ps.setString(10, b.os);
                        }
                        ps.setInt(11, b.cores);
                        ps.setDouble(12, b.load1);
                        ps.setDouble(13, b.load5);
                        ps.setDouble(14, b.load15);
                        ps.setLong(15, b.memUsed);
                        ps.setLong(16, b.memTotal);
                        ps.setLong(17, b.diskUsed);
                        ps.setLong(18, b.diskTotal);
                        ps.setLong(19, b.uptime);
                        ps.setInt(20, b.tcpCount);
                        ps.setInt(21, b.udpCount);
                    });
        } catch (Exception e) {
            // 表没建出来等情况:丢掉这一批,不重试、不堆积内存
            log.warn("写入监控指标失败: {}", e.getMessage());
        }
    }

    /**
     * 每小时把分钟数据汇总成小时数据,再删过期的。
     * 每次都重算最近 3 个小时(幂等覆盖),面板中途重启过也能补上。
     */
    @Scheduled(cron = "0 2 * * * ?")
    public void rollupAndPrune() {
        long now = System.currentTimeMillis();
        long hourStart = now / HOUR * HOUR;
        try {
            jdbc.update(
                    "INSERT INTO monitor_metric (node_id, gran, ts, cpu_avg, cpu_max, mem_avg, rx, tx, samples) " +
                            "SELECT node_id, ?, ts - MOD(ts, ?), SUM(cpu_avg*samples)/SUM(samples), MAX(cpu_max), " +
                            "SUM(mem_avg*samples)/SUM(samples), SUM(rx), SUM(tx), SUM(samples) " +
                            "FROM monitor_metric WHERE gran = ? AND ts >= ? AND ts < ? GROUP BY node_id, ts - MOD(ts, ?) " +
                            "ON DUPLICATE KEY UPDATE cpu_avg=VALUES(cpu_avg), cpu_max=VALUES(cpu_max), mem_avg=VALUES(mem_avg), " +
                            "rx=VALUES(rx), tx=VALUES(tx), samples=VALUES(samples)",
                    GRAN_HOUR, HOUR, GRAN_MIN, hourStart - 3 * HOUR, hourStart, HOUR);
            jdbc.update("DELETE FROM monitor_metric WHERE gran = ? AND ts < ?", GRAN_MIN, now - 7 * 24 * HOUR);
            jdbc.update("DELETE FROM monitor_metric WHERE gran = ? AND ts < ?", GRAN_HOUR, now - 90 * 24 * HOUR);
            // 删掉的转发机,历史数据一起清掉
            jdbc.update("DELETE FROM monitor_metric WHERE node_id NOT IN (SELECT id FROM node)");
        } catch (Exception e) {
            log.warn("监控数据汇总/清理失败: {}", e.getMessage());
        }
    }
}
