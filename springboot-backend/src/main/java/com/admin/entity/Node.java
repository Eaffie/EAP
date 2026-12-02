package com.admin.entity;

import java.io.Serializable;
import lombok.Data;
import lombok.EqualsAndHashCode;

/**
 * <p>
 * 
 * </p>
 *
 * @since 2025-06-03
 */
@Data
@EqualsAndHashCode(callSuper = true)
public class Node extends BaseEntity {

    private static final long serialVersionUID = 1L;

    private String name;

    private String secret;

    private String ip;

    private String serverIp;

    /**
     * 连接域名(可选)。填了就用它替代 server_ip 生成给车友的节点链接,
     * 这样车友在客户端里看到的是域名而不是车主的真实 IP。
     * 留空则沿用 server_ip。注意:域名只是不直接显示 IP,ping 一下还是查得到,
     * 要做到查不到得走 CDN。
     */
    private String domain;

    /**
     * 该节点上 sing-box 是否在运行(不入库,查询时从节点上报的实时状态填入)。
     * gost 和 sing-box 是两个独立服务:sing-box 挂了 gost 照样在线,
     * 面板不单独标出来的话,表现就是「节点显示在线但所有协议都连不上」。
     * null = 节点还没上报过(老版本节点或刚连上)。
     */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Boolean singboxRunning;

    /**
     * 这台机装没装 sing-box。null = 节点版本较老、没上报过这个字段。
     * 区分它是因为「没装」和「装了没跑」的修法完全不同:前者要重跑安装脚本
     * (国内机常见于下载 GitHub 失败),后者 systemctl enable --now 就行,
     * 而对没装的机器执行后者只会得到 "Unit file does not exist"。
     */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Boolean singboxInstalled;

    /** sing-box 正在下载安装中。刚建完协议的那一两分钟就是这个状态,界面上该显示等待而不是报错 */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Boolean singboxInstalling;

    /** 上次安装失败的原因(节点上报)。有值时直接显示给车主,省得上机器翻 journalctl */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String singboxInstallErr;

    /** 服务器 IPv6 地址(可选,裸地址不带方括号,小写)。为空时节点上报的第一个公网 v6 会自动填入 */
    private String serverIpv6;

    /** 订阅里是否给 IPv6 地址出节点(0/1) */
    private Integer ipv6Sub;

    /** IPv6 双栈(0/1) */
    private Integer ipv6Dual;

    /** 节点上报的公网 IPv6 地址(不入库) */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private java.util.List<String> reportedIpv6;

    /** 节点程序是否支持切换监听地址(上报的 caps 含 listen_switch;不入库) */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Boolean canSwitchListen;

    /**
     * 这台机器当前的线路总数(直连 + 中转 = inbound_line 里 node_id 是它的行数)。
     * 只给卡片上标个数字,不入库。
     */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Integer lineTotal;

    /**
     * 三网线路类型(不入库,查询时从 node 表的 line_* 列填入,见 LineDetectService)。
     * 值:cn2/ctg/163、9929/cug/4837、cmin2/cmi/9808、via_ct/via_cu/via_cm(借道)、red(直连)、err(测失败);
     * null = 还没测过。
     * 放在这里而不是做成实体列:老库还没 ALTER 时也不会让 node 查询直接崩。
     */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCt;

    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCu;

    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCm;

    /** 借道时被借那家的档次代号(cmi/cmin2/9808/cn2…),没借道 = null;卡片上写「借道移动 CMI」用 */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCtVia;

    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCuVia;

    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String lineCmVia;

    /** 上次三网线路检测时间(毫秒);null = 没测过 */
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private Long lineChecked;

    private String version;

    private Integer portSta;

    private Integer portEnd;

    private Integer http;

    private Integer tls;

    private Integer socks;

    /**
     * 地区(手填):两位 ISO 3166-1 alpha-2 国家代码(如 de / us / hk),或 other;空 = 其他档。
     * 只用来给卡片的延迟上色(各地机房到国内三网的正常延迟差好几倍,
     * 用一套绝对阈值会把美国机器全标红);不参与线路、订阅、转发任何逻辑。
     * 阈值按「地区档次(tier)」走,前端 components/node-metrics.tsx 里维护;不做 IP 自动识别。
     */
    private String region;

    /**
     * VPS 到期日 / 月流量额度 / 每月几号重置 / 额度怎么算 / 状态页显示。
     * 原先放在 monitor_node_meta 表,现在跟着转发机走,在「编辑转发机」里填;
     * 启动时由 NodeMetaSchema 从老表自动搬过来(幂等,老数据不丢)。
     */
    // 不写 @JsonFormat 时 Boot 的 ObjectMapper 会把 LocalDate 序列化成 [2027,1,31] 数组,
    // 前端 <input type=date> 直接拿不到 "2027-01-31"
    @com.fasterxml.jackson.annotation.JsonFormat(shape = com.fasterxml.jackson.annotation.JsonFormat.Shape.STRING, pattern = "yyyy-MM-dd")
    private java.time.LocalDate expireDate;

    /** 月流量额度(GB),null = 不限 */
    private Integer quotaGb;

    /** 每月几号重置流量(1-31) */
    private Integer resetDay;

    /** 额度怎么算:both 上下行相加 / out 只算上行 / max 取大的 */
    private String trafficMode;

    /** 是否在公开状态页显示(1/0) */
    private Integer publicShow;

    /** 状态页上显示的名字,空 = 用转发机名 */
    private String publicName;

}
