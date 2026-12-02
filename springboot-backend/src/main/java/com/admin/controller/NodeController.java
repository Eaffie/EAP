package com.admin.controller;


import com.admin.common.annotation.RequireRole;
import com.admin.common.aop.LogAnnotation;
import com.admin.common.dto.NodeDto;
import com.admin.common.dto.NodeUpdateDto;
import com.admin.common.lang.R;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

/**
 * <p>
 *  前端控制器
 * </p>
 *
 * @since 2025-06-03
 */
@RestController
@CrossOrigin
@RequestMapping("/api/v1/node")
public class NodeController extends BaseController {

    @LogAnnotation
    @RequireRole
    @PostMapping("/create")
    public R create(@Validated @RequestBody NodeDto nodeDto) {
        return nodeService.createNode(nodeDto);
    }


    @LogAnnotation
    @RequireRole
    @PostMapping("/list")
    public R list() {
        return nodeService.getAllNodes();
    }

    /**
     * 地区下拉的「常用」排序:每个国家被选过几次(只返回 cnt > 0,按次数降序)。
     * 只读、失败返回空数组 —— 前端拿不到就只显示「全部」一组。
     */
    @RequireRole
    @PostMapping("/region-usage")
    public R regionUsage() {
        return R.ok(regionUsage.list());
    }

    @javax.annotation.Resource
    private com.admin.monitor.RegionUsage regionUsage;

    @LogAnnotation
    @RequireRole
    @PostMapping("/update")
    public R update(@Validated @RequestBody NodeUpdateDto nodeUpdateDto) {
        return nodeService.updateNode(nodeUpdateDto);
    }

    @LogAnnotation
    @RequireRole
    @PostMapping("/delete")
    public R delete(@RequestBody Map<String, Object> params) {
        Long id = Long.valueOf(params.get("id").toString());
        return nodeService.deleteNode(id);
    }

    @LogAnnotation
    @RequireRole
    @PostMapping("/install")
    public R getInstallCommand(@RequestBody Map<String, Object> params) {
        Long id = Long.valueOf(params.get("id").toString());
        return nodeService.getInstallCommand(id);
    }

    @javax.annotation.Resource
    private com.admin.service.impl.NodeIpv6Switch nodeIpv6Switch;

    /** 开 IPv6 双栈:自动隧道上的转发监听切到 :端口(双栈),全部成功才保存 */
    @LogAnnotation
    @RequireRole
    @PostMapping("/enable-ipv6")
    public R enableIpv6(@RequestBody Map<String, Object> params) {
        Object id = params == null ? null : params.get("nodeId");
        return id == null ? R.err("缺少节点") : nodeIpv6Switch.enable(Long.valueOf(id.toString()));
    }

    /** 关 IPv6 双栈:切回 0.0.0.0:端口 */
    @LogAnnotation
    @RequireRole
    @PostMapping("/disable-ipv6")
    public R disableIpv6(@RequestBody Map<String, Object> params) {
        Object id = params == null ? null : params.get("nodeId");
        return id == null ? R.err("缺少节点") : nodeIpv6Switch.disable(Long.valueOf(id.toString()));
    }

    @javax.annotation.Resource
    private com.admin.service.impl.NodePurgeService nodePurgeService;

    @javax.annotation.Resource
    private com.admin.service.impl.NodeAgentService nodeAgentService;

    /**
     * 「停服」三个档位(前端「停服」弹窗的三选一):
     *   mode=stop 停止服务(保留全部数据,随时可恢复)—— 端口全关、协议全停,数据库一行不动
     *   mode=node 清空本机(面板里线路保留)—— 再把机器上的 /etc/gost 整个删掉
     *   mode=all  清空本机和面板全部数据(不可恢复)—— 再把面板里这台机器的线路/分配/转发/隧道删掉
     * 三个档位都要求节点在线;节点端不认识清空命令的(1.2.7)只允许 stop。
     */
    @LogAnnotation
    @RequireRole
    @PostMapping("/stop")
    public R stop(@RequestBody Map<String, Object> params) {
        Object id = params == null ? null : params.get("nodeId");
        if (id == null) {
            return R.err("缺少节点");
        }
        Object mode = params.get("mode");
        return nodePurgeService.stop(Long.valueOf(id.toString()), mode == null ? null : mode.toString());
    }

    /**
     * 老接口保留:改造前的「清空」= 现在的 mode=all。
     * 前端已经改成 /stop,但车主浏览器里可能还缓存着旧页面,别让它直接 404。
     */
    @LogAnnotation
    @RequireRole
    @PostMapping("/purge")
    public R purge(@RequestBody Map<String, Object> params) {
        Object id = params == null ? null : params.get("nodeId");
        return id == null ? R.err("缺少节点") : nodePurgeService.purge(Long.valueOf(id.toString()));
    }

    /**
     * 节点自更新:让机器自己去 release 下载新二进制、校验、替换,3 秒后重启。
     * 要求节点在线,且节点端 >= 1.3.0(1.2.7 不认识这条命令,得先用安装命令重装一次)。
     */
    @LogAnnotation
    @RequireRole
    @PostMapping("/update-self")
    public R updateSelf(@RequestBody Map<String, Object> params) {
        Object id = params == null ? null : params.get("nodeId");
        return id == null ? R.err("缺少节点") : nodeAgentService.updateSelf(Long.valueOf(id.toString()));
    }

    /**
     * 面板认为的「节点端最新版本」:卡片上的版本号靠它决定灰 / 橙色 ↑。
     * 只读接口,不碰任何数据。最新版本取不到时会回 BUILTIN(代码里写死的那个)。
     */
    @LogAnnotation
    @RequireRole
    @PostMapping("/agent-version")
    public R agentVersion() {
        java.util.Map<String, Object> data = new java.util.HashMap<>();
        data.put("latest", com.admin.common.task.GostVersionService.latest());
        data.put("source", com.admin.common.task.GostVersionService.source());
        data.put("min", com.admin.service.impl.NodeAgentService.MIN_AGENT_VERSION);
        return R.ok(data);
    }

}
