package com.admin.monitor;

import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.Resource;

/**
 * 把「到期 / 额度 / 地区」并进 node 表,并在启动时把 monitor_node_meta 里的老数据搬过来。
 *
 * 为什么搬:这 6 项以前只在监控页的「到期 / 额度」弹窗里填、存在 monitor_node_meta;
 * 现在要在「编辑转发机」里填,和转发机本身一起保存,跟着 node 走最直接。
 *
 * 【老数据不能丢】monitor_node_meta 表既不删也不改,搬完只记一个 monitor_setting 标记,
 * 重复启动不会再搬第二次;万一某次 ALTER 失败,标记不写,下次启动继续搬。
 * 【为什么查 information_schema 再 ALTER】MySQL 5.7 没有 ADD COLUMN IF NOT EXISTS。
 * 【@Order(3)】建表在 MonitorSchema(@Order 2)之后 —— 要先保证 monitor_setting / monitor_node_meta 存在。
 */
@Slf4j
@Component
@Order(3)
public class NodeMetaSchema implements ApplicationRunner {

    private static final String MIGRATED_KEY = "node_meta_migrated";

    /** 只加列,不动已有列;每列单独 try,一列失败不影响其它列 */
    private static final String[][] NODE_COLUMNS = {
            {"region", "VARCHAR(16) NULL COMMENT '地区:两位国家代码(如 de),空=其他档(只影响监控配色)'"},
            {"expire_date", "DATE NULL COMMENT 'VPS 到期日(原 monitor_node_meta)'"},
            {"quota_gb", "INT NULL COMMENT '月流量额度 GB,NULL=不限(原 monitor_node_meta)'"},
            {"reset_day", "TINYINT NOT NULL DEFAULT 1 COMMENT '每月几号重置流量'"},
            {"traffic_mode", "VARCHAR(8) NOT NULL DEFAULT 'both' COMMENT 'both/out/max'"},
            {"public_show", "TINYINT NOT NULL DEFAULT 1 COMMENT '是否在公开状态页显示'"},
            {"public_name", "VARCHAR(64) NULL COMMENT '状态页显示名,空=用转发机名'"},
            // 三网线路类型检测(见 LineDetectService):家宽/机房回程经过哪些运营商 AS。
            // 值:cn2/ctg/163、9929/cug/4837、cmin2/cmi/9808、via_ct/via_cu/via_cm(借道)、red(直连)、err(测失败);
            // NULL = 还没测过。
            // line_xx_via:借道时被借那家的档次代号(cn2/cmi/…) —— 卡片上要写清「借道移动 CMI」而不只是「借道移动」。
            // line_checked 单独记时间(毫秒),不和 node.updated_time 混:避免频繁重测,也方便 hover 显示。
            {"line_ct", "VARCHAR(8) NULL COMMENT '电信线路:cn2/ctg/163/via_cu/via_cm/red/err,NULL=未测'"},
            {"line_cu", "VARCHAR(8) NULL COMMENT '联通线路:9929/cug/4837/via_ct/via_cm/red/err,NULL=未测'"},
            {"line_cm", "VARCHAR(8) NULL COMMENT '移动线路:cmin2/cmi/9808/via_ct/via_cu/red/err,NULL=未测'"},
            {"line_ct_via", "VARCHAR(8) NULL COMMENT '电信借道时被借的档次(cmi/cmin2/9808...),没借道=NULL'"},
            {"line_cu_via", "VARCHAR(8) NULL COMMENT '联通借道时被借的档次,没借道=NULL'"},
            {"line_cm_via", "VARCHAR(8) NULL COMMENT '移动借道时被借的档次,没借道=NULL'"},
            {"line_checked", "BIGINT NULL COMMENT '三网线路上次检测时间(毫秒)'"},
    };

    @Resource
    private JdbcTemplate jdbc;

    @Override
    public void run(ApplicationArguments args) {
        boolean ok = addNodeColumns();
        widenRegionColumn();
        if (ok) {
            migrateFromMonitorMeta();
        }
    }

    /**
     * 老库的 node.region 是 VARCHAR(8),这次扩到 VARCHAR(16):国家代码再长也只是 two-letter,
     * 但留足余量,以后想存 "us-west" 这种也不截断。只在当前长度 < 16 时 ALTER,幂等。
     */
    private void widenRegionColumn() {
        try {
            Integer len = jdbc.queryForObject(
                    "SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS " +
                            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'node' AND COLUMN_NAME = 'region'",
                    Integer.class);
            if (len != null && len < 16) {
                jdbc.execute("ALTER TABLE `node` MODIFY COLUMN `region` VARCHAR(16) NULL " +
                        "COMMENT '地区:两位国家代码(如 de),空=其他档(只影响监控配色)'");
                log.info("node.region 已从 VARCHAR({}) 扩到 VARCHAR(16)", len);
            }
        } catch (Exception e) {
            log.warn("扩大 node.region 长度失败(2 位国家代码仍然放得下,不影响使用): {}", e.getMessage());
        }
    }

    private boolean addNodeColumns() {
        boolean all = true;
        for (String[] c : NODE_COLUMNS) {
            String name = c[0];
            try {
                Integer exists = jdbc.queryForObject(
                        "SELECT COUNT(*) FROM information_schema.COLUMNS " +
                                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'node' AND COLUMN_NAME = ?",
                        Integer.class, name);
                if (exists != null && exists > 0) {
                    continue;
                }
                jdbc.execute("ALTER TABLE `node` ADD COLUMN `" + name + "` " + c[1]);
                log.info("转发机表已加列 node.{}", name);
            } catch (Exception e) {
                all = false;
                log.error("转发机表加列 node.{} 失败: {}", name, e.getMessage());
            }
        }
        return all;
    }

    /** 老监控表里手动填过的到期/额度只搬一次;老表保留,可回滚 */
    private void migrateFromMonitorMeta() {
        try {
            Integer done = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM monitor_setting WHERE k = ?", Integer.class, MIGRATED_KEY);
            if (done != null && done > 0) {
                return;
            }
            Integer table = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.TABLES " +
                            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'monitor_node_meta'",
                    Integer.class);
            if (table == null || table == 0) {
                return;
            }
            int n = jdbc.update(
                    "UPDATE node n JOIN monitor_node_meta m ON m.node_id = n.id SET " +
                            "n.expire_date = m.expire_date, n.quota_gb = m.quota_gb, n.reset_day = m.reset_day, " +
                            "n.traffic_mode = m.traffic_mode, n.public_show = m.public_show, n.public_name = m.public_name");
            jdbc.update("INSERT INTO monitor_setting (k, v) VALUES (?, '1') " +
                    "ON DUPLICATE KEY UPDATE v = VALUES(v)", MIGRATED_KEY);
            log.info("已把 monitor_node_meta 的到期/额度搬到 node 表: {} 台", n);
        } catch (Exception e) {
            log.warn("搬移到期/额度失败(监控页数据仍保留在原表,下次启动会重试): {}", e.getMessage());
        }
    }
}
