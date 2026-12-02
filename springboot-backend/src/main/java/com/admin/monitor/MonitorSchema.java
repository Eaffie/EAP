package com.admin.monitor;

import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.Resource;

/**
 * 监控(历史曲线 / 延迟 / 告警 / 状态页)用到的表。
 *
 * 只建新表、从不碰已有的表,所以老用户升级后原有功能完全不受影响。
 * 放在启动时建,而不是 gost.sql / temp_migration.sql:
 * gost.sql 只在新装时跑一次,temp_migration.sql 源码版升级根本不跑 ——
 * 只有这里能覆盖所有安装方式。每条都 IF NOT EXISTS、失败只记日志:
 * 建表失败顶多是监控不可用,不能把整个面板拖死。
 */
@Slf4j
@Component
@Order(2)
public class MonitorSchema implements ApplicationRunner {

    @Resource
    private JdbcTemplate jdbc;

    private static final String[] DDL = {
            // gran: 1 = 每分钟一条(留 7 天),60 = 每小时一条(留 90 天)
            // rx/tx: 这个时间段内收/发的字节数(节点报的是开机累计值,这里存的是差值)
            "CREATE TABLE IF NOT EXISTS `monitor_metric` (" +
                    "`node_id` INT NOT NULL, `gran` SMALLINT NOT NULL, `ts` BIGINT NOT NULL COMMENT '时段起点(毫秒)'," +
                    "`cpu_avg` FLOAT NOT NULL DEFAULT 0, `cpu_max` FLOAT NOT NULL DEFAULT 0, `mem_avg` FLOAT NOT NULL DEFAULT 0," +
                    "`rx` BIGINT NOT NULL DEFAULT 0, `tx` BIGINT NOT NULL DEFAULT 0, `samples` INT NOT NULL DEFAULT 0," +
                    "PRIMARY KEY (`node_id`, `gran`, `ts`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='转发机历史指标'",
            "CREATE TABLE IF NOT EXISTS `monitor_probe_target` (" +
                    "`id` INT NOT NULL AUTO_INCREMENT, `name` VARCHAR(64) NOT NULL, `host` VARCHAR(255) NOT NULL," +
                    "`port` INT NOT NULL DEFAULT 80, `enabled` TINYINT NOT NULL DEFAULT 1, `sort` INT NOT NULL DEFAULT 0," +
                    // scope: monitor = 只在监控页显示 / card = 只在转发机页显示 / both = 两边都显示。
                    // 只影响面板上「哪个页面列出它、卡片上多不多这一行」,节点探测不看这个字段
                    "`scope` VARCHAR(16) NOT NULL DEFAULT 'both' COMMENT 'monitor / card / both'," +
                    "PRIMARY KEY (`id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='延迟监测目标'",
            "CREATE TABLE IF NOT EXISTS `monitor_probe` (" +
                    "`node_id` INT NOT NULL, `target_id` INT NOT NULL, `gran` SMALLINT NOT NULL, `ts` BIGINT NOT NULL," +
                    "`avg_ms` FLOAT NULL COMMENT '全丢时为 NULL', `loss` FLOAT NOT NULL DEFAULT 0, `samples` INT NOT NULL DEFAULT 0," +
                    "PRIMARY KEY (`node_id`, `target_id`, `gran`, `ts`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='延迟监测结果'",
            // 单独一张表放转发机的到期日/流量额度,不往 node 表加列:
            // node 表一查就是全量字段,新后端先起、列还没加时会 Unknown column 直接崩
            "CREATE TABLE IF NOT EXISTS `monitor_node_meta` (" +
                    "`node_id` INT NOT NULL, `expire_date` DATE NULL, `quota_gb` INT NULL COMMENT '月流量额度,NULL=不限'," +
                    "`reset_day` TINYINT NOT NULL DEFAULT 1 COMMENT '每月几号重置流量'," +
                    "`traffic_mode` VARCHAR(8) NOT NULL DEFAULT 'both' COMMENT '额度怎么算:both 上下行相加 / out 只算上行 / max 取大的'," +
                    "`public_show` TINYINT NOT NULL DEFAULT 1," +
                    "`public_name` VARCHAR(64) NULL COMMENT '状态页上显示的名字,空=用转发机名'," +
                    "PRIMARY KEY (`node_id`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='转发机到期/额度'",
            // 键值设置。不复用 vite_config:那边 value 只有 200 字符
            "CREATE TABLE IF NOT EXISTS `monitor_setting` (" +
                    "`k` VARCHAR(64) NOT NULL, `v` TEXT NULL, PRIMARY KEY (`k`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='监控设置'",
            // 地区被选的次数:只用来把「编辑转发机」里常用的国家排到下拉前面
            "CREATE TABLE IF NOT EXISTS `region_usage` (" +
                    "`region` VARCHAR(16) NOT NULL, `cnt` INT NOT NULL DEFAULT 0, `updated_time` BIGINT NOT NULL DEFAULT 0," +
                    "PRIMARY KEY (`region`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='地区被选的次数(下拉排序用)'",
            // 三网线路类型检测历史:每次检测都插一行(不管有没有变),曲线弹窗里用来判断「线路哪天变过」。
            // 12 小时一条,一台一年 730 行;保留 1 年,超期由 LineDetectService.purgeHistory 清理。
            // 检测失败也插一行(三列都 NULL),这样能看出「那天没测成」。
            // line_xx_via:借道时被借那家的档次(cmi/cn2/…),老库由 addLineViaColumns() 补。
            "CREATE TABLE IF NOT EXISTS `node_line_history` (" +
                    "`node_id` INT NOT NULL, `ts` BIGINT NOT NULL, `line_ct` VARCHAR(8) NULL," +
                    "`line_cu` VARCHAR(8) NULL, `line_cm` VARCHAR(8) NULL," +
                    "`line_ct_via` VARCHAR(8) NULL, `line_cu_via` VARCHAR(8) NULL, `line_cm_via` VARCHAR(8) NULL," +
                    "PRIMARY KEY (`node_id`, `ts`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='三网线路类型检测历史'",
    };

