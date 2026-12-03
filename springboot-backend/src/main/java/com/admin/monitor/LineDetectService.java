package com.admin.monitor;

import com.admin.common.dto.GostDto;
import com.admin.common.task.GostVersionService;
import com.admin.common.utils.WebSocketServer;
import com.alibaba.fastjson.JSONArray;
import com.alibaba.fastjson.JSONObject;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import javax.annotation.PostConstruct;
import javax.annotation.Resource;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 三网线路类型检测:定时让每台中转机做一次三网 traceroute,面板按「回程经过了哪家运营商的
 * 哪些 AS」判定每条线的档次,结果存在 node 表,卡片上显示一行彩色标签。
 *
 * 【分工】节点只回传每跳 IP(go-gost/x/socket/line_detect.go),AS 判定全在面板:
 *   · 改判定规则 / 补前缀表不用再升级 8 台机器;
 *   · 判定依据可查(面板这边有完整前缀表),不是节点上的黑盒。
 *
 * 【节奏】节点每次连上面板补一次(上次检测超过 12 小时才补),之后每 30 分钟扫一遍到期该测的。
 * 老版本节点(不认识 LineDetect)静默跳过,只记 debug —— 1.3.0 / 1.4.0 的机器不能因此报错。
 *
 * 【结果怎么回来】节点收到命令先回一个「已开始」,30~80 秒后单独发一条
 * {"type":"LineDetectResult","requestId":...}。那条消息在 WebSocketServer 里被转到 onReport。
 * 命令通道是串行的,不能同步等 traceroute(会把车主改转发之类的命令堵在后面)。
 */
@Slf4j
@Component
public class LineDetectService {

    /** 认识 LineDetect 的最低节点端版本(比 1.4.0 高一档:1.4.0 装了但没有这条命令) */
    public static final String MIN_AGENT_VERSION = "1.4.1";

    /** 两次检测的最小间隔 */
    static final long INTERVAL_MS = 12 * 60 * 60 * 1000L;
    /** 同一台机器两次下发的最小间隔(防止刚连上那几秒和定时扫描撞车) */
    static final long PUSH_COOLDOWN_MS = 10 * 60 * 1000L;

    static final String CT = "ct";
    static final String CU = "cu";
    static final String CM = "cm";

    /** 借道:本运营商路径里没有它自己的 AS,但出现了别家的 —— 存这三个值(6 字符,VARCHAR(8) 放得下) */
    static final String VIA_CT = "via_ct";
    static final String VIA_CU = "via_cu";
    static final String VIA_CM = "via_cm";

    /** 遍历三家用的固定顺序(同一跳只可能命中一家;借道同档并列时取路径里更靠前的那一跳) */
    private static final String[] CARRIERS = {CT, CU, CM};

