package com.admin.monitor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.PostConstruct;
import javax.annotation.Resource;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** monitor_setting 表的读写。没配过的项一律返回默认值 —— 默认就是「全关」 */
@Component
public class MonitorSettings {

    public static final String TG_TOKEN = "tg_token";
    public static final String TG_CHAT = "tg_chat";
    /** 掉线多少分钟才报,0 = 不报 */
    public static final String OFFLINE_MIN = "alert_offline_min";
    /** 到期前几天开始每天提醒,0 = 不报 */
    public static final String EXPIRE_DAYS = "alert_expire_days";
    /** 流量额度用到 80% / 100% 时提醒,1 = 开 */
    public static final String TRAFFIC_ALERT = "alert_traffic";
    public static final String STATUS_ENABLED = "status_enabled";
    public static final String STATUS_TITLE = "status_title";
    /** 公开状态页的访问路径(只存后缀,不带 /),默认 status */
    public static final String STATUS_PATH = "status_path";
    public static final String DEFAULT_STATUS_PATH = "status";

    /**
     * 这些后缀已经被现有页面/接口占用,不允许用户新设成它们。
     * status 是默认值,单独放行(用户可以把路径改走,但 status 永远能访问)。
     */
    private static final Set<String> RESERVED_STATUS_PATHS = new HashSet<>(Arrays.asList(
            "api", "admin", "flow", "dashboard", "forward", "inbound", "relay-landing", "relay", "landing",
            "guide", "my-sub", "tunnel", "node", "user", "profile", "limit", "config", "dns", "settings",
            "monitor", "status", "login", "change-password", "assets", "static", "favicon.ico",
            "index.html", "robots.txt"));

    /**
     * 卡片上显示哪些模块(监控页「显示」tab 勾选,默认全开)。
     * 关掉哪一项,监控页总览卡片不渲染对应的块(不留空白)。
     */
    public static final String SHOW_CPU = "show_cpu";
    public static final String SHOW_MEM = "show_mem";
    public static final String SHOW_DISK = "show_disk";
    public static final String SHOW_TRAFFIC = "show_traffic";
    public static final String SHOW_SPEED = "show_speed";
    public static final String SHOW_TOTAL = "show_total";
    public static final String SHOW_PROBE_DELAY = "show_probe_delay";
    public static final String SHOW_PROBE_LOSS = "show_probe_loss";
    public static final String SHOW_UPTIME = "show_uptime";
    public static final String SHOW_LOAD = "show_load";
    /** 三网线路类型那一行(卡片底部,默认开) */
    public static final String SHOW_LINE = "show_line";

    /** 这 11 个都是布尔开关,存的是 "1"/"0";前端「显示」tab 与 settings/save 白名单共用 */
    public static final String[] SHOW_KEYS = {
            SHOW_CPU, SHOW_MEM, SHOW_DISK, SHOW_TRAFFIC, SHOW_SPEED,
            SHOW_TOTAL, SHOW_PROBE_DELAY, SHOW_PROBE_LOSS, SHOW_UPTIME, SHOW_LOAD, SHOW_LINE,
    };

    /**
     * 转发机页自己的显示开关(card_ 前缀,和监控页的 show_* 完全独立)。
     * 两页各存一套:监控页关掉 CPU 不影响转发机卡片,反之亦然。
     */
    public static final String CARD_CPU = "card_cpu";
    public static final String CARD_MEM = "card_mem";
    public static final String CARD_DISK = "card_disk";
    public static final String CARD_TRAFFIC = "card_traffic";
    public static final String CARD_SPEED = "card_speed";
    public static final String CARD_TOTAL = "card_total";
    public static final String CARD_PROBE_DELAY = "card_probe_delay";
    public static final String CARD_PROBE_LOSS = "card_probe_loss";
    public static final String CARD_UPTIME = "card_uptime";
    public static final String CARD_LOAD = "card_load";
    /** 三网线路类型那一行(转发机卡片底部,默认开) */
    public static final String CARD_LINE = "card_line";

    public static final String[] CARD_KEYS = {
            CARD_CPU, CARD_MEM, CARD_DISK, CARD_TRAFFIC, CARD_SPEED,
            CARD_TOTAL, CARD_PROBE_DELAY, CARD_PROBE_LOSS, CARD_UPTIME, CARD_LOAD, CARD_LINE,
    };

