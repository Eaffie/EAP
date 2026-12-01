import { useEffect, useState, useCallback } from "react";
import { Card, CardBody } from "@heroui/card";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Switch } from "@heroui/switch";
import { Spinner } from "@heroui/spinner";
import { Select, SelectItem } from "@heroui/select";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import toast from "react-hot-toast";
import NodeMonitorModal from "@/components/node-monitor";
import { copyTextToClipboard } from "@/utils/clipboard";
import {
  getMonitorOverview, getMonitorSettings, saveMonitorSettings, testMonitorTelegram,
  saveNodeMeta, getProbeTargets, saveProbeTarget, deleteProbeTarget,
} from "@/api";

// 监控:总览 / 告警 / 延迟目标 / 公开状态页
type Tab = "overview" | "alert" | "targets" | "status";
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "总览" },
  { key: "alert", label: "告警" },
  { key: "targets", label: "延迟目标" },
  { key: "status", label: "状态页" },
];

export const fmtBytes = (v?: number | null) => {
  if (v == null) return "-";
  if (!v) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 2 : n < 100 && i > 0 ? 1 : 0)} ${u[i]}`;
};

export const latencyColor = (avg: number | null, loss: number) =>
  avg == null || loss >= 50 ? "danger" : loss > 0 || avg > 200 ? "warning" : "success";

/** 到期还剩多少天;没填到期日返回 null */
const daysLeft = (date?: string | null) => {
  if (!date) return null;
  const d = new Date(date + "T00:00:00");
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - t.getTime()) / 86400000);
};

// ==================== 总览卡片的几个小工具(1.4.0) ====================

/** 只有数字才算「有数据」;null / undefined / NaN 一律当作「这台机器没报」 */
const num = (v: any): number | null => (typeof v === "number" && isFinite(v) ? v : null);

/** 进度条颜色:<60% 绿 / 60-85% 黄 / >85% 红。用 div 自己画,不引图表库 */
const barColor = (pct: number) =>
  pct >= 85 ? "#ef4444" : pct >= 60 ? "#f59e0b" : "#22c55e";

/** 延迟色块:<150 绿 / 150-300 黄 / >300 红;不通(avg 为 null)按红 */
const latBlock = (avg: number | null) =>
  avg == null ? "#ef4444" : avg < 150 ? "#22c55e" : avg <= 300 ? "#f59e0b" : "#ef4444";

/** 丢包色块:0-1% 绿 / 1-5% 黄 / >5% 红 */
const lossBlock = (loss: number) =>
  loss <= 1 ? "#22c55e" : loss <= 5 ? "#f59e0b" : "#ef4444";

/** 字节 → GB,卡片上「5.5 / 48.3 GB」那种一位小数 */
const fmtGb = (bytes: number) => {
  const gb = bytes / 1024 ** 3;
  if (gb >= 0.1) return `${gb.toFixed(1)} GB`;
  if (gb >= 0.01) return `${gb.toFixed(2)} GB`;
  return "0 GB";
};

/** 开机时长(秒)→「18 天」/「7 小时」 */
const fmtUptime = (sec: number) => {
  const d = Math.floor(sec / 86400);
  if (d >= 1) return `${d} 天`;
  const h = Math.floor(sec / 3600);
  return h >= 1 ? `${h} 小时` : "不足 1 小时";
};

/** 一条指标:左标签 + 右百分比 + 进度条 + 一行小字说明;没数据就整行一个「—」,不留空条 */
function MetricRow({ label, pct, detail }: { label: string; pct: number | null; detail?: string | null }) {
  if (pct == null) {
    return (
      <div>
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] text-default-500">{label}</span>
          <span className="text-[11px] text-default-400">—</span>
        </div>
        {detail ? (
          <div className="mt-0.5 truncate text-[10px] text-default-400" title={detail}>{detail}</div>
        ) : null}
      </div>
    );
  }
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] text-default-500">{label}</span>
        <span className="text-[11px] font-mono tabular-nums">{v.toFixed(1)}%</span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-default-200">
        <div className="h-full rounded-full" style={{ width: `${v}%`, backgroundColor: barColor(v) }} />
      </div>
      <div className="mt-0.5 truncate text-[10px] text-default-400" title={detail || undefined}>{detail || "—"}</div>
    </div>
  );
}

type ProbePoint = { avg: number | null; loss: number };

/** 一排分段色块:最近 N 个采样点,一个点一个块 */
function ProbeBlocks({ points }: { points: ProbePoint[] }) {
  return (
    <div className="mt-0.5 flex h-1.5 gap-[2px]">
      {points.map((p, i) => (
        <div key={i} className="flex-1 rounded-[1px]" style={{ backgroundColor: latBlock(p.avg) }} />
      ))}
    </div>
  );
}

function LossBlocks({ points }: { points: ProbePoint[] }) {
  return (
    <div className="mt-0.5 flex h-1.5 gap-[2px]">
      {points.map((p, i) => (
        <div key={i} className="flex-1 rounded-[1px]" style={{ backgroundColor: lossBlock(p.loss) }} />
      ))}
    </div>
  );
}

function Overview({ ver, onChart, onMeta }: { ver: number; onChart: (n: any) => void; onMeta: (n: any) => void }) {
  const [nodes, setNodes] = useState<any[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    getMonitorOverview()
      .then((r: any) => { if (r.code === 0) { setNodes(r.data || []); setFailed(false); } else setFailed(true); })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load, ver]);

  if (nodes === null) return failed
    ? <div className="text-center text-danger py-16 text-sm">获取失败,稍后自动重试</div>
    : <div className="flex justify-center py-16"><Spinner /></div>;
  if (nodes.length === 0) return <div className="text-center text-default-500 py-16 text-sm">还没有转发机</div>;

  return (
    // 宽度跟着内容走,和「中转机」页一个口径:卡不拉满网格,右边不留空一片
    <div className="flex flex-wrap items-start gap-3">
      {nodes.map((n) => {
        const left = daysLeft(n.expireDate);
        const quota = n.quotaGb ? n.quotaGb * 1024 ** 3 : 0;
        const cpu = num(n.cpu);
        const mem = num(n.mem);
        const cores = num(n.cores);
        const l1 = num(n.load1), l5 = num(n.load5), l15 = num(n.load15);
        const memUsed = num(n.memUsed), memTotal = num(n.memTotal);
        const diskUsed = num(n.diskUsed), diskTotal = num(n.diskTotal);
        const uptime = num(n.uptime);
        const tcp = num(n.tcpCount), udp = num(n.udpCount);
        const cycleUsed = num(n.cycleUsed) ?? 0;
        const trafficPct = quota ? Math.min(100, (cycleUsed / quota) * 100) : null;
        const diskPct = diskUsed != null && diskTotal ? Math.min(100, (diskUsed / diskTotal) * 100) : null;
        const hist: Record<string, ProbePoint[]> = n.probeHistory || {};
        const reset = `${String(new Date().getMonth() + 1).padStart(2, "0")}/${String(n.resetDay || 1).padStart(2, "0")} 重置`;
        const probes: any[] = n.probes || [];
        const sub = [n.serverIp || "IP 未知", n.os, uptime != null ? `已运行 ${fmtUptime(uptime)}` : null]
          .filter(Boolean).join(" · ");

        return (
          <Card key={n.id} className="w-fit max-w-[22rem] border border-divider">
            <CardBody className="w-[19rem] max-w-full space-y-2.5 px-3 py-3 text-xs">
              {/* ① 标题:在线圆点 + 机器名 / 下一行 IP·系统·开机时长;右上角版本号 */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${n.online ? "bg-success" : "bg-default-300"}`}
                      title={n.online ? "在线" : "离线"}
                    />
                    <span className="truncate text-sm font-semibold" title={n.name}>{n.name}</span>
                  </div>
                  <div className="mt-0.5 truncate pl-3.5 text-[10px] text-default-500" title={sub}>{sub}</div>
                </div>
                <span className="mt-0.5 shrink-0 text-[10px] text-default-400">{n.version ? `v${n.version}` : ""}</span>
              </div>

              {/* ③ 指标条 */}
              <div className="space-y-2">
                <MetricRow
                  label="CPU"
                  pct={cpu}
                  detail={cores != null
                    ? `${cores} 核 · 负载 ${(l1 ?? 0).toFixed(2)}, ${(l5 ?? 0).toFixed(2)}, ${(l15 ?? 0).toFixed(2)}`
                    : null}
                />
                <MetricRow
                  label="内存"
                  pct={mem}
                  detail={memUsed != null && memTotal ? `${fmtGb(memUsed)} / ${fmtGb(memTotal)}` : null}
                />
                <MetricRow
                  label="硬盘"
                  pct={diskPct}
                  detail={diskUsed != null && diskTotal ? `${fmtGb(diskUsed)} / ${fmtGb(diskTotal)}` : null}
                />
                <MetricRow
                  label="流量"
                  pct={trafficPct}
                  detail={quota ? `${fmtGb(cycleUsed)} / ${n.quotaGb} GB · ${reset}` : `${fmtGb(cycleUsed)} / 不限额度 · ${reset}`}
                />
              </div>

              {/* ④ 三格:网速 / 累计 / 连接 */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-default-100 py-1">
                  <div className="text-[10px] text-default-500">网速</div>
                  <div className="font-mono text-[11px] tabular-nums">↓ {fmtBytes(n.rxRate)}/s</div>
                  <div className="font-mono text-[11px] tabular-nums">↑ {fmtBytes(n.txRate)}/s</div>
                </div>
                <div className="rounded-lg bg-default-100 py-1">
                  <div className="text-[10px] text-default-500">累计</div>
                  <div className="font-mono text-[11px] tabular-nums">↑ {fmtBytes(n.cycleTx)}</div>
                  <div className="font-mono text-[11px] tabular-nums">↓ {fmtBytes(n.cycleRx)}</div>
                </div>
                <div className="rounded-lg bg-default-100 py-1">
                  <div className="text-[10px] text-default-500">连接</div>
                  <div className="font-mono text-[11px] tabular-nums">TCP {tcp ?? "—"}</div>
                  <div className="font-mono text-[11px] tabular-nums">UDP {udp ?? "—"}</div>
                </div>
              </div>

              {/* ⑤ 三网:左延迟 右丢包,每个目标一行数值 + 一排历史色块 */}
              {!n.online ? (
                <div className="text-[10px] text-default-400">离线中,延迟暂停监测</div>
              ) : !n.probeSupported ? (
                <div className="text-[10px] text-default-400">延迟监测:节点需升级到 1.2.5+</div>
              ) : probes.length === 0 ? (
                <div className="text-[10px] text-default-400">延迟:等待数据</div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="mb-1 text-[10px] text-default-500">延迟</div>
                    {probes.map((p: any) => {
                      // 历史不够(刚上线的机器)就至少拿最新的一个点画一个块
                      const pts: ProbePoint[] = (hist[String(p.targetId)] || []).length > 0
                        ? hist[String(p.targetId)]
                        : [{ avg: p.avg, loss: p.loss }];
                      return (
                        <div key={p.targetId} className="mb-1">
                          <div className="flex items-baseline justify-between gap-1">
                            <span className="truncate text-[10px] text-default-500">{p.name}</span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums" style={{ color: latBlock(p.avg) }}>
                              {p.avg == null ? "不通" : `${Math.round(p.avg)}ms`}
                            </span>
                          </div>
                          <ProbeBlocks points={pts} />
                        </div>
                      );
                    })}
                  </div>
                  <div>
                    <div className="mb-1 text-[10px] text-default-500">丢包</div>
                    {probes.map((p: any) => {
                      const pts: ProbePoint[] = (hist[String(p.targetId)] || []).length > 0
                        ? hist[String(p.targetId)]
                        : [{ avg: p.avg, loss: p.loss }];
                      return (
                        <div key={p.targetId} className="mb-1">
                          <div className="flex items-baseline justify-between gap-1">
                            <span className="truncate text-[10px] text-default-500">{p.name}</span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums" style={{ color: lossBlock(p.loss || 0) }}>
                              {`${Math.round(p.loss || 0)}%`}
                            </span>
                          </div>
                          <LossBlocks points={pts} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ⑥ 底部两个按钮,行为不变 */}
              <div className="flex gap-1.5 pt-0.5">
                <Button size="sm" variant="flat" color="primary" className="flex-1" onPress={() => onChart(n)}>查看曲线</Button>
                <Button size="sm" variant="flat" className="flex-1" onPress={() => onMeta(n)}>
                  到期 / 额度{left != null ? `(${left < 0 ? "已过期" : `${left} 天`})` : ""}
                </Button>
              </div>
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}

function MetaModal({ node, onClose, onSaved }: { node: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (node) setF({
      expireDate: node.expireDate || "",
      quotaGb: node.quotaGb ?? "",
      resetDay: String(node.resetDay || 1),
      trafficMode: node.trafficMode || "both",
      publicShow: node.publicShow !== false,
      publicName: node.publicName || "",
    });
  }, [node]);
  const save = async () => {
    setSaving(true);
    try {
      const r: any = await saveNodeMeta({ nodeId: node.id, ...f });
      if (r.code === 0) { toast.success("已保存"); onSaved(); onClose(); } else toast.error(r.msg || "保存失败");
    } finally { setSaving(false); }
  };
  return (
    <Modal isOpen={!!node} onClose={onClose} placement="center">
      <ModalContent>
        <ModalHeader>{node?.name} · 到期 / 额度</ModalHeader>
        <ModalBody className="space-y-1">
          <Input type="date" label="VPS 到期日" description="填了才会提醒;留空 = 不提醒" value={f.expireDate || ""}
            onValueChange={(v) => setF({ ...f, expireDate: v })} />
          <Input type="number" label="月流量额度(GB)" description="留空 = 不限,不提醒" value={String(f.quotaGb ?? "")}
            onValueChange={(v) => setF({ ...f, quotaGb: v })} />
          <div className="grid grid-cols-2 gap-2">
            <Input type="number" label="每月几号重置" value={f.resetDay || "1"} min={1} max={31}
              onValueChange={(v) => setF({ ...f, resetDay: v })} />
            <Select label="怎么算" selectedKeys={[f.trafficMode || "both"]}
              onSelectionChange={(k) => setF({ ...f, trafficMode: Array.from(k)[0] || "both" })}>
              <SelectItem key="both">上下行相加</SelectItem>
              <SelectItem key="out">只算上行</SelectItem>
              <SelectItem key="max">取较大的一边</SelectItem>
            </Select>
          </div>
          <p className="text-xs text-default-500 leading-relaxed">
            流量从面板升级后开始记,跟商家后台的数字会有出入,当个参考。不同商家算法不同,按你的商家选「怎么算」。
          </p>
          <div className="flex items-center justify-between pt-2">
            <span className="text-sm">在公开状态页显示</span>
            <Switch size="sm" isSelected={!!f.publicShow} onValueChange={(v) => setF({ ...f, publicShow: v })} />
          </div>
          <Input label="状态页上的名字" description="留空用转发机名。不想让人看出机房,可以改个名" value={f.publicName || ""}
            onValueChange={(v) => setF({ ...f, publicName: v })} />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>取消</Button>
          <Button color="primary" isLoading={saving} onPress={save}>保存</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function AlertSettings() {
  const [s, setS] = useState<any>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const load = () => getMonitorSettings().then((r: any) => r.code === 0 && setS(r.data));
  useEffect(() => { load(); }, []);
  if (!s) return <div className="flex justify-center py-16"><Spinner /></div>;

  const save = async () => {
    setSaving(true);
    try {
      const r: any = await saveMonitorSettings({
        tg_token: token, tg_chat: s.tg_chat, alert_offline_min: s.alert_offline_min,
        alert_expire_days: s.alert_expire_days, alert_traffic: s.alert_traffic,
      });
      if (r.code === 0) { toast.success("已保存"); setToken(""); load(); } else toast.error(r.msg || "保存失败");
    } finally { setSaving(false); }
  };
  const test = async () => {
    setTesting(true);
    try {
      const r: any = await testMonitorTelegram();
      r.code === 0 ? toast.success("已发送,去 Telegram 看看") : toast.error(r.msg || "发送失败");
    } finally { setTesting(false); }
  };
  const ready = s.tg_token_set === "1" && !!(s.tg_chat || "").trim();

  return (
    <Card className="max-w-2xl border border-divider">
      <CardBody className="space-y-3">
        <div className="text-sm">
          推送到 Telegram。<span className={ready ? "text-success" : "text-warning"}>{ready ? "已开启" : "未开启(两项都填了才会发)"}</span>
        </div>
        <Input type="password" label="Bot Token" value={token} onValueChange={setToken}
          placeholder={s.tg_token_set === "1" ? "已填写,留空不改" : "123456:ABC-DEF..."}
          description="找 @BotFather 发 /newbot 创建机器人,它会给你 Token" />
        <Input label="Chat ID" value={s.tg_chat || ""} onValueChange={(v) => setS({ ...s, tg_chat: v })}
          description="先给你的机器人发一句话,再找 @userinfobot 拿自己的 ID;发到群就填群 ID(负数)" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input type="number" label="掉线多少分钟报警" value={s.alert_offline_min ?? "3"}
            onValueChange={(v) => setS({ ...s, alert_offline_min: v })} description="0 = 不报。恢复在线也会报一声" />
          <Input type="number" label="到期前几天开始提醒" value={s.alert_expire_days ?? "3"}
            onValueChange={(v) => setS({ ...s, alert_expire_days: v })} description="0 = 不报。每天上午 10 点提醒" />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm">流量提醒</div>
            <div className="text-xs text-default-500">设了额度的转发机,用到 80% 和用完时各提醒一次</div>
          </div>
          <Switch size="sm" isSelected={s.alert_traffic === "1"} onValueChange={(v) => setS({ ...s, alert_traffic: v ? "1" : "0" })} />
        </div>
        <p className="text-xs text-default-500">到期日和流量额度在「总览」每台转发机的「到期 / 额度」里填。</p>
        <div className="flex gap-2 pt-1">
          <Button color="primary" isLoading={saving} onPress={save}>保存</Button>
          <Button variant="flat" isLoading={testing} isDisabled={!ready} onPress={test}>发一条测试</Button>
          {s.tg_token_set === "1" && (
            <Button variant="light" color="danger" onPress={async () => {
              const r: any = await saveMonitorSettings({ clear_tg_token: true });
              if (r.code === 0) { toast.success("已清除,告警关闭"); load(); }
            }}>清除 Token</Button>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function Targets() {
  const [list, setList] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const load = () => getProbeTargets().then((r: any) => r.code === 0 && setList(r.data || []));
  useEffect(() => { load(); }, []);
  const save = async () => {
    const r: any = await saveProbeTarget(edit);
    if (r.code === 0) { toast.success("已保存,在线的转发机会自动更新"); setEdit(null); load(); } else toast.error(r.msg || "保存失败");
  };
  if (!list) return <div className="flex justify-center py-16"><Spinner /></div>;
  return (
    <div className="max-w-2xl space-y-3">
      <p className="text-xs text-default-500 leading-relaxed">
        每台转发机每 5 分钟对这些目标各测 4 次 TCP 建连。测的是建连耗时,数值通常比 ping 略高,看趋势和丢包更有用。
        需要转发机节点程序 1.2.5 及以上。
      </p>
      {list.map((t) => (
        <Card key={t.id} className="border border-divider">
          <CardBody className="flex flex-row items-center justify-between gap-2 py-2.5">
            <div className="min-w-0">
              <div className="text-sm font-medium">{t.name}</div>
              <div className="text-xs text-default-500 font-mono truncate">{t.host}:{t.port}</div>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <Switch size="sm" isSelected={t.enabled === 1}
                onValueChange={async (v) => { await saveProbeTarget({ ...t, enabled: v }); load(); }} />
              <Button size="sm" variant="flat" onPress={() => setEdit({ ...t })}>编辑</Button>
              <Button size="sm" variant="flat" color="danger"
                onPress={async () => { await deleteProbeTarget(t.id); load(); }}>删除</Button>
            </div>
          </CardBody>
        </Card>
      ))}
      <Button color="primary" variant="flat" onPress={() => setEdit({ name: "", host: "", port: 80, enabled: true })}>添加目标</Button>
      <Modal isOpen={!!edit} onClose={() => setEdit(null)} placement="center">
        <ModalContent>
          <ModalHeader>{edit?.id ? "编辑目标" : "添加目标"}</ModalHeader>
          <ModalBody>
            <Input label="名称" value={edit?.name || ""} onValueChange={(v) => setEdit({ ...edit, name: v })} placeholder="如:上海电信" />
            <Input label="地址" value={edit?.host || ""} onValueChange={(v) => setEdit({ ...edit, host: v })} placeholder="IP 或域名" />
            <Input type="number" label="端口" value={String(edit?.port ?? "")} onValueChange={(v) => setEdit({ ...edit, port: v })} />
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={() => setEdit(null)}>取消</Button>
            <Button color="primary" onPress={save}>保存</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}

function StatusSettings() {
  const [s, setS] = useState<any>(null);
  useEffect(() => { getMonitorSettings().then((r: any) => r.code === 0 && setS(r.data)); }, []);
  if (!s) return <div className="flex justify-center py-16"><Spinner /></div>;
  const url = `${window.location.origin}/status`;
  const save = async (patch: any) => {
    const next = { ...s, ...patch };
    setS(next);
    const r: any = await saveMonitorSettings({ status_enabled: next.status_enabled, status_title: next.status_title });
    r.code === 0 ? toast.success("已保存") : toast.error(r.msg || "保存失败");
  };
  return (
    <Card className="max-w-2xl border border-divider">
      <CardBody className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm">公开状态页</div>
            <div className="text-xs text-default-500">不用登录就能看。只显示名字、在线、CPU、内存、网速、延迟;不显示 IP、到期和额度</div>
          </div>
          <Switch isSelected={s.status_enabled === "1"} onValueChange={(v) => save({ status_enabled: v ? "1" : "0" })} />
        </div>
        <Input label="页面标题" value={s.status_title || ""} onValueChange={(v) => setS({ ...s, status_title: v })}
          onBlur={() => save({})} />
        <div className="flex items-center gap-2">
          <code className="flex-1 text-xs font-mono bg-default-100 rounded px-2 py-2 break-all">{url}</code>
          <Button size="sm" variant="flat" onPress={() => copyTextToClipboard(url).then((ok) => ok ? toast.success("已复制") : toast.error("复制失败,手动选中复制"))}>复制</Button>
          <Button size="sm" variant="flat" onPress={() => window.open(url, "_blank")}>打开</Button>
        </div>
        <p className="text-xs text-default-500">哪些转发机显示、显示什么名字,在「总览」每台的「到期 / 额度」里设。</p>
      </CardBody>
    </Card>
  );
}

export default function MonitorPage() {
  const [tab, setTab] = useState<Tab>("overview");
  const [chartNode, setChartNode] = useState<any | null>(null);
  const [metaNode, setMetaNode] = useState<any | null>(null);
  const [ver, setVer] = useState(0);
  return (
    <div className="px-3 lg:px-6 py-6 space-y-4">
      <div className="flex gap-1 flex-wrap">
        {TABS.map((t) => (
          <Button key={t.key} size="sm" variant={tab === t.key ? "solid" : "flat"}
            color={tab === t.key ? "primary" : "default"} onPress={() => setTab(t.key)}>{t.label}</Button>
        ))}
      </div>
      {tab === "overview" && <Overview ver={ver} onChart={setChartNode} onMeta={setMetaNode} />}
      {tab === "alert" && <AlertSettings />}
      {tab === "targets" && <Targets />}
      {tab === "status" && <StatusSettings />}
      <NodeMonitorModal node={chartNode} onClose={() => setChartNode(null)} />
      <MetaModal node={metaNode} onClose={() => setMetaNode(null)} onSaved={() => setVer((v) => v + 1)} />
    </div>
  );
}