    /**
     * 内置 IP 前缀 → origin AS 表(本地快路径,离线可用)。
     *
     * 【为什么和任务书给的区间不完全一样】任务书自己也写了「允许补充更准确的小段,不要照抄出错」。
     * 下面这些是实测/查证后改过的:
     *   · 203.160.0.0/16 不是 CTG:其中 203.160.0.0/23 属越南 VNPT(AS45899),
     *     203.160.71.0/24 属联通国际 CUG(AS10099)。整段当 CTG 会把越南/联通跳判成电信。
     *   · CMIN2(AS58807)实际公告的是 223.120.128.0/17;223.120.0.0/17 才是 CMI(AS58453)。
     *     任务书里「CMIN2 = 221.183.0.0/16」是错的:221.183.x.x 实测 origin 是 AS9808(移动国内骨干)。
     *   · 三网测速点本身不一定在 4134/4837/9808:实测上海电信 202.96.209.133 是 AS4812、
     *     北京联通 221.179.155.161 是 AS56048、广东移动 211.136.192.6 是 AS56040。
     *     不补这三个省级 AS,最后一跳会「谁都不认识」,判成红。
     *
     * 匹配规则:最长前缀优先(所以 221.179.155.0/24 会盖过 221.176.0.0/13)。
     * 命中不了 = 不认识,该跳直接忽略(不是判红;整条都没有任何已知运营商 AS 才判红)。
     */
    private static final String[][] PREFIX_TABLE = {
            // ---------- 电信 AS4134(163)/ AS4809(CN2)/ AS23764(CTG) ----------
            {"59.43.0.0/16", "4809"},     // CN2(国际精品网,回程常见 59.43.x.x)
            {"202.97.0.0/16", "4134"},    // 163 国际出口骨干
            {"202.96.0.0/12", "4134"},    // 163 / 各省电信(含上海 202.96.x)
            {"61.128.0.0/10", "4134"},    // 163 西部段
            {"124.74.0.0/16", "4812"},    // 上海电信(AS4812)
            // CTG(AS23764,电信国际):用 RIPE 实际公告的前缀,避开 203.160.0.0/16 这个混合段
            {"203.15.116.0/24", "23764"},
            {"203.33.8.0/24", "23764"},
            {"203.86.115.0/24", "23764"},
            {"203.86.126.0/24", "23764"},
            {"203.195.115.0/24", "23764"},
            {"218.30.39.0/24", "23764"},
            {"202.55.2.0/24", "23764"},
            {"202.55.7.0/24", "23764"},
            {"203.80.141.0/24", "23764"},
            {"203.196.12.0/24", "23764"},
            {"203.14.191.0/24", "23764"},
            {"183.91.63.0/24", "23764"},
            {"121.59.140.0/24", "23764"},
            {"220.174.94.0/23", "23764"},
            {"69.194.172.0/24", "23764"},
            // ---------- 联通 AS4837(169)/ AS9929(CUII)/ AS10099(CUG) ----------
            {"219.158.0.0/16", "4837"},   // 169 骨干
            {"218.105.0.0/16", "9929"},   // 9929 精品网
            {"210.51.0.0/16", "9929"},
            {"203.160.71.0/24", "10099"}, // 联通国际 CUG
            {"221.179.155.0/24", "56048"},// 北京联通(AS56048,实测目标所在段)
            // ---------- 移动 AS9808 / AS58453(CMI)/ AS58807(CMIN2) ----------
            {"223.120.128.0/17", "58807"},// CMIN2(实测 223.120.128.0/17 属 AS58807)
            {"223.120.0.0/17", "58453"},  // CMI
            {"223.121.0.0/16", "58453"},
            {"211.136.0.0/13", "9808"},   // 移动国内骨干
            {"221.176.0.0/13", "9808"},   // 移动国内骨干(221.179.155.0/24 已被上面的联通 /24 盖过)
    };

    /** 每家的档次从高到低;同一路径出现多个时取最高档(绿 > 蓝 > 橙 > 红) */
    private static final String[] CT_ORDER = {"cn2", "ctg", "163"};
    private static final String[] CU_ORDER = {"9929", "cug", "4837"};
    private static final String[] CM_ORDER = {"cmin2", "cmi", "9808"};

    private static final List<Prefix> PREFIXES = buildPrefixes();

    private static LineDetectService INSTANCE;

    @Resource
    private JdbcTemplate jdbc;

