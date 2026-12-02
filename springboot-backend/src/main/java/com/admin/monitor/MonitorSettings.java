package com.admin.monitor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.Resource;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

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

    /** 这 10 个都是布尔开关,存的是 "1"/"0";前端「显示」tab 与 settings/save 白名单共用 */
    public static final String[] SHOW_KEYS = {
            SHOW_CPU, SHOW_MEM, SHOW_DISK, SHOW_TRAFFIC, SHOW_SPEED,
            SHOW_TOTAL, SHOW_PROBE_DELAY, SHOW_PROBE_LOSS, SHOW_UPTIME, SHOW_LOAD,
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

    public static final String[] CARD_KEYS = {
            CARD_CPU, CARD_MEM, CARD_DISK, CARD_TRAFFIC, CARD_SPEED,
            CARD_TOTAL, CARD_PROBE_DELAY, CARD_PROBE_LOSS, CARD_UPTIME, CARD_LOAD,
    };

    /** settings/save 的布尔开关白名单 = 两套都收 */
    public static final String[] TOGGLE_KEYS = {
            SHOW_CPU, SHOW_MEM, SHOW_DISK, SHOW_TRAFFIC, SHOW_SPEED,
            SHOW_TOTAL, SHOW_PROBE_DELAY, SHOW_PROBE_LOSS, SHOW_UPTIME, SHOW_LOAD,
            CARD_CPU, CARD_MEM, CARD_DISK, CARD_TRAFFIC, CARD_SPEED,
            CARD_TOTAL, CARD_PROBE_DELAY, CARD_PROBE_LOSS, CARD_UPTIME, CARD_LOAD,
    };

    private static final Map<String, String> DEFAULTS;

    static {
        Map<String, String> m = new HashMap<>();
        m.put(OFFLINE_MIN, "3");
        m.put(EXPIRE_DAYS, "3");
        m.put(TRAFFIC_ALERT, "1");
        m.put(STATUS_ENABLED, "0");
        m.put(STATUS_TITLE, "节点状态");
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

    /** Telegram 两项都填了才算开启告警 */
    public boolean telegramReady() {
        Map<String, String> m = all();
        return !m.getOrDefault(TG_TOKEN, "").isBlank() && !m.getOrDefault(TG_CHAT, "").isBlank();
    }
}
