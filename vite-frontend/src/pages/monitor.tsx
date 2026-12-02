import { useEffect, useState, useCallback } from "react";
import { Card, CardBody } from "@heroui/card";
import { Button } from "@heroui/button";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Switch } from "@heroui/switch";
import { Spinner } from "@heroui/spinner";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import NodeMonitorModal from "@/components/node-monitor";
import { NodeStats, NodeTitle, NodeSubLine, fmtBytes, latencyColor } from "@/components/node-metrics";
import { copyTextToClipboard } from "@/utils/clipboard";
import {
  getMonitorOverview, getMonitorSettings, saveMonitorSettings, testMonitorTelegram,
  getProbeTargets, saveProbeTarget, deleteProbeTarget,
} from "@/api";

// 曲线弹窗和状态页还在用这两个格式化/配色,保持导出
export { fmtBytes, latencyColor };

// 监控:总览 / 告警 / 延迟目标 / 状态页 / 显示
type Tab = "overview" | "alert" | "targets" | "status" | "display";
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "总览" },
  { key: "alert", label: "告警" },
  { key: "targets", label: "延迟目标" },
  { key: "status", label: "状态页" },
  { key: "display", label: "显示" },
];

/** 到期还剩多少天;没填到期日返回 null */
const daysLeft = (date?: string | null) => {
  if (!date) return null;
  const d = new Date(date + "T00:00:00");
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - t.getTime()) / 86400000);
};

function Overview({ ver, settings, onChart }: {
  ver: number;
  settings: Record<string, string> | null;
  onChart: (n: any) => void;
}) {
  const navigate = useNavigate();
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
    // 卡片宽度固定(不再 w-fit):一排几张都一样宽、同一行一样高,数字不会被挤断
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, 22rem)" }}>
      {nodes.map((n) => {
        const left = daysLeft(n.expireDate);
        // 三网按 scope 过滤:本页只认 monitor / both。转发机页新增的目标(scope=card)
        // 数据也在同一份 overview 里,但不能出现在这张卡片上 —— 两个页面彻底独立
        const shown = {
          ...n,
          probes: (n.probes || []).filter((pb: any) => pb.scope !== "card"),
        };
        return (
          <Card key={n.id} className="h-full w-[22rem] border border-divider">
            <CardBody className="flex h-full flex-col gap-2.5 px-3 py-3 text-xs">
              {/* ① 国旗 + 机器名 + 在线;右上角版本号 */}
              <div className="flex items-start justify-between gap-2">
                <NodeTitle name={n.name} region={n.region} online={n.online} />
                <span className="mt-0.5 shrink-0 whitespace-nowrap text-[10px] text-default-400">
                  {n.version ? `v${n.version}` : ""}
                </span>
              </div>

              {/* ② 副行:IPv4 · IPv6 · 系统图标 · 运行时长(同一行,不换行) */}
              <NodeSubLine
                ip={n.serverIp || "IP 未知"}
                ipv6={n.serverIpv6}
                os={n.os}
                uptime={n.uptime}
                settings={settings}
                mode="monitor"
              />

              {/* ③④⑤ 指标条 / 网速累计 / 三网 —— 和转发机页同一个组件;这里多一串历史小圆点 */}
              <NodeStats m={shown} settings={settings} mode="monitor" />

              {/* ⑥ 底部:曲线入口 + 到期/额度只读展示(编辑入口已搬到转发机页) */}
              <div className="mt-auto flex flex-col gap-1 pt-0.5">
                <div className="truncate whitespace-nowrap text-[10px] text-default-400" title="到期 / 额度在「转发机」页的「编辑」里改">
                  {left != null
                    ? `到期 ${left < 0 ? "已过期" : `${left} 天`}`
                    : "到期未填"}
                  {" · "}
                  {n.quotaGb ? `额度 ${n.quotaGb} GB · ${String(n.resetDay || 1)} 号重置` : "不限额度"}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="flat" color="default" className="min-h-7 h-7 flex-1 px-2 text-xs whitespace-nowrap" onPress={() => onChart(n)}>
                    查看曲线
                  </Button>
                  <Button size="sm" variant="flat" color="default" className="min-h-7 h-7 flex-1 px-2 text-xs whitespace-nowrap" onPress={() => navigate("/node")}>
                    去转发机页改
                  </Button>
                </div>
              </div>
            </CardBody>
          </Card>
        );
      })}
    </div>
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
        <p className="text-xs text-default-500">到期日和流量额度在「转发机」页每台机器的「编辑 → 监控与额度」里填。</p>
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