    /**
     * 1.4.0 起节点会多报 os/cores/load/mem 总量/硬盘/连接数/开机时长(见 go-gost 的 system_stats.go)。
     * 加在 monitor_metric 上而不是 monitor_setting 那种键值表:它跟着每条分钟数据走,
     * 面板读「最新一条」就能拿到这台机器当前的画像,不用再单独维护一张「最新状态」表。
     *
     * 【为什么先查 information_schema 再 ALTER】MySQL 5.7 没有
     * `ADD COLUMN IF NOT EXISTS`(8.0 才有),直接写会在第二次启动时报 1060 并跳过整条 DDL。
     * 查一次、缺了才加,重复启动就不会再动表结构。
     */
    private static final String[][] METRIC_COLUMNS = {
            {"os", "VARCHAR(64) NULL DEFAULT '' COMMENT '系统名,1.3.0 的节点没有这个字段'"},
            {"cores", "SMALLINT NOT NULL DEFAULT 0 COMMENT '逻辑核数'"},
            {"load1", "FLOAT NOT NULL DEFAULT 0 COMMENT '1 分钟平均负载'"},
            {"load5", "FLOAT NOT NULL DEFAULT 0"},
            {"load15", "FLOAT NOT NULL DEFAULT 0"},
            {"mem_used", "BIGINT NOT NULL DEFAULT 0 COMMENT '字节'"},
            {"mem_total", "BIGINT NOT NULL DEFAULT 0 COMMENT '字节'"},
            {"disk_used", "BIGINT NOT NULL DEFAULT 0 COMMENT '字节,\"/\" 分区'"},
            {"disk_total", "BIGINT NOT NULL DEFAULT 0 COMMENT '字节,\"/\" 分区'"},
            {"uptime", "BIGINT NOT NULL DEFAULT 0 COMMENT '开机时长(秒)'"},
            {"tcp_count", "INT NOT NULL DEFAULT 0"},
            {"udp_count", "INT NOT NULL DEFAULT 0"},
    };

