import { useEffect, useState } from "react";
import { Card, CardBody } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Spinner } from "@heroui/spinner";
import Network from "@/api/network";
import { NodeStats, NodeTitle, NodeSubLine } from "@/components/node-metrics";

/**
 * 公开状态页:不用登录。面板里没打开时只显示一句「未开启」,不泄露任何东西。
 *
 * 视觉和「转发机」卡片同一套(NodeTitle / NodeSubLine / NodeStats),配色也按地区阈值。
 * 【隐私约定不变】不显示 IP、到期日、流量额度 —— 后端 publicOnly 根本不给这几个字段,
 * 这里也不渲染;副行只画系统图标和运行时长。
 */
const STATUS_SETTINGS: Record<string, string> = {
  show_cpu: "1",
  show_mem: "1",
  show_disk: "1",
  // 额度条要 cycleUsed / quotaGb,公开接口不给(额度是隐私),这里固定关掉
  show_traffic: "0",
  show_speed: "1",
  show_total: "1",
  show_probe_delay: "1",
  show_probe_loss: "1",
  show_uptime: "1",
  // 负载只给管理员看,公开页不显示
  show_load: "0",
};

export default function StatusPage() {
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      Network.get("/open_api/status")
        .then((r: any) => { if (!alive) return; if (r.code === 0) { setData(r.data); setFailed(false); } else setFailed(true); })
        .catch(() => alive && setFailed(true));
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  useEffect(() => {
    if (data?.title) document.title = data.title;
  }, [data?.title]);

  if (!data && !failed) return <div className="min-h-screen flex items-center justify-center"><Spinner /></div>;
  if (failed && !data) return <div className="min-h-screen flex items-center justify-center text-default-500 text-sm">暂时打不开,稍后再试</div>;
  if (!data.enabled) return <div className="min-h-screen flex items-center justify-center text-default-500 text-sm">状态页未开启</div>;

  const nodes: any[] = data.nodes || [];
  const online = nodes.filter((n) => n.online).length;

  return (
    <div className="min-h-screen px-4 py-8 max-w-6xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold">{data.title}</h1>
        <p className="text-sm text-default-500 mt-1">
          {online} / {nodes.length} 在线 · 每 30 秒自动刷新 · 更新于 {new Date(data.updatedAt).toLocaleTimeString()}
        </p>
      </div>
      {/* 卡片固定 22rem 宽:够宽时一排多张、不够时自动换行,同一行一样高 */}
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(22rem, 100%), 22rem))" }}
      >
        {nodes.map((n) => {
          // 三网:状态页属于监控侧,只显示 monitor / both 的目标
          const shown = {
            ...n,
            probes: (n.probes || []).filter((pb: any) => pb.scope !== "card"),
          };
          return (
            <Card key={n.id} className="h-full w-[22rem] border border-divider">
              <CardBody className="flex h-full flex-col gap-2.5 px-3 py-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <NodeTitle name={n.name} region={n.region} online={n.online} />
                  <Chip size="sm" variant="flat" color={n.online ? "success" : "danger"} className="shrink-0">
                    {n.online ? "在线" : "离线"}
                  </Chip>
                </div>

                {/* 副行:不传 ip —— 公开页不显示 IP,只留系统图标和运行时长 */}
                <NodeSubLine
                  os={n.os}
                  uptime={n.uptime}
                  settings={STATUS_SETTINGS}
                  mode="status"
                />

                {n.online ? (
                  <NodeStats m={shown} settings={STATUS_SETTINGS} mode="status" />
                ) : (
                  <div className="text-[10px] text-default-400">离线中,暂停采集</div>
                )}
              </CardBody>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