// 显示哪些模块:一行一个开关,保存后只影响「监控页」总览(转发机页有自己的一套 card_* 开关)
const SHOW_ITEMS: { key: string; label: string; hint: string }[] = [
  { key: "show_cpu", label: "CPU", hint: "CPU 百分比进度条 + 核数/负载那行小字" },
  { key: "show_mem", label: "内存", hint: "内存占用条 + 已用 / 总量" },
  { key: "show_disk", label: "硬盘", hint: "根分区占用条 + 已用 / 总量" },
  { key: "show_traffic", label: "流量(额度条)", hint: "本周期已用 / 额度 + 重置日" },
  { key: "show_speed", label: "网速", hint: "↓ / ↑ 实时速度那一格" },
  { key: "show_total", label: "累计", hint: "本周期 ↑ / ↓ 累计流量那一格" },
  { key: "show_probe_delay", label: "三网延迟", hint: "延迟数值和 16 个历史小圆点" },
  { key: "show_probe_loss", label: "三网丢包", hint: "每个目标的丢包百分比" },
  { key: "show_line", label: "三网线路", hint: "卡片底部一行:电信 / 联通 / 移动的回程档次(CN2、9929、CMIN2…)" },
  { key: "show_uptime", label: "运行时长", hint: "卡片副行的「运行 X 天」" },
  { key: "show_load", label: "系统负载", hint: "CPU 行小字里的 1 分钟负载(关掉只留「N 核」)" },
];

