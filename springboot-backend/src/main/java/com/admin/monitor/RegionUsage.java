package com.admin.monitor;

import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.annotation.Resource;
import java.util.List;
import java.util.Map;

/**
 * 地区被选的次数(region_usage 表),只为了「编辑转发机」里的地区下拉把常用的排前面。
 *
 * 【什么时候 +1】保存转发机时 region 相对保存前真的变了(含从空设成某国、从某国改成另一国)。
 * 反复保存但地区没动 → 不加,否则点几次保存就把权重刷歪了。
 * 表建在 MonitorSchema(启动时幂等建表);这里只读写,失败一律吞掉 —— 排序用,不能影响保存转发机。
 *
 * 【为什么不列国家白名单】国家会继续加(119 个只是这次的量),后端只认格式:
 * 两位 ISO 3166-1 alpha-2 小写代码,或 other。前端下拉里挂不上 tier 的代码按 other 配色。
 */
@Slf4j
@Component
public class RegionUsage {

    /** 合法地区:两位国家代码(如 de),或 other;eu 是旧值,读的时候前端按 other 显示,这里兼容接受 */
    public static boolean isValid(String region) {
        if (region == null) {
            return false;
        }
        String r = region.trim().toLowerCase();
        return r.equals("other") || r.equals("eu") || r.matches("[a-z]{2}");
    }

    @Resource
    private JdbcTemplate jdbc;

    /** 某个地区被选中一次;region 为空或格式不对直接忽略 */
    public void bump(String region) {
        if (!isValid(region)) {
            return;
        }
        try {
            jdbc.update("INSERT INTO region_usage (region, cnt, updated_time) VALUES (?, 1, ?) " +
                            "ON DUPLICATE KEY UPDATE cnt = cnt + 1, updated_time = VALUES(updated_time)",
                    region, System.currentTimeMillis());
        } catch (Exception e) {
            log.warn("记录地区使用次数失败(只影响下拉排序): {}", e.getMessage());
        }
    }

    /** 只返回 cnt > 0 的,按次数从多到少、同次数按代码字典序 */
    public List<Map<String, Object>> list() {
        try {
            return jdbc.queryForList(
                    "SELECT region, cnt FROM region_usage WHERE cnt > 0 ORDER BY cnt DESC, region ASC");
        } catch (Exception e) {
            // 表还没建出来(第一次启动时 MonitorSchema 失败):下拉退化成「全部」一组
            return List.of();
        }
    }
}