    /** settings/save 的布尔开关白名单 = 两套都收 */
    public static final String[] TOGGLE_KEYS = {
            SHOW_CPU, SHOW_MEM, SHOW_DISK, SHOW_TRAFFIC, SHOW_SPEED,
            SHOW_TOTAL, SHOW_PROBE_DELAY, SHOW_PROBE_LOSS, SHOW_UPTIME, SHOW_LOAD, SHOW_LINE,
            CARD_CPU, CARD_MEM, CARD_DISK, CARD_TRAFFIC, CARD_SPEED,
            CARD_TOTAL, CARD_PROBE_DELAY, CARD_PROBE_LOSS, CARD_UPTIME, CARD_LOAD, CARD_LINE,
    };

    private static final Map<String, String> DEFAULTS;

    static {
        Map<String, String> m = new HashMap<>();
        m.put(OFFLINE_MIN, "3");
        m.put(EXPIRE_DAYS, "3");
        m.put(TRAFFIC_ALERT, "1");
        m.put(STATUS_ENABLED, "0");
        m.put(STATUS_TITLE, "节点状态");
        m.put(STATUS_PATH, DEFAULT_STATUS_PATH);
        // 显示开关默认全开:升级上来的老用户看到的还是原来的卡片,不会被突然藏掉模块
        for (String k : SHOW_KEYS) {
            m.put(k, "1");
        }
        DEFAULTS = java.util.Collections.unmodifiableMap(m);
    }

    @Resource
    private JdbcTemplate jdbc;

    public Map<String, String> all() {
        Map<String, String> m = new HashMap<>(DEFAULTS);
        try {
            List<Map<String, Object>> rows = jdbc.queryForList("SELECT k, v FROM monitor_setting");
            for (Map<String, Object> r : rows) {
                m.put(String.valueOf(r.get("k")), r.get("v") == null ? "" : r.get("v").toString());
            }
        } catch (Exception ignored) {
            // 表还没建出来:按默认值(全关)处理
        }
        return m;
    }

    public String get(String k) {
        return all().getOrDefault(k, "");
    }

    public int getInt(String k) {
        try {
            return Integer.parseInt(get(k).trim());
        } catch (Exception e) {
            return 0;
        }
    }

    public void set(String k, String v) {
        jdbc.update("INSERT INTO monitor_setting (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", k, v);
    }

    /**
     * 启动时把 status_path 的默认值落库(幂等:行已存在且非空就什么都不改)。
     * 读的时候 DEFAULTS 已经兜底,所以即使这里失败(表还没建好)也不影响启动和读取。
     */
    @PostConstruct
    void ensureStatusPathRow() {
        try {
            jdbc.update("INSERT INTO monitor_setting (k, v) VALUES (?, ?) "
                            + "ON DUPLICATE KEY UPDATE v = IF(v IS NULL OR v = '', VALUES(v), v)",
                    STATUS_PATH, DEFAULT_STATUS_PATH);
        } catch (Exception ignored) {
            // 表还没建出来:照旧按默认值处理
        }
    }

    /** 去掉首尾空格并转小写 —— 前端输入也按这个口径处理 */
    public static String normalizeStatusPath(String raw) {
        return raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
    }

    /** 校验保存时提交的原值:只 trim,不替你改大小写 —— 大写要明确拒绝并说明原因 */
    public static String checkStatusPath(String raw) {
        String p = raw == null ? "" : raw.trim();
        if (p.isEmpty()) {
            return "访问路径不能为空";
        }
        if (p.length() > 32) {
            return "访问路径只能是 1~32 位";
        }
        if (!p.matches("^[a-z0-9_-]+$")) {
            return "只能用 小写字母、数字、- 和 _";
        }
        if (p.startsWith("-") || p.startsWith("_") || p.endsWith("-") || p.endsWith("_")) {
            return "不能以 - 或 _ 开头或结尾";
        }
        // status 是默认值,始终允许;/status 永远兼容,只是配置成别的路径时会自动跳过去
        if (!DEFAULT_STATUS_PATH.equals(p) && RESERVED_STATUS_PATHS.contains(p)) {
            return "这个路径被系统占用了,换一个";
        }
        return null;
    }

    /** 当前生效的状态页路径;库里存了非法值(手改/老数据)时回退默认,别让公开页打不开 */
    public String statusPath() {
        String p = normalizeStatusPath(get(STATUS_PATH));
        return checkStatusPath(p) == null ? p : DEFAULT_STATUS_PATH;
    }

    /** Telegram 两项都填了才算开启告警 */
    public boolean telegramReady() {
        Map<String, String> m = all();
        return !m.getOrDefault(TG_TOKEN, "").isBlank() && !m.getOrDefault(TG_CHAT, "").isBlank();
    }
}