function DisplaySettings({ settings, onReload }: {
  settings: Record<string, string> | null;
  onReload: () => void;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!settings) return;
    const next: Record<string, string> = {};
    for (const it of SHOW_ITEMS) next[it.key] = settings[it.key] === "0" ? "0" : "1";
    setF(next);
  }, [settings]);
  if (!settings) return <div className="flex justify-center py-16"><Spinner /></div>;

  const save = async () => {
    setSaving(true);
    try {
      const r: any = await saveMonitorSettings({ ...f });
      if (r.code === 0) {
        toast.success("已保存:本页总览立刻生效(转发机页有自己的显示设置,不受影响)");
        onReload();
      } else {
        toast.error(r.msg || "保存失败");
      }
    } finally { setSaving(false); }
  };
  const allOn = SHOW_ITEMS.every((it) => f[it.key] !== "0");

  return (
    <Card className="max-w-2xl border border-divider">
      <CardBody className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm">卡片上显示哪些模块</div>
            <div className="text-xs text-default-500">
              只影响本页「总览」的卡片(转发机页的开关在转发机页右上角「⚙ 显示」里,两边独立)。关掉的模块不留空白。1.3.0 的机器没有的数据显示「—」。
            </div>
          </div>
          <Button size="sm" variant="flat" onPress={() => setF(Object.fromEntries(SHOW_ITEMS.map((it) => [it.key, "1"])))}>
            {allOn ? "全开" : "全部打开"}
          </Button>
        </div>
        <div className="divide-y divide-default-100 rounded-xl border border-default-200">
          {SHOW_ITEMS.map((it) => (
            <div key={it.key} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm">{it.label}</div>
                <div className="truncate text-[11px] text-default-500">{it.hint}</div>
              </div>
              <Switch
                size="sm"
                isSelected={f[it.key] !== "0"}
                onValueChange={(v) => setF((prev) => ({ ...prev, [it.key]: v ? "1" : "0" }))}
              />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Button color="primary" isLoading={saving} onPress={save}>保存</Button>
          <span className="text-xs text-default-500">保存后本页总览立刻生效;转发机页要刷新一次。</span>
        </div>
      </CardBody>
    </Card>
  );
}

function Targets() {
  const [list, setList] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  // 只列本页该看的:scope = monitor / both。转发机页独有的(card)不在这里出现
  const load = () => getProbeTargets().then((r: any) => {
    if (r.code === 0) setList((r.data || []).filter((t: any) => t.scope !== 'card'));
  });
  useEffect(() => { load(); }, []);
  const save = async () => {
    // 新建的目标固定 scope=monitor(只加在监控页);编辑已有的保持原来的 scope
    const payload = edit?.id ? { ...edit, scope: edit.scope || 'monitor' } : { ...edit, scope: 'monitor' };
    const r: any = await saveProbeTarget(payload);
    if (r.code === 0) { toast.success("已保存,在线的转发机会自动更新"); setEdit(null); load(); } else toast.error(r.msg || "保存失败");
  };
  if (!list) return <div className="flex justify-center py-16"><Spinner /></div>;
  return (
    <div className="max-w-2xl space-y-3">
      <p className="text-xs text-default-500 leading-relaxed">
        每台转发机每 5 分钟对这些目标各测 4 次 TCP 建连。测的是建连耗时,数值通常比 ping 略高,看趋势和丢包更有用。
        需要转发机节点程序 1.2.5 及以上。
      </p>
      <p className="text-xs text-default-500 leading-relaxed">
        这里的目标只加在<b>监控页</b>的卡片上;转发机页的延迟目标在转发机页右上角「⚙ 显示」里加,两边互不影响。
        标了「两页都显示」的是早期共用的目标 —— 在任意一页删除只会取消这一页,另一页保留。
      </p>
      {list.map((t) => (
        <Card key={t.id} className="border border-divider">
          <CardBody className="flex flex-row items-center justify-between gap-2 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium">{t.name}</span>
                {t.scope === 'both' && (
                  <Chip size="sm" variant="flat" color="default" className="h-4 px-1 text-[9px]">两页都显示</Chip>
                )}
              </div>
              <div className="text-xs text-default-500 font-mono truncate">{t.host}:{t.port}</div>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <Switch size="sm" isSelected={t.enabled === 1}
                onValueChange={async (v) => { await saveProbeTarget({ ...t, enabled: v }); load(); }} />
              <Button size="sm" variant="flat" onPress={() => setEdit({ ...t })}>编辑</Button>
              <Button size="sm" variant="flat" color="danger"
                onPress={async () => {
                  const r: any = await deleteProbeTarget(t.id, 'monitor');
                  if (r.code === 0) {
                    if (r.data?.demotedTo === 'card') toast.success('这条目标两页共用,已改为只在转发机页显示(没有真删)');
                    load();
                  } else toast.error(r.msg || '删除失败');
                }}>删除</Button>
            </div>
          </CardBody>
        </Card>
      ))}
      <Button color="primary" variant="flat" onPress={() => setEdit({ name: "", host: "", port: 80, enabled: true, scope: 'monitor' })}>添加目标</Button>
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

// 状态页访问路径的校验:和后端 MonitorSettings.checkStatusPath 同一套规则。
// status 是默认值,始终放行(改成别的路径后 /status 会自动跳到新路径)。
const RESERVED_STATUS_PATHS = new Set([
  "api", "admin", "flow", "dashboard", "forward", "inbound", "relay-landing", "relay", "landing",
  "guide", "my-sub", "tunnel", "node", "user", "profile", "limit", "config", "dns", "settings",
  "monitor", "status", "login", "change-password", "assets", "static", "favicon.ico",
  "index.html", "robots.txt",
]);

const checkStatusPath = (raw: string): string | null => {
  const p = raw.trim().toLowerCase();
  if (!p) return "访问路径不能为空";
  if (p.length > 32) return "访问路径只能是 1~32 位";
  if (!/^[a-z0-9_-]+$/.test(p)) return "只能用 小写字母、数字、- 和 _";
  if (/^[-_]/.test(p) || /[-_]$/.test(p)) return "不能以 - 或 _ 开头或结尾";
  if (p !== "status" && RESERVED_STATUS_PATHS.has(p)) return "这个路径被系统占用了,换一个";
  return null;
};

function StatusSettings() {
  const [s, setS] = useState<any>(null);
  // 路径输入框单独存草稿:没保存前不影响下面的完整 URL / 复制 / 打开
  const [path, setPath] = useState("");
  const [savingPath, setSavingPath] = useState(false);
  useEffect(() => {
    getMonitorSettings().then((r: any) => {
      if (r.code !== 0) return;
      setS(r.data);
      setPath(r.data?.status_path || "status");
    });
  }, []);
  if (!s) return <div className="flex justify-center py-16"><Spinner /></div>;

  const savedPath = (s.status_path || "status").toLowerCase();
  const draftPath = path.trim().toLowerCase();
  const pathError = checkStatusPath(draftPath);
  const pathDirty = draftPath !== savedPath;
  const url = `${window.location.origin}/${savedPath}`;
  const save = async (patch: any) => {
    const next = { ...s, ...patch };
    setS(next);
    const r: any = await saveMonitorSettings({ status_enabled: next.status_enabled, status_title: next.status_title });
    r.code === 0 ? toast.success("已保存") : toast.error(r.msg || "保存失败");
  };
  const savePath = async () => {
    if (pathError) {
      toast.error(pathError);
      return;
    }
    setSavingPath(true);
    try {
      const r: any = await saveMonitorSettings({ status_path: draftPath });
      if (r.code === 0) {
        setS({ ...s, status_path: draftPath });
        setPath(draftPath);
        toast.success("已保存,新路径立刻生效");
      } else {
        toast.error(r.msg || "保存失败");
      }
    } finally {
      setSavingPath(false);
    }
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
        <div className="space-y-2 rounded-xl border border-default-200 p-3">
          <div>
            <div className="text-sm">访问路径</div>
            <div className="text-[11px] text-default-500">只填 / 后面的后缀,1~32 位,只能用 小写字母、数字、- 和 _(大写会自动转小写)</div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="break-all font-mono text-xs text-default-500">{window.location.origin}/</span>
            <Input size="sm" className="w-44" value={path} aria-label="状态页访问路径"
              onValueChange={(v) => setPath(v.toLowerCase())}
              onBlur={() => setPath((v) => v.trim().toLowerCase())} />
          </div>
          <div className={pathError ? "text-xs text-danger" : "text-xs text-success"}>
            {pathError ? `✗ ${pathError}` : "✓ 可用"}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" color="primary" isLoading={savingPath} isDisabled={!!pathError || !pathDirty}
              onPress={savePath}>保存路径</Button>
            <Button size="sm" variant="flat" onPress={() => copyTextToClipboard(url).then((ok) => ok ? toast.success("已复制") : toast.error("复制失败,手动选中复制"))}>复制链接</Button>
            <Button size="sm" variant="flat" onPress={() => window.open(url, "_blank")}>打开</Button>
          </div>
          <div className="break-all font-mono text-[11px] text-default-500">{url}</div>
          {s.status_enabled !== "1" && (
            <div className="text-[11px] text-warning">状态页当前是关闭的,路径可以先改,打开状态页后才生效。</div>
          )}
          <div className="text-[11px] text-default-500">改了之后旧链接会自动跳到新链接:访问 /status 会跳到新地址。</div>
        </div>
        <p className="text-xs text-default-500">哪些转发机显示、显示什么名字,在「转发机」页每台机器的「编辑 → 监控与额度」里设。</p>
        <p className="text-xs text-default-500">状态页上的三网延迟,和本页「延迟目标」里不是 card 专属的目标一致;和转发机卡片各自独立。</p>
      </CardBody>
    </Card>
  );
}

export default function MonitorPage() {
  const [tab, setTab] = useState<Tab>("overview");
  const [chartNode, setChartNode] = useState<any | null>(null);
  const [ver, setVer] = useState(0);
  const [settings, setSettings] = useState<Record<string, string> | null>(null);

  const loadSettings = useCallback(() => {
    getMonitorSettings()
      .then((r: any) => { if (r.code === 0) setSettings(r.data || null); })
      .catch(() => {});
  }, []);
  useEffect(() => { loadSettings(); }, [loadSettings]);

  return (
    <div className="px-3 lg:px-6 py-6 space-y-4">
      <div className="flex gap-1 flex-wrap">
        {TABS.map((t) => (
          <Button key={t.key} size="sm" variant={tab === t.key ? "solid" : "flat"}
            color={tab === t.key ? "primary" : "default"} onPress={() => setTab(t.key)}>{t.label}</Button>
        ))}
      </div>
      {tab === "overview" && <Overview ver={ver} settings={settings} onChart={setChartNode} />}
      {tab === "alert" && <AlertSettings />}
      {tab === "targets" && <Targets />}
      {tab === "status" && <StatusSettings />}
      {tab === "display" && (
        <DisplaySettings
          settings={settings}
          onReload={() => { loadSettings(); setVer((v) => v + 1); }}
        />
      )}
      <NodeMonitorModal node={chartNode} scope="monitor" onClose={() => setChartNode(null)} />
    </div>
  );
}