    @Override
    public void run(ApplicationArguments args) {
        for (String ddl : DDL) {
            try {
                jdbc.execute(ddl);
            } catch (Exception e) {
                log.warn("监控表创建失败(监控功能不可用,不影响其它功能): {}", e.getMessage());
            }
        }
        addMetricColumns();
        addProbeTargetScope();
        addLineViaColumns();
        seedProbeTargets();
    }

    /**
     * 三网线路历史补「借道明细」三列(老库没有)。缺了也能跑:LineDetectService 写历史时
     * 会退回只存三列,卡片上的判定不受影响 —— 只是曲线弹窗里看不到「借的是哪条线」。
     */
    private void addLineViaColumns() {
        for (String c : new String[]{"line_ct_via", "line_cu_via", "line_cm_via"}) {
            ensureColumn("node_line_history", c, "VARCHAR(8) NULL COMMENT '借道时被借那家的档次'",
                    "历史里只显示「借道XX」,看不到借的是哪条线");
        }
    }

    /** 幂等地给 monitor_metric 补 1.4.0 的新列;单列失败只记日志,不影响启动和别的列 */
    private void addMetricColumns() {
        for (String[] c : METRIC_COLUMNS) {
            ensureColumn("monitor_metric", c[0], c[1], "该字段显示为「—」");
        }
    }

    /**
     * 延迟目标分页面:老库没有 scope 列,这里补上(Mysql 5.7 没有 ADD COLUMN IF NOT EXISTS)。
     * 默认 'both',所以升级上来的 3 条老目标两个页面都能看到 —— 和以前的行为一致。
     */
    private void addProbeTargetScope() {
        boolean ok = ensureColumn("monitor_probe_target", "scope",
                "VARCHAR(16) NOT NULL DEFAULT 'both' COMMENT 'monitor / card / both'", "目标按旧版「两边都显示」");
        if (!ok) {
            return;
        }
        try {
            // 空值/脏值一律当 both:两个页面都能看到,不会凭空丢目标
            jdbc.update("UPDATE monitor_probe_target SET scope = 'both' " +
                    "WHERE scope IS NULL OR scope = '' OR scope NOT IN ('monitor', 'card', 'both')");
        } catch (Exception e) {
            log.warn("修正延迟目标 scope 失败: {}", e.getMessage());
        }
    }

    /** 表里缺这一列才加;返回是否「这次真的加了」 */
    private boolean ensureColumn(String table, String name, String ddl, String symptom) {
        try {
            Integer exists = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM information_schema.COLUMNS " +
                            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
                    Integer.class, table, name);
            if (exists != null && exists > 0) {
                return false;
            }
            jdbc.execute("ALTER TABLE `" + table + "` ADD COLUMN `" + name + "` " + ddl);
            log.info("监控表已加列 {}.{}", table, name);
            return true;
        } catch (Exception e) {
            log.warn("监控表加列 {}.{} 失败({}): {}", table, name, symptom, e.getMessage());
            return false;
        }
    }

    /**
     * 第一次建表时放三个默认目标(国内三网)。只放一次:靠 monitor_setting 记一笔,
     * 车主自己删光了也不会再冒出来。
     * 用的是社区常用的三网测速点(按省份+运营商命名,解析到对应运营商的机房)。
     * 不用运营商官网:国外节点解析官网常被 CDN 分到海外,测出来就不是到国内的延迟;
     * 也不用运营商 DNS 的 53 端口:实测 TCP 53 大多不通。
     */
    private void seedProbeTargets() {
        try {
            Integer done = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM monitor_setting WHERE k = 'probe_seeded'", Integer.class);
            if (done != null && done > 0) {
                return;
            }
            jdbc.update("INSERT INTO monitor_probe_target (name, host, port, enabled, sort) VALUES " +
                    "('上海电信', 'sh-ct-v4.ip.zstaticcdn.com', 80, 1, 1), " +
                    "('北京联通', 'bj-cu-v4.ip.zstaticcdn.com', 80, 1, 2), " +
                    "('广东移动', 'gd-cm-v4.ip.zstaticcdn.com', 80, 1, 3)");
            jdbc.update("INSERT INTO monitor_setting (k, v) VALUES ('probe_seeded', '1')");
        } catch (Exception e) {
            log.warn("写入默认延迟监测目标失败: {}", e.getMessage());
        }
    }
}
