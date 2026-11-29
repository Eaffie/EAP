package com.admin.common.task;

import com.alibaba.fastjson.JSON;
import com.alibaba.fastjson.JSONArray;
import com.alibaba.fastjson.JSONObject;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import javax.annotation.PostConstruct;
import javax.annotation.Resource;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 「节点端最新版本是多少」的唯一来源(卡片上那个可点的版本号靠它判断要不要提示升级)。
 *
 * 【为什么要单独管】面板得知道「机器上的 1.2.7 是不是最新的」才能决定版本号是灰的还是要提示升级。
 * 面板自己的镜像 tag 固定是 :latest、节点二进制也没在文件里写版本号,所以只能靠约定:
 *   1) GitHub release 里有 gost-vX.Y.Z 标签时,取最高的那个(以后发版推这种 tag 就自动生效);
 *   2) 读不到(国内机连不上 GitHub 是常态)→ 用 vite_config.gost_latest_version(上次读到的值);
 *   3) 连这个都没有 → 用代码里的 BUILTIN(和 go-gost/main.go 的 agentVersion 一起改)。
 * 全都没结果时也不会瞎提示:最新版本取不到就不显示升级按钮(见 NodeController#agentVersion)。
 *
 * 查 GitHub 只在启动后和每 6 小时一次,失败只记 debug —— 不能让「检查版本」把页面拖慢。
 */
@Slf4j
@Component
public class GostVersionService {

    /** vite_config 里缓存最新节点端版本的那一行 */
    public static final String KEY = "gost_latest_version";

    /**
     * 兜底版本:GitHub 读不到、库里也没缓存时用它。
     * 【发版时要跟着 go-gost/main.go 里的 agentVersion 一起改】改这里 + 推 main,面板就知道有新版了。
     */
    public static final String BUILTIN = "1.3.0";

    private static final String RELEASES_API = "https://api.github.com/repos/Eaffie/EAP/releases?per_page=30";

    /** GitHub 未认证接口每小时每 IP 只有 60 次,而且国内机大概率连不上,读一次缓存 6 小时 */
    private static final long TTL_MS = 6 * 60 * 60 * 1000L;

    /** 从 release 标签里认版本号:gost-v1.3.0 / gost-1.3.0 / gost_v1.3.0 都认 */
    private static final java.util.regex.Pattern GOST_TAG =
            java.util.regex.Pattern.compile("^gost[-_]?v?(\\d+(?:\\.\\d+)*)$", java.util.regex.Pattern.CASE_INSENSITIVE);

    private static GostVersionService INSTANCE;

    @Resource
    private JdbcTemplate jdbc;

    /** GitHub 读到的版本(读不到就是 null) */
    private volatile String githubVersion;
    private volatile long githubFetchedAt;
    /** 库里缓存的值 */
    private volatile String configVersion;

    @PostConstruct
    void init() {
        INSTANCE = this;
        try {
            configVersion = readConfig();
        } catch (Exception e) {
            log.debug("读取 {} 失败: {}", KEY, e.getMessage());
        }
    }

    /**
     * 最新节点端版本;永远返回一个能用的值(最差是 BUILTIN)。
     *
     * 【为什么取三者的最大值,而不是「GitHub > 库 > 代码」这样排优先级】
     * 库里那一行只是 GitHub 读回来的缓存。要是让它压过代码里的 BUILTIN,下次发版
     * (main.go 和这里的 BUILTIN 一起改成 1.4.0)而库里还留着 1.3.0,面板就会一直认为
     * 「最新是 1.3.0」,所有 1.3.0 的机器都不显示升级按钮 —— 功能看着好好的,其实已经瞎了。
     * 取最大值:代码知道 1.4.0 就一定是 1.4.0,GitHub 有更新的 tag 就用 tag,都不可能倒退。
     */
    public static String latest() {
        GostVersionService s = INSTANCE;
        if (s == null) {
            return BUILTIN;
        }
        String best = BUILTIN;
        String github = s.freshGithubVersion();
        if (github != null && compare(github, best) > 0) {
            best = github;
        }
        String cfg = s.configVersion == null ? null : s.configVersion.trim();
        if (cfg != null && !cfg.isEmpty() && compare(cfg, best) > 0) {
            best = cfg;
        }
        return best;
    }

    /** 这个值是从哪来的:github / config / builtin(只用于排查和展示) */
    public static String source() {
        GostVersionService s = INSTANCE;
        if (s == null) {
            return "builtin";
        }
        String best = latest();
        if (s.freshGithubVersion() != null && best.equals(s.freshGithubVersion())) {
            return "github";
        }
        String cfg = s.configVersion == null ? null : s.configVersion.trim();
        if (cfg != null && !cfg.isEmpty() && best.equals(cfg)) {
            return "config";
        }
        return "builtin";
    }

    /** GitHub 的版本只在 6 小时缓存窗口内算数 */
    private String freshGithubVersion() {
        if (githubVersion != null && System.currentTimeMillis() - githubFetchedAt < TTL_MS) {
            return githubVersion;
        }
        return null;
    }

    /** 启动后 20 秒读一次(不挡启动),之后每 6 小时一次 */
    @Scheduled(fixedDelay = TTL_MS, initialDelay = 20_000)
    public void refresh() {
        try {
            String v = fetchFromGithub();
            if (v == null) {
                // 没读到(网络不通 / 还没有 gost-v* 的 release):保留上次的值和库里的缓存
                githubFetchedAt = System.currentTimeMillis();
                return;
            }
            githubVersion = v;
            githubFetchedAt = System.currentTimeMillis();
            if (!v.equals(configVersion)) {
                saveConfig(v);
                configVersion = v;
                log.info("节点端最新版本更新为 {} (来自 GitHub release)", v);
            }
        } catch (Exception e) {
            githubFetchedAt = System.currentTimeMillis();
            log.debug("检查节点端最新版本失败: {}", e.getMessage());
        }
    }

    /** 拉 release 列表,取最高的 gost-vX.Y.Z;没有这种标签返回 null */
    String fetchFromGithub() {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(RELEASES_API).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "EAP-Panel");
            if (conn.getResponseCode() != 200) {
                throw new RuntimeException("HTTP " + conn.getResponseCode());
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
            JSONArray releases = JSON.parseArray(sb.toString());
            if (releases == null) {
                return null;
            }
            String best = null;
            for (int i = 0; i < releases.size(); i++) {
                JSONObject rel = releases.getJSONObject(i);
                if (rel == null || rel.getBooleanValue("draft")) {
                    continue;
                }
                String tag = rel.getString("tag_name");
                if (tag == null) {
                    continue;
                }
                java.util.regex.Matcher m = GOST_TAG.matcher(tag.trim());
                if (!m.matches()) {
                    continue;
                }
                String ver = m.group(1);
                if (best == null || compare(ver, best) > 0) {
                    best = ver;
                }
            }
            return best;
        } catch (Exception e) {
            throw new RuntimeException(e.getMessage(), e);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    // ==================== 版本比较(和 PanelAddrSync / ProbeService 一个口径) ====================

    /** 按 . 分段比大小,非数字字符丢掉;a>b 返回正数 */
    public static int compare(String a, String b) {
        String[] x = clean(a).split("\\.");
        String[] y = clean(b).split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length && !x[i].isEmpty() ? safeInt(x[i]) : 0;
            int q = i < y.length && !y[i].isEmpty() ? safeInt(y[i]) : 0;
            if (p != q) {
                return Integer.compare(p, q);
            }
        }
        return 0;
    }

    /** a 是不是比 b 旧(前端「橙色 ↑」的条件就是它) */
    public static boolean isOlder(String a, String b) {
        if (a == null || a.trim().isEmpty() || b == null || b.trim().isEmpty()) {
            return false;
        }
        return compare(a, b) < 0;
    }

    private static String clean(String v) {
        return v == null ? "" : v.replaceAll("[^0-9.]", "");
    }

    private static int safeInt(String s) {
        try {
            return Integer.parseInt(s);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    // ==================== vite_config 缓存 ====================

    private String readConfig() {
        List<String> rows = jdbc.queryForList(
                "SELECT `value` FROM `vite_config` WHERE `name` = ? ORDER BY `id` LIMIT 1", String.class, KEY);
        if (rows == null || rows.isEmpty()) {
            return null;
        }
        return rows.get(0);
    }

    private void saveConfig(String version) {
        try {
            Integer n = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM `vite_config` WHERE `name` = ?", Integer.class, KEY);
            long now = System.currentTimeMillis();
            if (n != null && n > 0) {
                jdbc.update("UPDATE `vite_config` SET `value` = ?, `time` = ? WHERE `name` = ?", version, now, KEY);
            } else {
                jdbc.update("INSERT INTO `vite_config` (`name`, `value`, `time`) VALUES (?, ?, ?)", KEY, version, now);
            }
        } catch (Exception e) {
            log.debug("写入 {} 失败: {}", KEY, e.getMessage());
        }
    }
}