    /** 下发命令走 send_msg(最多阻塞 10 秒),单独线程,不卡 WebSocket 建连 */
    private final ExecutorService pusher = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "line-detect");
        t.setDaemon(true);
        return t;
    });

    /** 上次下发时间,避免同一台机器在冷却期内被重复下发 */
    private final Map<Long, Long> lastPush = new ConcurrentHashMap<>();

    @PostConstruct
    void init() {
        INSTANCE = this;
    }

    public static boolean supports(String version) {
        return version != null && GostVersionService.compare(version, MIN_AGENT_VERSION) >= 0;
    }

    /** WebSocketServer 在节点连上来时调用;老版本静默跳过,只记 debug */
    public static void onNodeConnected(Long nodeId, String version) {
        LineDetectService s = INSTANCE;
        if (s == null || nodeId == null) {
            return;
        }
        if (!supports(version)) {
            log.debug("节点 {} 版本 {} 不支持三网线路检测,跳过", nodeId, version);
            return;
        }
        s.pusher.submit(() -> s.pushIfDue(nodeId));
    }

    /** 每 30 分钟扫一次:在线 + 版本够 + 上次检测超过 12 小时的机器补测 */
    @Scheduled(fixedDelay = 1_800_000L, initialDelay = 240_000L)
    public void scanDue() {
        try {
            List<Map<String, Object>> nodes = jdbc.queryForList("SELECT id, version FROM node WHERE status = 1");
            for (Map<String, Object> n : nodes) {
                Object v = n.get("version");
                if (!supports(v == null ? null : v.toString())) {
                    continue;
                }
                long id = ((Number) n.get("id")).longValue();
                pusher.submit(() -> pushIfDue(id));
            }
        } catch (Exception e) {
            log.debug("三网线路检测定时扫描失败: {}", e.getMessage());
        }
    }

    /**
     * 到点才下发:上次检测在 12 小时内、或 10 分钟内刚发过,就直接跳过。
     * 节点重连很频繁(改配置、重启 gost 都会重连),不按 line_checked 拦就会变成「一重连就重测」。
     */
    /**
     * 强制重测一次,绕过 12 小时周期和 10 分钟冷却。
     *
     * 「重推配置」之后调用:换机器、换出口之后,线路档次必须跟着重测,
     * 否则卡片上还挂着上一台机器的标签(看着是 CN2,实际已经在跑 163)。
     * 异步执行 + 自己判版本,失败只记日志,绝不影响重推本身的结果。
     */
    public static void forceDetect(Long nodeId) {
        LineDetectService s = INSTANCE;
        if (s == null || nodeId == null) {
            return;
        }
        s.pusher.submit(() -> s.push(nodeId, true));
    }

    void pushIfDue(long nodeId) {
        push(nodeId, false);
    }

    private void push(long nodeId, boolean force) {
        long now = System.currentTimeMillis();
        if (force) {
            // 强制重测也查一下版本:1.4.1 以下不认识 LineDetect,发了也是白发
            String version = null;
            try {
                version = jdbc.queryForObject("SELECT version FROM node WHERE id = ?", String.class, nodeId);
            } catch (Exception e) {
                log.debug("读取节点 {} 版本失败: {}", nodeId, e.getMessage());
            }
            if (!supports(version)) {
                log.debug("节点 {} 版本 {} 不支持三网线路检测,跳过强制重测", nodeId, version);
                return;
            }
        } else {
            Long last = lastPush.get(nodeId);
            if (last != null && now - last < PUSH_COOLDOWN_MS) {
                return;
            }
            Long checked = lastChecked(nodeId);
            if (checked != null && checked > 0 && now - checked < INTERVAL_MS) {
                return;
            }
        }
        JSONObject payload = new JSONObject();
        payload.put("ts", now);
        lastPush.put(nodeId, now);
        GostDto r = WebSocketServer.send_msg(nodeId, payload, "LineDetect");
        if (r == null || r.getCode() == null || r.getCode() != 1) {
            log.debug("节点 {} 下发三网线路检测未生效: {}", nodeId, r == null ? "无响应" : r.getMsg());
            return;
        }
        log.info("节点 {} 已开始三网线路检测: {}", nodeId, r.getMsg());
    }

    /** 读上次检测时间;列还没加出来 / 查询失败都当「没测过」 */
    private Long lastChecked(long nodeId) {
        try {
            return jdbc.queryForObject("SELECT line_checked FROM node WHERE id = ?", Long.class, nodeId);
        } catch (Exception e) {
            return null;
        }
    }

    /** 历史保留 1 年:每天凌晨清一次过期的和被删掉的转发机 */
    @Scheduled(cron = "0 17 4 * * ?")
    public void purgeHistory() {
        try {
            jdbc.update("DELETE FROM node_line_history WHERE ts < ?",
                    System.currentTimeMillis() - 365L * 24 * 3600 * 1000);
            jdbc.update("DELETE FROM node_line_history WHERE node_id NOT IN (SELECT id FROM node)");
        } catch (Exception e) {
            log.debug("清理三网线路检测历史失败: {}", e.getMessage());
        }
    }

    /**
     * 节点回传的 LineDetectResult。三种运营商的等级各自独立判:
     *   ok=false → err(卡片上显示「?」);ok=true → 按 hop 里出现的运营商 AS 取最高档;
     *   本家一个都没有但别家有 → 借道(via_xx + 被借那家的档次代号),三家都没有 → red(直连)。
     */
    public static void onReport(Long nodeId, JSONObject data) {
        LineDetectService s = INSTANCE;
        if (s == null || nodeId == null || data == null) {
            return;
        }
        try {
            JSONArray results = data.getJSONArray("results");
            if (results == null || results.isEmpty()) {
                return;
            }
            String ct = null, cu = null, cm = null;
            // 借道时「被借的那条线」是哪一档(cmi / cmin2 / cn2 …),卡片和 hover 上要写全
            String ctVia = null, cuVia = null, cmVia = null;
            for (int i = 0; i < results.size(); i++) {
                JSONObject r = results.getJSONObject(i);
                if (r == null) {
                    continue;
                }
                String carrier = r.getString("carrier");
                if (carrier == null) {
                    continue;
                }
                Verdict v = r.getBooleanValue("ok")
                        ? classify(carrier, r.getJSONArray("hops"))
                        : new Verdict("err", null);
                switch (carrier) {
                    case CT:
                        ct = v.value;
                        ctVia = v.via;
                        break;
                    case CU:
                        cu = v.value;
                        cuVia = v.via;
                        break;
                    case CM:
                        cm = v.value;
                        cmVia = v.via;
                        break;
                    default:
                        break;
                }
            }
            long ts = data.getLongValue("ts");
            if (ts <= 0) {
                ts = System.currentTimeMillis();
            }
            s.jdbc.update("UPDATE node SET line_ct = ?, line_cu = ?, line_cm = ?, line_checked = ? WHERE id = ?",
                    ct, cu, cm, ts, nodeId);
            // 借道明细单独一条 UPDATE:列还没加出来时只丢「借道 XX」这半句,主线判定照样落库
            try {
                s.jdbc.update("UPDATE node SET line_ct_via = ?, line_cu_via = ?, line_cm_via = ? WHERE id = ?",
                        ctVia, cuVia, cmVia, nodeId);
            } catch (Exception e) {
                log.debug("写入借道明细失败(列还没加出来?): {}", e.getMessage());
            }
            // 历史:每次检测都留一行(检测失败时三列都是 NULL)。单独 try/catch:
            // 历史表建不出来也不影响 node 上的「当前值」。
            // 【三家全部失败时历史写 NULL 而不是 err】历史块用「三列全空」来表示「那天没测成」,
            // 比三行问号更一眼;node 表仍保留 err,卡片上按运营商单独显示「?」。
            boolean allFailed = "err".equals(ct) && "err".equals(cu) && "err".equals(cm);
            String hct = allFailed ? null : ct;
            String hcu = allFailed ? null : cu;
            String hcm = allFailed ? null : cm;
            try {
                s.jdbc.update("INSERT INTO node_line_history (node_id, ts, line_ct, line_cu, line_cm, " +
                                "line_ct_via, line_cu_via, line_cm_via) " +
                                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE " +
                                "line_ct = VALUES(line_ct), line_cu = VALUES(line_cu), line_cm = VALUES(line_cm), " +
                                "line_ct_via = VALUES(line_ct_via), line_cu_via = VALUES(line_cu_via), " +
                                "line_cm_via = VALUES(line_cm_via)",
                        nodeId, ts, hct, hcu, hcm,
                        allFailed ? null : ctVia, allFailed ? null : cuVia, allFailed ? null : cmVia);
            } catch (Exception e) {
                // 老库的历史表还没补出 via 列:退回老写法,别把这次历史整条丢掉
                try {
                    s.jdbc.update("INSERT INTO node_line_history (node_id, ts, line_ct, line_cu, line_cm) " +
                                    "VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE " +
                                    "line_ct = VALUES(line_ct), line_cu = VALUES(line_cu), line_cm = VALUES(line_cm)",
                            nodeId, ts, hct, hcu, hcm);
                } catch (Exception e2) {
                    log.debug("写入三网线路检测历史失败: {}", e2.getMessage());
                }
            }
            log.info("节点 {} 三网线路判定完成: 电信={}{} 联通={}{} 移动={}{}", nodeId,
                    ct, ctVia == null ? "" : "(" + ctVia + ")",
                    cu, cuVia == null ? "" : "(" + cuVia + ")",
                    cm, cmVia == null ? "" : "(" + cmVia + ")");
        } catch (Exception e) {
            log.debug("保存三网线路检测结果失败: {}", e.getMessage());
        }
    }

    /**
     * 单个运营商独立判,三步顺序不能变:
     *   ① 路径里有【本运营商】的 AS → 按本家档次取最高(绿 > 蓝 > 橙);
     *   ② 本家一个都没有、但路径里有别家的 AS → 记「借道」(via_ct / via_cu / via_cm),
     *      取别家里出现过的最高档;同档并列取路径里更靠前的那一跳(离我们最近的证据);
     *   ③ 三家的 AS 一个都没有 → red(直连,没走任何国内骨干)。
     *
     * 【为什么联通会借道移动】HK-HYk 到联通测速点的实际路径是 CMI(223.120.2.x) → 移动 221.183.x → 联通终点,
     * 整条路没有联通 AS;以前一律记 red(直连)是错的 —— 它明明是绕移动回来的。
     */
    static Verdict classify(String carrier, JSONArray hops) {
        String[] order = orderOf(carrier);
        if (order == null || hops == null || hops.isEmpty()) {
            return new Verdict("red", null);
        }
        // ① 本运营商
        int own = bestRank(order, carrier, hops);
        if (own >= 0) {
            return new Verdict(order[own], null);
        }
        // ② 借道:每跳只看一次 AS,取别家出现过的最高档
        String via = null;
        String viaTier = null;
        int best = Integer.MAX_VALUE;
        for (int i = 0; i < hops.size(); i++) {
            JSONObject hop = hops.getJSONObject(i);
            if (hop == null) {
                continue;
            }
            int asn = asnOf(hop.getString("ip"));
            if (asn <= 0) {
                continue;
            }
            for (String other : CARRIERS) {
                if (other.equals(carrier)) {
                    continue;
                }
                String key = keyOf(other, asn);
                int rank = rankOf(orderOf(other), key);
                if (rank >= 0 && rank < best) {
                    best = rank;
                    via = viaOf(other);
                    viaTier = key;
                }
            }
        }
        // ③ 三家一个都不认识
        return via == null ? new Verdict("red", null) : new Verdict(via, viaTier);
    }

    /** 一个运营商的判定结果:value 存 line_xx,via 存 line_xx_via(借道时被借那家的档次,没借道 = null) */
    static final class Verdict {
        final String value;
        final String via;

        Verdict(String value, String via) {
            this.value = value;
            this.via = via;
        }
    }

    /** 该运营商的档次顺序;不是三网之一返回 null */
    static String[] orderOf(String carrier) {
        if (CT.equals(carrier)) {
            return CT_ORDER;
        }
        if (CU.equals(carrier)) {
            return CU_ORDER;
        }
        if (CM.equals(carrier)) {
            return CM_ORDER;
        }
        return null;
    }

    /** 运营商 → 借道标记 */
    static String viaOf(String carrier) {
        if (CT.equals(carrier)) {
            return VIA_CT;
        }
        if (CU.equals(carrier)) {
            return VIA_CU;
        }
        if (CM.equals(carrier)) {
            return VIA_CM;
        }
        return null;
    }

    /** 档次 key 在 order 里的序号:0 = 最高档(绿);不是这一档/认不出返回 -1 */
    static int rankOf(String[] order, String key) {
        if (order == null || key == null) {
            return -1;
        }
        for (int i = 0; i < order.length; i++) {
            if (order[i].equals(key)) {
                return i;
            }
        }
        return -1;
    }

    /** 某家在整条路径里出现过的最高档序号;一个都没有返回 -1 */
    static int bestRank(String[] order, String carrier, JSONArray hops) {
        int best = -1;
        for (int i = 0; i < hops.size(); i++) {
            JSONObject hop = hops.getJSONObject(i);
            if (hop == null) {
                continue;
            }
            int rank = rankOf(order, keyOf(carrier, asnOf(hop.getString("ip"))));
            if (rank >= 0 && (best < 0 || rank < best)) {
                best = rank;
            }
        }
        return best;
    }

    /** AS → 该运营商的档次 key;不属于这家/不是已知档次的 AS 返回 null */
    static String keyOf(String carrier, int asn) {
        if (asn <= 0) {
            return null;
        }
        if (CT.equals(carrier)) {
            if (asn == 4809) {
                return "cn2";
            }
            if (asn == 23764) {
                return "ctg";
            }
            // 163 骨干 + 各省电信(4812 等):都是普通 163 档
            if (asn == 4134 || asn == 4812) {
                return "163";
            }
            return null;
        }
        if (CU.equals(carrier)) {
            if (asn == 9929) {
                return "9929";
            }
            if (asn == 10099) {
                return "cug";
            }
            // 4837 骨干 + 各省联通(56048 等):普通 169 档
            if (asn == 4837 || asn == 56048) {
                return "4837";
            }
            return null;
        }
        if (CM.equals(carrier)) {
            if (asn == 58807) {
                return "cmin2";
            }
            if (asn == 58453) {
                return "cmi";
            }
            // 9808 骨干 + 各省移动(56040 等)
            if (asn == 9808 || asn == 56040) {
                return "9808";
            }
            return null;
        }
        return null;
    }

    // ==================== 前缀表 ====================

    static final class Prefix {
        final long net;
        final int bits;
        final int asn;

        Prefix(long net, int bits, int asn) {
            this.net = net;
            this.bits = bits;
            this.asn = asn;
        }
    }

    private static List<Prefix> buildPrefixes() {
        List<Prefix> list = new ArrayList<>();
        for (String[] row : PREFIX_TABLE) {
            int slash = row[0].indexOf('/');
            long net = ipToLong(row[0].substring(0, slash));
            int bits = Integer.parseInt(row[0].substring(slash + 1));
            int asn = Integer.parseInt(row[1]);
            if (net >= 0 && bits >= 0 && bits <= 32) {
                list.add(new Prefix(net, bits, asn));
            }
        }
        // 最长前缀优先:221.179.155.0/24 要先于 221.176.0.0/13 命中
        Collections.sort(list, (a, b) -> Integer.compare(b.bits, a.bits));
        return Collections.unmodifiableList(list);
    }

    /** 查一个 IP 的 origin AS;不认识返回 -1 */
    static int asnOf(String ip) {
        long v = ipToLong(ip);
        if (v < 0) {
            return -1;
        }
        for (Prefix p : PREFIXES) {
            if (p.bits == 0) {
                return p.asn;
            }
            long mask = (0xFFFFFFFFL << (32 - p.bits)) & 0xFFFFFFFFL;
            if ((v & mask) == (p.net & mask)) {
                return p.asn;
            }
        }
        return -1;
    }

    static long ipToLong(String ip) {
        if (ip == null) {
            return -1;
        }
        String[] parts = ip.trim().split("\\.");
        if (parts.length != 4) {
            return -1;
        }
        long v = 0;
        for (String part : parts) {
            int octet;
            try {
                octet = Integer.parseInt(part);
            } catch (NumberFormatException e) {
                return -1;
            }
            if (octet < 0 || octet > 255) {
                return -1;
            }
            v = (v << 8) | octet;
        }
        return v;
    }

    /** 只看不写:给总览接口附上四列用(列没加出来时返回空 Map,不影响其它字段) */
    public static Map<Long, Map<String, Object>> loadLineInfo(JdbcTemplate jdbc) {
        Map<Long, Map<String, Object>> out = new LinkedHashMap<>();
        try {
            for (Map<String, Object> row : jdbc.queryForList(
                    "SELECT id, line_ct, line_cu, line_cm, line_ct_via, line_cu_via, line_cm_via, line_checked " +
                            "FROM node")) {
                out.put(((Number) row.get("id")).longValue(), row);
            }
        } catch (Exception e) {
            // via 列还没加出来:退回旧查询,至少卡片上「CN2 / 直连」这些判定还在
            try {
                for (Map<String, Object> row : jdbc.queryForList(
                        "SELECT id, line_ct, line_cu, line_cm, line_checked FROM node")) {
                    out.put(((Number) row.get("id")).longValue(), row);
                }
            } catch (Exception e2) {
                // node 表还没加列 / 查询失败:四列按 null 输出,前端显示「未测」
            }
        }
        return out;
    }
}
