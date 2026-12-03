import { useState, useEffect, useRef, useMemo } from "react";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Textarea } from "@heroui/input";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import { Chip } from "@heroui/chip";
import { Switch } from "@heroui/switch";
import { Autocomplete, AutocompleteItem, AutocompleteSection } from "@heroui/autocomplete";
import { Select, SelectItem } from "@heroui/select";
import { Dropdown, DropdownTrigger, DropdownMenu, DropdownItem } from "@heroui/dropdown";
import { RadioGroup, Radio } from "@heroui/radio";
import { Spinner } from "@heroui/spinner";
import { Alert } from "@heroui/alert";
import toast from 'react-hot-toast';
import { copyTextToClipboard } from "@/utils/clipboard";
import axios from 'axios';
import NodeMonitorModal from "@/components/node-monitor";
import {
  NodeStats, NodeTitle, NodeSubLine,
  RegionFlag, REGIONS, regionCode, regionLabel,
  type MonitorNode,
} from "@/components/node-metrics";

// 视图偏好(卡片 / 列表)存在浏览器里,下次进来还是上次选的那个;搜索词不存
const NODE_VIEW_KEY = 'eap:node-view';
const VIEW_CARD = 'card';
const VIEW_LIST = 'list';
type NodeView = typeof VIEW_CARD | typeof VIEW_LIST;


import {
  createNode,
  getNodeList,
  updateNode,
  enableNodeIpv6,
  disableNodeIpv6,
  deleteNode,
  stopNode,
  updateNodeSelf,
  getAgentVersion,
  getNodeInstallCommand,
  updateConfig,
  getInboundList,
  pushNodeConfig,
  getDnsAccounts,
  getDnsZones,
  pointDnsRecord,
  getMonitorOverview,
  getMonitorSettings,
  saveMonitorSettings,
  getProbeTargets,
  saveProbeTarget,
  deleteProbeTarget,
  getRegionUsage
} from "@/api";

interface Node {
  id: number;
  name: string;
  ip: string;
  serverIp: string;
  domain?: string;
  /** 公网 IPv6(管理员填或节点上报后确认) */
  serverIpv6?: string;
  /** 订阅里出哪种线路:0 只 v4 / 1 v4 + v6 / 2 只 v6(v6 只在 ipv6Dual=1 时生效,否则只出 v4) */
  ipv6Sub?: number;
  /** 公网端口是否已改成 IPv4 和 IPv6 都收:0/1 */
  ipv6Dual?: number;
  /** 节点上报的公网 IPv6 */
  reportedIpv6?: string[];
  /** 节点程序是否支持切换监听(v14+);null = 离线或还没收到上报,不知道 */
  canSwitchListen?: boolean | null;
  ipv6Loading?: boolean;
  /** 该机 sing-box 是否在运行(节点上报);null/undefined = 还没上报过 */
  singboxRunning?: boolean;
  /** 该机装没装 sing-box。undefined = 老节点没上报这个字段,提示里两种情况都要提 */
  singboxInstalled?: boolean;
  /** 正在下载安装 sing-box(刚建完协议那一两分钟)。这时候不该报红 */
  singboxInstalling?: boolean;
  /** 上次安装失败的原因,有值就直接摆出来,省得上机器翻 journalctl */
  singboxInstallErr?: string;
  portSta: number;
  portEnd: number;
  version?: string;
  http?: number; // 0 关 1 开
  tls?: number;  // 0 关 1 开
  socks?: number; // 0 关 1 开
  status: number; // 1: 在线, 0: 离线
  lineTotal?: number; // 这台机器的线路总数(直连 + 中转)
  /** 三网线路类型(/node/list 也带这四个字段):cn2/ctg/163、9929/cug/4837、cmin2/cmi/9808、red、err */
  lineCt?: string | null;
  lineCu?: string | null;
  lineCm?: string | null;
  lineChecked?: number | null;
  /** 地区(手填):两位国家代码(如 de / us / hk),空 = 其他档,只影响监控配色 */
  region?: string | null;
  /** 到期 / 额度(原监控页「到期 / 额度」弹窗,现在在编辑转发机里填) */
  expireDate?: string | null;
  quotaGb?: number | null;
  resetDay?: number | null;
  trafficMode?: string | null;
  publicShow?: number | null;
  publicName?: string | null;
  /** /monitor/overview 里这台机器的监控字段(拿到才有指标区,拿不到整块隐藏) */
  monitor?: MonitorNode;
  connectionStatus: 'online' | 'offline';
  systemInfo?: {
    cpuUsage: number;
    memoryUsage: number;
    uploadTraffic: number;
    downloadTraffic: number;
    uploadSpeed: number;
    downloadSpeed: number;
    uptime: number;
  } | null;
  copyLoading?: boolean;
}

interface NodeForm {
  id: number | null;
  name: string;
  ipString: string;
  serverIp: string;
  domain: string;
  serverIpv6: string;
  ipv6Sub: number; // 0 只 v4 / 1 v4 + v6 / 2 只 v6
  portSta: number;
  portEnd: number;
  http: number; // 0 关 1 开
  tls: number;  // 0 关 1 开
  socks: number; // 0 关 1 开
  // 「监控与额度」tab:和转发机一起保存(node/update)
  region: string;       // '' = 不设(按其他档配色)
  expireDate: string;   // '' = 不提醒
  quotaGb: string;      // '' = 不限
  resetDay: string;     // 1-31
  trafficMode: string;  // both / out / max
  publicShow: boolean;  // 状态页是否显示
  publicName: string;   // '' = 用转发机名
}

/** 转发机页「显示设置」的 11 个开关(card_* 前缀,和监控页的 show_* 是两套) */
const CARD_SHOW_ITEMS: { key: string; label: string; hint: string }[] = [
  { key: 'card_cpu', label: 'CPU', hint: 'CPU 百分比进度条 + 核数/负载那行小字' },
  { key: 'card_mem', label: '内存', hint: '内存占用条 + 已用 / 总量' },
  { key: 'card_disk', label: '硬盘', hint: '根分区占用条 + 已用 / 总量' },
  { key: 'card_traffic', label: '流量(额度条)', hint: '本周期已用 / 额度 + 重置日' },
  { key: 'card_speed', label: '网速', hint: '↓ / ↑ 实时速度那一格' },
  { key: 'card_total', label: '累计', hint: '本周期 ↑ / ↓ 累计流量那一格' },
  { key: 'card_probe_delay', label: '三网延迟', hint: '延迟数值 + 最近 10 个历史小圆点' },
  { key: 'card_probe_loss', label: '三网丢包', hint: '每个目标的丢包百分比' },
  { key: 'card_line', label: '三网线路', hint: '卡片底部一行:电信 / 联通 / 移动的回程档次(CN2、9929、CMIN2…)' },
  { key: 'card_uptime', label: '运行时长', hint: '卡片副行的「运行 X 天」' },
  { key: 'card_load', label: '系统负载', hint: 'CPU 行小字里的 1 / 5 / 15 分钟负载(关掉只留「N 核」)' },
];

export default function NodePage() {
  const [nodeList, setNodeList] = useState<Node[]>([]);
  // 建了协议的机器 id。没协议时 sing-box 本来就是停着的(agent 只预装、不启动,
  // 删光协议也会停掉它),不能报「未运行」。null = 没拿到协议列表,按老样子照报,免得藏住真故障
  const [monitorNode, setMonitorNode] = useState<any | null>(null);
  const [inboundNodeIds, setInboundNodeIds] = useState<Set<number> | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialogVisible, setDialogVisible] = useState(false);
  const [dialogTitle, setDialogTitle] = useState('');
  const [isEdit, setIsEdit] = useState(false);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [nodeToDelete, setNodeToDelete] = useState<Node | null>(null);
  // 删除必须手打「删除」两个字才放行:这个按钮一旦点错,机器上的服务、面板里的线路、
  // 车友的订阅会一起没,一个 confirm 挡不住手滑。
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  // 「停服」:三档从「随时可恢复」到「不可恢复」。stopTarget = 当前弹窗的机器,
  // stopStep = 1 选档位 / 2 二次确认(②③ 会删东西,必须再确认一次)
  const [stopTarget, setStopTarget] = useState<Node | null>(null);
  const [stopMode, setStopMode] = useState<'stop' | 'node'>('stop');
  const [stopStep, setStopStep] = useState<1 | 2>(1);
  const [stopLoading, setStopLoading] = useState(false);
  // 每台机器上现有多少条线路(直连 / 中转),给停服确认弹窗报数用;从协议列表算
  const [lineCounts, setLineCounts] = useState<Record<number, { direct: number; relay: number }>>({});
  // 面板认为的节点端最新版本(卡片上版本号要不要变橙、能不能点就靠它)
  const [agentLatest, setAgentLatest] = useState('');
  // 能「自更新」的最低节点端版本(低于它的机器点版本号只会提示要重装一次)
  const [agentMin, setAgentMin] = useState('');
  // 正在升级的机器 id(转圈) / 点了版本号待确认的机器
  const [upgrading, setUpgrading] = useState<number | null>(null);
  const [versionConfirm, setVersionConfirm] = useState<Node | null>(null);
  // 开启 / 关闭 IPv6 的确认框
  const [ipv6Confirm, setIpv6Confirm] = useState<{ node: Node; enable: boolean } | null>(null);
  const [ipv6Errors, setIpv6Errors] = useState<{ title: string; items: string[] } | null>(null);
  const [protocolDisabled, setProtocolDisabled] = useState(false);
  const [protocolDisabledReason, setProtocolDisabledReason] = useState('');
  const [form, setForm] = useState<NodeForm>({
    id: null,
    name: '',
    ipString: '',
    serverIp: '',
    domain: '',
    serverIpv6: '',
    ipv6Sub: 0,
    portSta: 1000,
    portEnd: 65535,
    http: 0,
    tls: 0,
    socks: 0,
    region: '',
    expireDate: '',
    quotaGb: '',
    resetDay: '1',
    trafficMode: 'both',
    publicShow: true,
    publicName: ''
  });
  // 编辑弹窗的两个 tab:基本 / 监控与额度(新增时只有基本)
  const [editTab, setEditTab] = useState<'basic' | 'meta'>('basic');
  // 监控数据:nodeId → /monitor/overview 的那一条。拿不到就是空对象,卡片不渲染监控区
  const [monitorById, setMonitorById] = useState<Record<number, MonitorNode>>({});
  // 监控设置(显示哪些模块的开关)。拿不到按默认全开
  const [showSettings, setShowSettings] = useState<Record<string, string> | null>(null);
  // 转发机页自己的「显示设置」弹窗:10 个 card_* 开关 + 延迟目标管理(scope=card)
  const [cardDisplayOpen, setCardDisplayOpen] = useState(false);
  const [cardTargets, setCardTargets] = useState<any[] | null>(null);
  const [cardTargetEdit, setCardTargetEdit] = useState<any | null>(null);
  const [cardSaving, setCardSaving] = useState(false);
  // 地区下拉:被选过的次数(「常用」分组)+ 输入框里的文字(选中后只显示中文名,国旗用图标)
  const [regionUsage, setRegionUsage] = useState<{ region: string; cnt: number }[]>([]);
  const [regionInput, setRegionInput] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  // 卡片 / 列表视图(默认卡片)
  const [viewMode, setViewMode] = useState<NodeView>(() => {
    try {
      return localStorage.getItem(NODE_VIEW_KEY) === VIEW_LIST ? VIEW_LIST : VIEW_CARD;
    } catch {
      // localStorage 被禁(隐私模式)时按默认来
      return VIEW_CARD;
    }
  });
  // 搜索框:按机器名 / IP 实时过滤,不持久化
  const [search, setSearch] = useState('');

  // 「重推配置」按机器跑(整机恢复),存正在跑的那台机器 id
  const [repushing, setRepushing] = useState<number | null>(null);

  /**
   * 重推配置 = 整机恢复:重推这台机器的 sing-box 配置 + 重建它名下【全部】gost 转发服务。
   *
   * 为什么需要:换机器 / 机器重装之后,sing-box 那半有各种自动重推的时机(建删入站、改落地),
   * gost 那半却只在「转发被碰过」时才重建 —— 结果库里有转发、机器上一个公网口都没起来,
   * 面板上还没有任何入口能补。这台机器上所有线路、所有车友的转发都会一起重建,所以先确认一次。
   */
  const handleRepush = async (node: Node) => {
    if (!window.confirm(
      `重建「${node.name}」这台机器的配置?\n\n` +
      `· 重推 sing-box 配置\n` +
      `· 重建这台机器名下【全部】gost 转发服务(所有线路、所有车友)\n\n` +
      `重建期间这台机器上的端口会短暂中断;线路参数不变,只是把机器上跑的服务按库里重铺一遍。\n\n` +
      `重推完会自动重测一次三网线路标签(电信/联通/移动档次)。`
    )) return;

    setRepushing(node.id);
    try {
      const res = await pushNodeConfig(node.id);
      if (res.code === 0) {
        const okN = res.data?.forwardOk ?? res.data?.forwardTotal ?? 0;
        const badN = res.data?.forwardFail ?? 0;
        // 端口校验结果:forwardVerified = 真在监听的条数(null = 老节点不支持,跳过校验),
        // forwardMissing = 补推一次之后仍然没起来的端口
        const verified = res.data?.forwardVerified;
        const missing: number[] = Array.isArray(res.data?.forwardMissing) ? res.data.forwardMissing : [];
        if (missing.length > 0) {
          toast(`「${node.name}」推了 ${okN} 条,但有 ${missing.length} 条没建成:端口 ${missing.join('、')}。再点一次「重推」试试`,
            { icon: '⚠️', duration: 12000 });
        } else if (badN > 0) {
          toast(`已重推 ${okN} 条转发,${badN} 条失败(机器可能离线)`, { icon: '⚠️', duration: 8000 });
        } else if (typeof verified === 'number') {
          toast.success(`${verified} 条全部建成(端口逐个校验过)`);
        } else {
          // 老节点(1.2.7)不认识回报命令:跳过校验,按老样子报条数
          toast.success(`已重推 ${okN} 条转发`);
        }
        // 后端在重推成功后顺手触发了三网线路检测(异步,几十秒)。这里补一句,
        // 免得用户以为标签没变就再点一次重推。
        if (res.data?.lineDetect === "started") {
          toast("线路标签已在重测,约 1 分钟后自动更新", { icon: "📡", duration: 6000 });
        }
      } else {
        toast.error(res.msg || '重推失败');
      }
    } catch (error) {
      toast.error('重推失败');
    } finally {
      setRepushing(null);
    }
  };

  // 安装命令相关状态
  const [installCommandModal, setInstallCommandModal] = useState(false);
  const [installCommand, setInstallCommand] = useState('');
  const [currentNodeName, setCurrentNodeName] = useState('');

  // 「指向这台机器」:把这台机器的连接域名在 Cloudflare 上的 A 记录指到它当前的 IP。
  // 换机器/换 IP 时不用再去 Cloudflare 网页上改,车友的订阅完全不用动。
  const [pointNode, setPointNode] = useState<Node | null>(null);
  const [pointAccounts, setPointAccounts] = useState<any[]>([]);
  const [pointZones, setPointZones] = useState<any[]>([]);
  const [pointAccountId, setPointAccountId] = useState<number | null>(null);
  const [pointDomain, setPointDomain] = useState('');
  const [pointLoading, setPointLoading] = useState(false);
  const [pointSaving, setPointSaving] = useState(false);
  // 「换 IP」:要改成的新 IP(默认填当前 IP;确认时先改节点 IP,再把域名 A 记录指过去)
  const [pointNewIp, setPointNewIp] = useState('');

  // 这台机器当前用哪个 IP 对外:入口IP 取第一个(多 IP 时第一个才是主用),没填才退回服务器IP
  const nodePointIp = (node: Node | null): string => {
    if (!node) return '';
    return (node.ip || '').split(',')[0].trim() || (node.serverIp || '').trim();
  };

  const openPoint = async (node: Node) => {
    setPointNode(node);
    setPointDomain((node.domain || '').trim());
    setPointNewIp(nodePointIp(node));
    setPointAccountId(null);
    setPointZones([]);
    setPointLoading(true);
    try {
      const res = await getDnsAccounts();
      if (res.code === 0) {
        const list = res.data || [];
        setPointAccounts(list);
        if (list.length) setPointAccountId(list[0].id);
      } else {
        setPointAccounts([]);
        toast.error(res.msg || '加载 Cloudflare 账号失败');
      }
    } catch (error) {
      setPointAccounts([]);
      toast.error('加载 Cloudflare 账号失败');
    } finally {
      setPointLoading(false);
    }
  };

  // 选了账号就把它下面的域名拉来,让用户直接选(也可以手输子域名)
  useEffect(() => {
    if (!pointNode || !pointAccountId) {
      setPointZones([]);
      return;
    }
    let alive = true;
    getDnsZones(pointAccountId)
      .then((res) => {
        if (alive && res.code === 0) setPointZones(res.data || []);
      })
      .catch(() => {
        // 拿不到域名不影响手输,静默即可
      });
    return () => {
      alive = false;
    };
  }, [pointNode, pointAccountId]);

  const handlePointSave = async () => {
    if (!pointNode) return;
    if (!pointAccountId) return toast.error('先选一个 Cloudflare 账号');
    const domain = pointDomain.trim();
    if (!domain || !domain.includes('.')) return toast.error('请填完整域名,如 hk.example.com');
    const oldIp = nodePointIp(pointNode);
    const newIp = (pointNewIp || '').trim();
    if (!newIp) return toast.error('请填新的 IP');
    setPointSaving(true);
    try {
      // ① IP 变了才改节点(填回原值 = 只重指 DNS,不动机器记录)
      if (newIp !== oldIp) {
        const upd = await updateNode({
          id: pointNode.id,
          name: pointNode.name,
          ip: newIp,
          serverIp: newIp,
          domain: pointNode.domain || '',
          portSta: pointNode.portSta,
          portEnd: pointNode.portEnd,
          http: pointNode.http,
          tls: pointNode.tls,
          socks: pointNode.socks,
          ipv6Sub: pointNode.ipv6Sub,
        } as any);
        if (upd.code !== 0) {
          toast.error(upd.msg || '改面板 IP 失败,没有动 DNS');
          return;
        }
      }
      // ② 再把域名 A 记录指到新 IP
      const res = await pointDnsRecord(pointAccountId, domain, newIp);
      if (res.code === 0) {
        toast.success(`已换 IP:${oldIp || '(空)'} → ${newIp},${domain} 已指过去`);
        setPointNode(null);
        loadNodes();
      } else {
        toast.error(newIp !== oldIp ? '面板 IP 已改,但 DNS 没改成功:' + (res.msg || '') : (res.msg || '改 DNS 失败'));
      }
    } catch (error) {
      toast.error('换 IP 失败');
    } finally {
      setPointSaving(false);
    }
  };
  
  const websocketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const maxReconnectAttempts = 5;

  useEffect(() => {
    loadNodes();
    loadAgentVersion();
    initWebSocket();
    
    return () => {
      closeWebSocket();
    };
  }, []);

  /**
   * 面板认为的「节点端最新版本」。拿不到就不提示升级(版本号仍是灰的,和以前一样只显示版本)。
   * 后端读不到 GitHub 时会用 vite_config 里缓存的值,再没有才用代码里的兜底值。
   */
  const loadAgentVersion = async () => {
    try {
      const res: any = await getAgentVersion();
      if (res.code === 0 && res.data) {
        if (res.data.latest) setAgentLatest(String(res.data.latest));
        if (res.data.min) setAgentMin(String(res.data.min));
      }
    } catch (error) {
      // 拿不到就不显示升级入口,不影响页面
    }
  };

  /**
   * 卡片上的监控区(CPU/内存/硬盘/流量/网速/累计/三网)全部来自 /monitor/overview。
   * 拉不到就保持空 map —— 卡片只少这一块,不报错、不留空卡片。
   *
   * 三网按 scope 过滤:转发机卡片只认 card / both。监控页新增的目标(scope=monitor)
   * 数据也在同一份 overview 里,但不能出现在这张卡片上 —— 两个页面彻底独立。
   */
  const loadMonitorData = async () => {
    try {
      const res: any = await getMonitorOverview();
      if (res.code === 0) {
        const map: Record<number, MonitorNode> = {};
        for (const n of (res.data || [])) {
          const m = n as MonitorNode;
          m.probes = (m.probes || []).filter((pb) => pb.scope !== "monitor");
          map[Number(n.id)] = m;
        }
        setMonitorById(map);
      }
    } catch {
      // 监控服务挂了不影响转发机页其它功能
    }
  };

  /** 监控设置里的「显示哪些模块」开关;拿不到按默认全开 */
  const loadShowSettings = async () => {
    try {
      const res: any = await getMonitorSettings();
      if (res.code === 0 && res.data) setShowSettings(res.data);
    } catch {
      // 同上
    }
  };

  /** 地区下拉的「常用」权重;拿不到就只有「全部」一组 */
  const loadRegionUsage = async () => {
    try {
      const res: any = await getRegionUsage();
      if (res.code === 0) setRegionUsage(Array.isArray(res.data) ? res.data : []);
    } catch {
      // 只影响排序
    }
  };

  /** 转发机页自己的延迟目标(scope = card / both);监控页独有的(scope=monitor)不列出来 */
  const loadCardTargets = async () => {
    try {
      const res: any = await getProbeTargets();
      if (res.code === 0) {
        setCardTargets((res.data || []).filter((t: any) => t.scope !== 'monitor'));
      }
    } catch {
      // 拿不到就显示空列表,不影响卡片
    }
  };

  /** 打开「显示设置」弹窗:每次重新拉一遍目标,别拿旧列表 */
  const openCardDisplay = () => {
    loadCardTargets();
    setCardDisplayOpen(true);
  };

  /**
   * 转发机页的显示开关(card_*):本地状态立刻改 → 卡片马上重渲染,同时写库。
   * 和监控页的 show_* 完全两套,互不影响。
   */
  const toggleCardShow = async (key: string, on: boolean) => {
    const v = on ? '1' : '0';
    setShowSettings((prev) => ({ ...(prev || {}), [key]: v }));
    try {
      const res: any = await saveMonitorSettings({ [key]: v });
      if (res.code !== 0) {
        toast.error(res.msg || '保存失败');
        loadShowSettings();
      }
    } catch {
      toast.error('保存失败,请重试');
      loadShowSettings();
    }
  };

  const saveCardTarget = async () => {
    const t = cardTargetEdit;
    if (!t) return;
    if (!String(t.name || '').trim()) return toast.error('名称不能为空');
    if (!String(t.host || '').trim()) return toast.error('地址不能为空');
    setCardSaving(true);
    try {
      const res: any = await saveProbeTarget({ ...t, scope: t.scope || 'card' });
      if (res.code === 0) {
        toast.success('已保存,在线的转发机 5 分钟内出数据');
        setCardTargetEdit(null);
        loadCardTargets();
        loadMonitorData();
      } else {
        toast.error(res.msg || '保存失败');
      }
    } catch {
      toast.error('保存失败,请重试');
    } finally {
      setCardSaving(false);
    }
  };

  const removeCardTarget = async (t: any) => {
    try {
      const res: any = await deleteProbeTarget(t.id, 'card');
      if (res.code === 0) {
        if (res.data?.demotedTo === 'monitor') {
          toast.success('这条目标是两个页面共用的,已改为只在监控页显示(没有真删)');
        } else {
          toast.success('已删除');
        }
        loadCardTargets();
        loadMonitorData();
      } else {
        toast.error(res.msg || '删除失败');
      }
    } catch {
      toast.error('删除失败,请重试');
    }
  };

  // 监控数据 30 秒刷一次(和监控页一个节奏),显示开关只在进页面时读一次
  useEffect(() => {
    loadShowSettings();
    loadRegionUsage();
    loadMonitorData();
    const timer = setInterval(loadMonitorData, 30000);
    return () => clearInterval(timer);
  }, []);

  // 转发机列表
  const loadNodes = async () => {
    setLoading(true);
    getInboundList()
      .then((ib: any) => {
        if (ib.code === 0) {
          const list: any[] = ib.data || [];
          setInboundNodeIds(new Set(list.map((x: any) => x.nodeId)));
          // 清空确认弹窗要报「N 条直连 / M 条中转」:直连一条入站就是一条线路,
          // 中转按机器 × 落地算一条(同一落地下的多个协议算一条)
          const counts: Record<number, { direct: number; relay: number }> = {};
          const relayLandings: Record<number, Set<number>> = {};
          for (const x of list) {
            const nid = Number(x.nodeId);
            if (!nid) continue;
            if (!counts[nid]) counts[nid] = { direct: 0, relay: 0 };
            if (x.landingId === null || x.landingId === undefined) {
              counts[nid].direct += 1;
            } else {
              if (!relayLandings[nid]) relayLandings[nid] = new Set<number>();
              relayLandings[nid].add(Number(x.landingId));
            }
          }
          for (const k of Object.keys(relayLandings)) {
            counts[Number(k)].relay = relayLandings[Number(k)].size;
          }
          setLineCounts(counts);
        }
      })
      .catch(() => {});
    try {
      const res = await getNodeList();
      if (res.code === 0) {
        setNodeList(res.data.map((node: any) => ({
          ...node,
          connectionStatus: node.status === 1 ? 'online' : 'offline',
          systemInfo: null,
          copyLoading: false
        })));
      } else {
        toast.error(res.msg || '加载转发机列表失败');
      }
    } catch (error) {
      toast.error('网络错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  // 初始化WebSocket连接
  const initWebSocket = () => {
    if (websocketRef.current && 
        (websocketRef.current.readyState === WebSocket.OPEN || 
         websocketRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }
    
    if (websocketRef.current) {
      closeWebSocket();
    }
    
    // 构建WebSocket URL，使用axios的baseURL
    const baseUrl = axios.defaults.baseURL || (import.meta.env.VITE_API_BASE ? `${import.meta.env.VITE_API_BASE}/api/v1/` : '/api/v1/');
    const wsUrl = baseUrl.replace(/^http/, 'ws').replace(/\/api\/v1\/$/, '') + `/system-info?type=0&secret=${localStorage.getItem('token')}`;
    
    try {
      websocketRef.current = new WebSocket(wsUrl);
      
      websocketRef.current.onopen = () => {
        reconnectAttemptsRef.current = 0;
      };
      
      websocketRef.current.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          handleWebSocketMessage(data);
        } catch (error) {
          // 解析失败时不输出错误信息
        }
      };
      
      websocketRef.current.onerror = () => {
        // WebSocket错误时不输出错误信息
      };
      
      websocketRef.current.onclose = () => {
        websocketRef.current = null;
        attemptReconnect();
      };
    } catch (error) {
      attemptReconnect();
    }
  };

  // 处理WebSocket消息
  const handleWebSocketMessage = (data: any) => {
    const { id, type, data: messageData } = data;
    
    if (type === 'status') {
      setNodeList(prev => prev.map(node => {
        if (node.id == id) {
          return {
            ...node,
            connectionStatus: messageData === 1 ? 'online' : 'offline',
            systemInfo: messageData === 0 ? null : node.systemInfo
          };
        }
        return node;
      }));
    } else if (type === 'info') {
      setNodeList(prev => prev.map(node => {
        if (node.id == id) {
          try {
            let systemInfo;
            if (typeof messageData === 'string') {
              systemInfo = JSON.parse(messageData);
            } else {
              systemInfo = messageData;
            }
            
            const currentUpload = parseInt(systemInfo.bytes_transmitted) || 0;
            const currentDownload = parseInt(systemInfo.bytes_received) || 0;
            const currentUptime = parseInt(systemInfo.uptime) || 0;
            
            let uploadSpeed = 0;
            let downloadSpeed = 0;
            
            if (node.systemInfo && node.systemInfo.uptime) {
              const timeDiff = currentUptime - node.systemInfo.uptime;
              
              if (timeDiff > 0 && timeDiff <= 10) {
                const lastUpload = node.systemInfo.uploadTraffic || 0;
                const lastDownload = node.systemInfo.downloadTraffic || 0;
                
                const uploadDiff = currentUpload - lastUpload;
                const downloadDiff = currentDownload - lastDownload;
                
                const uploadReset = currentUpload < lastUpload;
                const downloadReset = currentDownload < lastDownload;
                
                if (!uploadReset && uploadDiff >= 0) {
                  uploadSpeed = uploadDiff / timeDiff;
                }
                
                if (!downloadReset && downloadDiff >= 0) {
                  downloadSpeed = downloadDiff / timeDiff;
                }
              }
            }
            
            // 节点上报的公网 IPv6(系统信息里的 ipv6_addrs)。后端也会把第一个自动写进库里的
            // server_ipv6,但页面开着时这里直接跟着上报走,免得「有地址却一直显示没有」得手动刷新。
            // 老版本节点/没有公网 v6 时整个字段不带(omitempty),这时保持原值不动。
            const reportedV6: string[] | null = Array.isArray(systemInfo.ipv6_addrs)
              ? systemInfo.ipv6_addrs
                  .filter((x: any) => typeof x === 'string' && x.trim())
                  .map((x: string) => x.trim())
              : null;
            const v6Patch = reportedV6
              ? {
                  reportedIpv6: reportedV6,
                  // 库里已有地址(车主手填或之前自动填的)就不覆盖,和后端「只在空的时候填」一个口径
                  serverIpv6: (node.serverIpv6 || '').trim() || reportedV6[0] || node.serverIpv6,
                }
              : {};

            return {
              ...node,
              ...v6Patch,
              connectionStatus: 'online',
              // 节点在系统信息里顺带上报 sing-box 状态,这里实时更新
              singboxRunning: typeof systemInfo.singbox_running === 'boolean'
                ? systemInfo.singbox_running
                : node.singboxRunning,
              systemInfo: {
                cpuUsage: parseFloat(systemInfo.cpu_usage) || 0,
                memoryUsage: parseFloat(systemInfo.memory_usage) || 0,
                uploadTraffic: currentUpload,
                downloadTraffic: currentDownload,
                uploadSpeed: uploadSpeed,
                downloadSpeed: downloadSpeed,
                uptime: currentUptime
              }
            };
          } catch (error) {
            return node;
          }
        }
        return node;
      }));
    }
  };

  // 尝试重新连接
  const attemptReconnect = () => {
    if (reconnectAttemptsRef.current < maxReconnectAttempts) {
      reconnectAttemptsRef.current++;
      
      reconnectTimerRef.current = setTimeout(() => {
        initWebSocket();
      }, 3000 * reconnectAttemptsRef.current);
    }
  };

  // 关闭WebSocket连接
  const closeWebSocket = () => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    
    reconnectAttemptsRef.current = 0;
    
    if (websocketRef.current) {
      websocketRef.current.onopen = null;
      websocketRef.current.onmessage = null;
      websocketRef.current.onerror = null;
      websocketRef.current.onclose = null;
      
      if (websocketRef.current.readyState === WebSocket.OPEN || 
          websocketRef.current.readyState === WebSocket.CONNECTING) {
        websocketRef.current.close();
      }
      
      websocketRef.current = null;
    }
    
    setNodeList(prev => prev.map(node => ({
      ...node,
      connectionStatus: 'offline',
      systemInfo: null
    })));
  };


  
  // 格式化速度
  const formatSpeed = (bytesPerSecond: number): string => {
    if (bytesPerSecond === 0) return '0 B/s';
    
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];
    const i = Math.floor(Math.log(bytesPerSecond) / Math.log(k));
    
    return parseFloat((bytesPerSecond / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // 格式化流量
  const formatTraffic = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // 卡片 / 列表上显示的主 IP:入口IP 取第一个(多 IP 时第一个才是主用),没填才退回服务器IP
  const nodeMainIp = (node: Node): string =>
    (node.ip || '').split(',')[0].trim() || (node.serverIp || '').trim() || '-';

  // 入口IP 除第一个外还有几个(多 IP 时标个 +N,信息不丢)
  const nodeIpExtra = (node: Node): number =>
    (node.ip || '').split(',').map(x => x.trim()).filter(Boolean).length - 1;

  // CPU / 内存:离线或还没上报系统信息就显示 -
  const usageValue = (node: Node, kind: 'cpu' | 'memory'): number => {
    if (node.connectionStatus !== 'online' || !node.systemInfo) return 0;
    return kind === 'cpu' ? node.systemInfo.cpuUsage : node.systemInfo.memoryUsage;
  };

  const usageText = (node: Node, kind: 'cpu' | 'memory'): string =>
    node.connectionStatus === 'online' && node.systemInfo ? `${usageValue(node, kind).toFixed(1)}%` : '-';

  // IPv6 小 Chip 上的悬浮说明:原来卡片里那一大块文字压进 title,信息不丢
  const ipv6Hint = (node: Node): string => {
    const on = node.ipv6Dual === 1;
    const sub = node.ipv6Sub === 2 ? '只出 IPv6' : node.ipv6Sub === 1 ? 'IPv4 + IPv6' : '只出 IPv4';
    const offTip = (node.ipv6Sub === 1 || node.ipv6Sub === 2) && (node.ipv6Dual !== 1 || !node.serverIpv6)
      ? (node.ipv6Dual !== 1 ? '(未开启 IPv6,暂时只出 IPv4)' : '(没有公网 IPv6 地址,暂时只出 IPv4)')
      : '';
    const hasV6 = node.ipv6Dual === 1 || !!node.serverIpv6 || (node.reportedIpv6 || []).length > 0;
    const lines = [
      on ? '已开启 IPv6:IPv4 和 IPv6 都收' : '未开启 IPv6:只收 IPv4',
      `公网 IPv6:${v6Addr(node) || '没有(未填,节点也没上报)'}`,
      `订阅里出:${sub}${offTip}(在「编辑」里改)`,
    ];
    // canSwitchListen:true/false = 节点上报过;null/undefined = 离线或面板刚重启还没收到上报,不能说「太旧」
    if (node.canSwitchListen === false) {
      lines.push(hasV6 ? '节点程序太旧,先升级节点程序(v14)' : '开关 IPv6 需节点程序 v14');
    } else if (node.canSwitchListen == null) {
      lines.push(node.connectionStatus === 'online' ? '等节点上报版本,稍后刷新页面' : (hasV6 ? '节点离线,上线后才能开关 IPv6' : '节点离线'));
    }
    return lines.join('\n');
  };

  // 搜索:机器名 / 入口IP / 服务器IP,大小写不敏感
  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return nodeList;
    return nodeList.filter(node =>
      (node.name || '').toLowerCase().includes(q) ||
      (node.ip || '').toLowerCase().includes(q) ||
      (node.serverIp || '').toLowerCase().includes(q)
    );
  }, [nodeList, search]);

  // 视图偏好落盘;存不了时(隐私模式)忽略,不影响用
  useEffect(() => {
    try {
      localStorage.setItem(NODE_VIEW_KEY, viewMode);
    } catch {
      // 忽略
    }
  }, [viewMode]);

  // 这台机器到底有没有 IPv6 地址(和「开没开双栈监听」是两回事):
  //   ① 库里存的 server_ipv6(车主手填,或节点上报后后端自动写进去的)
  //   ② 节点这次上报的公网 v6(reportedIpv6,不入库,面板刚重启还没落库时靠它兜底)
  // 两个都没有才算没有。Chip 上的 ●/○ 仍然只表示双栈开没开;卡片副行直接显示完整地址
  const v6Addr = (node: Node): string =>
    (node.serverIpv6 || '').trim()
    || (node.reportedIpv6 || []).map(x => (x || '').trim()).find(Boolean)
    || '';

  // 列表里的「⋯」菜单分发:key → 原来那些 handler(handler 本身一个没改)
  const runRowAction = (key: string, node: Node) => {
    switch (key) {
      case 'monitor':
        setMonitorNode(node);
        break;
      case 'repush':
        handleRepush(node);
        break;
      case 'point':
        openPoint(node);
        break;
      case 'ipv6':
        setIpv6Confirm({ node, enable: node.ipv6Dual !== 1 });
        break;
      case 'stop':
        handleStop(node);
        break;
      case 'delete':
        handleDelete(node);
        break;
      default:
        break;
    }
  };

  // 节点版本号:统一带个 v(节点上报的有的带 v 有的不带,别出现 vv1.2.7)
  const versionText = (node: Node): string => {
    const v = (node.version || '').trim();
    if (!v) return '未知';
    return v.startsWith('v') || v.startsWith('V') ? v : `v${v}`;
  };

  // 按 . 分段比版本(和后端 GostVersionService.compare 一个口径):a>b 返回正数
  const compareVersion = (a: string, b: string): number => {
    const x = (a || '').replace(/[^0-9.]/g, '').split('.');
    const y = (b || '').replace(/[^0-9.]/g, '').split('.');
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const p = Number.parseInt(x[i] || '0', 10) || 0;
      const q = Number.parseInt(y[i] || '0', 10) || 0;
      if (p !== q) return p - q;
    }
    return 0;
  };

  // 这台机器要不要提示升级:面板不知道最新版本(agentLatest 空)时一律不提示 ——
  // 宁可少提示,也不能把「读不到 GitHub」变成一堆假的可升级按钮
  const versionOutdated = (node: Node): boolean => {
    const v = (node.version || '').trim();
    if (!v || !agentLatest) return false;
    return compareVersion(v, agentLatest) < 0;
  };

  // 这台机器能不能「自己升级」:1.3.0 起节点端才认识 UpdateSelf 命令。
  // 低于这个版本的(比如现在的 1.2.7)点版本号只能提示「用安装命令重装一次」——
  // 装到 1.3.0 以后就永远走升级按钮,不用再人工重装。
  const canSelfUpdate = (node: Node): boolean => {
    const v = (node.version || '').trim();
    if (!v) return false;
    const min = agentMin || agentLatest;
    if (!min) return false;
    return compareVersion(v, min) >= 0;
  };

  // 版本号小 Chip:最新 = 灰色不可点;旧 = 橙色带 ↑,点了弹确认去升级(节点端自更新)
  const renderVersionChip = (node: Node) => {
    const outdated = versionOutdated(node);
    const busy = upgrading === node.id;
    const selfUpdate = canSelfUpdate(node);
    const hint = !outdated
      ? (node.version
        ? `节点端版本 ${versionText(node)}${agentLatest && compareVersion(node.version, agentLatest) >= 0 ? '(已是最新)' : ''}`
        : '节点还没上报版本(离线或刚连上)')
      : selfUpdate
        ? `节点端 ${versionText(node)} 可以升级到 v${agentLatest}:点一下让这台机器自己下载新程序并重启(不用重装、不用 SSH)。\n升级期间这台机器上的线路会中断十几秒。`
        : `节点端 ${versionText(node)} 太旧,不能自己升级(自更新要 ${agentMin || '1.3.0'} 及以上)。\n点这里看怎么重装一次(重装完以后就能在面板里一键升级了)。`;
    return (
      <Button
        size="sm"
        variant="flat"
        color={outdated ? 'warning' : 'default'}
        className="min-w-0 min-h-6 h-6 px-2 text-[11px] gap-0.5 tabular-nums"
        isDisabled={!outdated || busy}
        isLoading={busy}
        title={hint}
        onPress={() => { if (outdated && !busy) setVersionConfirm(node); }}
      >
        {versionText(node)}{outdated ? <span className="text-[10px] leading-none">↑</span> : null}
      </Button>
    );
  };

  // 速度 / 流量渲染成「数字 + 单位」两段:数字定宽右对齐、单位定宽左对齐,
  // 这样上传/下载/上行/下行 四个数字上下左右都对齐,一眼能比大小(列表和卡片共用)
  const sizeCell = (text: string, tone = '') => {
    const cut = text.lastIndexOf(' ');
    const num = cut < 0 ? text : text.slice(0, cut);
    const unit = cut < 0 ? '' : text.slice(cut + 1);
    return (
      <span className="inline-flex items-baseline">
        <span className={`w-13 text-right font-mono tabular-nums text-xs ${tone}`}>{num}</span>
        <span className="w-7 pl-0.5 text-left text-[11px] text-default-400">{unit}</span>
      </span>
    );
  };

  // 验证IP地址格式
  const validateIp = (ip: string): boolean => {
    if (!ip || !ip.trim()) return false;
    
    const trimmedIp = ip.trim();
    
    // IPv4格式验证
    const ipv4Regex = /^(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    
    // IPv6格式验证
    const ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
    
    if (ipv4Regex.test(trimmedIp) || ipv6Regex.test(trimmedIp) || trimmedIp === 'localhost') {
      return true;
    }
    
    // 验证域名格式
    if (/^\d+$/.test(trimmedIp)) return false;
    
    const domainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?)+$/;
    const singleLabelDomain = /^[a-zA-Z][a-zA-Z0-9\-]{0,62}$/;
    
    return domainRegex.test(trimmedIp) || singleLabelDomain.test(trimmedIp);
  };

  // 表单验证
  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};
    
    if (!form.name.trim()) {
      newErrors.name = '请输入转发机名称';
    } else if (form.name.trim().length < 2) {
      newErrors.name = '转发机名称长度至少2位';
    } else if (form.name.trim().length > 50) {
      newErrors.name = '转发机名称长度不能超过50位';
    }
    
    if (!form.ipString.trim()) {
      newErrors.ipString = '请输入入口IP地址';
    } else {
      const ips = form.ipString.split('\n').map(ip => ip.trim()).filter(ip => ip);
      if (ips.length === 0) {
        newErrors.ipString = '请输入至少一个有效IP地址';
      } else {
        for (let i = 0; i < ips.length; i++) {
          if (!validateIp(ips[i])) {
            newErrors.ipString = `第${i + 1}行IP地址格式错误: ${ips[i]}`;
            break;
          }
        }
      }
    }
    
    if (!form.serverIp.trim()) {
      newErrors.serverIp = '请输入服务器IP地址';
    } else if (!validateIp(form.serverIp.trim())) {
      newErrors.serverIp = '请输入有效的IPv4、IPv6地址或域名';
    }

    // 连接域名是可选的:留空表示用 IP,填了才校验格式(且必须是域名,填 IP 没意义)
    const domain = form.domain.trim();
    if (domain) {
      if (/^[\d.]+$/.test(domain) || domain.includes(':') || domain.includes('/')) {
        newErrors.domain = '这里只填域名,别填 IP、端口或带 http://';
      } else if (!validateIp(domain)) {
        newErrors.domain = '域名格式不对,如 hk.example.com';
      }
    }

    const v6 = form.serverIpv6.trim();
    if (v6 && (!v6.includes(':') || !/^[0-9a-fA-F:]+$/.test(v6))) {
      newErrors.serverIpv6 = '这里只填 IPv6 地址,如 2001:db8::1,不带方括号和端口';
    }

    if (!form.portSta || form.portSta < 1 || form.portSta > 65535) {
      newErrors.portSta = '端口范围必须在1-65535之间';
    }
    
    if (!form.portEnd || form.portEnd < 1 || form.portEnd > 65535) {
      newErrors.portEnd = '端口范围必须在1-65535之间';
    } else if (form.portEnd < form.portSta) {
      newErrors.portEnd = '结束端口不能小于起始端口';
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // 新增转发机
  const handleAdd = () => {
    setDialogTitle('新增中转机器');
    setIsEdit(false);
    setDialogVisible(true);
    resetForm();
    setProtocolDisabled(true);
    setProtocolDisabledReason('转发机未在线，等待转发机上线后再设置');
  };

  /** 到期日:后端正常给 "2027-01-31";老版本 Jackson 可能给 [2027,1,31],两种都认 */
  const dateText = (v: unknown): string => {
    if (Array.isArray(v)) {
      const [y, m, d] = v as number[];
      if (!y || !m || !d) return '';
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return typeof v === 'string' ? v.slice(0, 10) : '';
  };

  // 编辑转发机
  const handleEdit = (node: Node) => {
    setDialogTitle('编辑中转机器');
    setIsEdit(true);
    setEditTab('basic');
    setForm({
      id: node.id,
      name: node.name,
      ipString: node.ip ? node.ip.split(',').map(ip => ip.trim()).join('\n') : '',
      serverIp: node.serverIp || '',
      domain: node.domain || '',
      serverIpv6: node.serverIpv6 || '',
      ipv6Sub: node.ipv6Sub === 1 || node.ipv6Sub === 2 ? node.ipv6Sub : 0,
      portSta: node.portSta,
      portEnd: node.portEnd,
      http: typeof node.http === 'number' ? node.http : 1,
      tls: typeof node.tls === 'number' ? node.tls : 1,
      socks: typeof node.socks === 'number' ? node.socks : 1,
      // 老数据里的 eu(旧「欧洲·其他」)读进表单先归到 other,保存时顺手迁移掉
      region: node.region === 'eu' ? 'other' : (node.region || ''),
      expireDate: dateText(node.expireDate),
      quotaGb: node.quotaGb ? String(node.quotaGb) : '',
      resetDay: String(node.resetDay || 1),
      trafficMode: node.trafficMode || 'both',
      publicShow: node.publicShow !== 0,
      publicName: node.publicName || ''
    });
    // 地区输入框显示中文名(国旗是下拉里的图标,不放 emoji)
    setRegionInput(node.region && node.region !== 'eu' ? regionLabel(node.region) : (node.region === 'eu' ? regionLabel('other') : ''));
    const offline = node.connectionStatus !== 'online';
    setProtocolDisabled(offline);
    setProtocolDisabledReason(offline ? '转发机未在线，等待转发机上线后再设置' : '');
    setDialogVisible(true);
  };

  // 删除转发机
  const handleDelete = (node: Node) => {
    setNodeToDelete(node);
    setDeleteConfirmText('');
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!nodeToDelete) return;
    if (deleteConfirmText.trim() !== '删除') return;
    
    setDeleteLoading(true);
    try {
      const res = await deleteNode(nodeToDelete.id);
      if (res.code === 0) {
        toast.success('删除成功');
        setNodeList(prev => prev.filter(n => n.id !== nodeToDelete.id));
        setDeleteModalOpen(false);
        setNodeToDelete(null);
      } else {
        toast.error(res.msg || '删除失败');
      }
    } catch (error) {
      toast.error('网络错误，请重试');
    } finally {
      setDeleteLoading(false);
    }
  };

  // 「停服」:三个档位。点按钮先选档位(第 1 步),再二次确认(第 2 步)才真的调接口
  const handleStop = (node: Node) => {
    setStopTarget(node);
    setStopMode('stop');
    setStopStep(1);
  };

  const stopModeLabel = (mode: 'stop' | 'node'): string =>
    mode === 'stop' ? '停止服务' : mode === 'node' ? '清空本机数据' : '清空本机和面板全部数据';

  const confirmStop = async () => {
    const node = stopTarget;
    if (!node || stopLoading) return;

    setStopLoading(true);
    try {
      const res: any = await stopNode(node.id, stopMode);
      if (res.code === 0) {
        const d = res.data || {};
        if (stopMode === 'stop') {
          const bad = Number(d.forwardFailed ?? 0);
          if (bad > 0) {
            toast(`「${node.name}」已停止服务,但有 ${bad} 条转发没关掉(见面板日志),建议再点一次`, { icon: '⚠️', duration: 8000 });
          } else {
            toast.success(`「${node.name}」已停止服务:关了 ${d.forwardClosed ?? 0} 条转发、协议已停;面板数据一条没删,点「重推」就能恢复`);
          }
        } else if (stopMode === 'node') {
          toast.success(`「${node.name}」本机数据已清空(/etc/gost 已删除),面板里的线路/分配/转发全部保留,可以直接迁到新机器`);
        } else {
          const parts = [
            `协议 ${d.inboundDeleted ?? 0} 条`,
            `分配 ${d.inboundUserDeleted ?? 0} 条`,
            `线路 ${d.inboundLineDeleted ?? 0} 条`,
            `转发 ${d.forwardDeleted ?? 0} 条`,
            `隧道 ${d.tunnelDeleted ?? 0} 条`,
          ];
          const errs: string[] = Array.isArray(d.errors) ? d.errors : [];
          if (errs.length) {
            toast(`「${node.name}」已清空(本机 + 面板:${parts.join('、')}),但有 ${errs.length} 项没做成,看面板日志`,
              { icon: '⚠️', duration: 10000 });
          } else {
            toast.success(`「${node.name}」已清空(本机 + 面板:${parts.join('、')})`);
          }
        }
        setStopTarget(null);
        setStopStep(1);
        loadNodes();
      } else {
        toast.error(res.msg || '停服失败');
      }
    } catch (error) {
      toast.error('网络错误,请刷新页面确认这台机器当前还剩什么');
    } finally {
      setStopLoading(false);
    }
  };

  // 点橙色的版本号:确认后让节点自己升级(UpdateSelf)
  const confirmUpgrade = async () => {
    const node = versionConfirm;
    if (!node || upgrading === node.id) return;

    setUpgrading(node.id);
    try {
      const res: any = await updateNodeSelf(node.id);
      if (res.code === 0) {
        const to = res.data?.to ? `v${res.data.to}` : '新版本';
        toast.success(`「${node.name}」正在升级到 ${to}:机器自己下载并重启,约 10~30 秒后自动上线`, { duration: 8000 });
        setVersionConfirm(null);
        // 节点重启 + 重连 + 新版重新上报要几秒,8 秒后刷新列表看版本号
        setTimeout(() => {
          loadNodes();
          setUpgrading(null);
        }, 8000);
      } else {
        toast.error(res.msg || '升级失败');
        setUpgrading(null);
      }
    } catch (error) {
      toast.error('升级请求失败');
      setUpgrading(null);
    }
  };

  // 兼容 http(非安全上下文)的复制:见 @/utils/clipboard
  const copyText = (text: string): Promise<boolean> => copyTextToClipboard(text);

  // 复制安装命令
  const handleCopyInstallCommand = async (node: Node) => {
    setNodeList(prev => prev.map(n => 
      n.id === node.id ? { ...n, copyLoading: true } : n
    ));
    
    try {
      let res = await getNodeInstallCommand(node.id);
      // 面板地址(网站配置的 ip)没设时,自动用当前访问域名 + 后端默认口 6365 填好再重试,
      // 免得用户手配或手打命令(手打易带 http:// 导致节点离线)
      if (res.code !== 0 && String(res.msg || "").includes("ip")) {
        await updateConfig("ip", `${window.location.hostname}:6365`);
        res = await getNodeInstallCommand(node.id);
      }
      if (res.code === 0 && res.data) {
        if (await copyText(res.data)) {
          toast.success('安装命令已复制到剪贴板');
        } else {
          // 复制失败，显示安装命令模态框让用户手动选择
          setInstallCommand(res.data);
          setCurrentNodeName(node.name);
          setInstallCommandModal(true);
        }
      } else {
        toast.error(res.msg || '获取安装命令失败');
      }
    } catch (error) {
      toast.error('获取安装命令失败');
    } finally {
      setNodeList(prev => prev.map(n => 
        n.id === node.id ? { ...n, copyLoading: false } : n
      ));
    }
  };

  // 手动复制安装命令
  const handleManualCopy = async () => {
    if (await copyText(installCommand)) {
      toast.success('安装命令已复制到剪贴板');
      setInstallCommandModal(false);
    } else {
      toast.error('复制失败，请手动选择文本复制');
    }
  };

  // 提交表单
  const handleSubmit = async () => {
    if (!validateForm()) return;
    
    setSubmitLoading(true);
    
    try {
      const ipString = form.ipString
        .split('\n')
        .map(ip => ip.trim())
        .filter(ip => ip)
        .join(',');
        
      // 校验时 trim 过,提交时也要 trim:粘贴带出的空格会进库,拼出的链接里多一个空格,客户端导不进去
      const serverIp = form.serverIp.trim();
      const submitData = {
        ...form,
        serverIp,
        domain: form.domain.trim(),
        serverIpv6: form.serverIpv6.trim(),
        ip: ipString
      };
      delete (submitData as any).ipString;
      
      const apiCall = isEdit ? updateNode : createNode;
      const data = isEdit ? submitData : { 
        name: form.name, 
        ip: ipString,
        serverIp,
        domain: form.domain.trim(),
        portSta: form.portSta,
        portEnd: form.portEnd,
        http: form.http,
        tls: form.tls,
        socks: form.socks
      };
      
      const res = await apiCall(data);
      if (res.code === 0) {
        toast.success(isEdit ? '更新成功' : '创建成功');
        setDialogVisible(false);
        
        if (isEdit) {
          setNodeList(prev => prev.map(n => 
            n.id === form.id ? {
              ...n,
              name: form.name,
              ip: ipString,
              serverIp,
              domain: form.domain.trim(),
              serverIpv6: form.serverIpv6.trim(),
              ipv6Sub: form.ipv6Sub,
              portSta: form.portSta,
              portEnd: form.portEnd,
              http: form.http,
              tls: form.tls,
              socks: form.socks,
              region: form.region,
              expireDate: form.expireDate || null,
              quotaGb: form.quotaGb ? Number(form.quotaGb) : null,
              resetDay: Number(form.resetDay) || 1,
              trafficMode: form.trafficMode,
              publicShow: form.publicShow ? 1 : 0,
              publicName: form.publicName.trim() || null
            } : n
          ));
          // 额度/地区变了,卡片上的监控区(额度条、三网配色)要跟着刷新
          loadMonitorData();
          // 地区下拉的「常用」权重可能变了(只有真的换了地区才 +1,后端判断)
          loadRegionUsage();
        } else {
          loadNodes();
        }
      } else {
        toast.error(res.msg || (isEdit ? '更新失败' : '创建失败'));
      }
    } catch (error) {
      toast.error('网络错误，请重试');
    } finally {
      setSubmitLoading(false);
    }
  };

  // 后端失败时 data 里可能带逐条错误(字符串数组,或带 msg / error / name 的对象数组)
  const collectIpv6Errors = (res: any): string[] => {
    const d = res?.data;
    const list: any[] = Array.isArray(d) ? d : Array.isArray(d?.errors) ? d.errors : [];
    return list
      .map((x: any) => {
        if (typeof x === 'string') return x;
        if (x && typeof x === 'object') {
          const msg = x.msg || x.error || x.message || '';
          const who = x.name || x.tag || x.protocol || x.port || '';
          return who && msg ? `${who}:${msg}` : (msg || JSON.stringify(x));
        }
        return String(x);
      })
      .filter(Boolean);
  };

  // 后端失败时逐条原因写在 msg 里:「<总述>。失败的:a;b[。切回也失败了:c(原因);d(原因)]」
  const parseIpv6Msg = (msg: string): { title: string; items: string[] } => {
    const marker = '失败的:';
    const rbMarker = '切回也失败了:';
    const idx = msg.indexOf(marker);
    if (idx < 0) return { title: msg, items: [] };
    const title = msg.slice(0, idx).trim().replace(/。+$/, '');
    let rest = msg.slice(idx + marker.length);
    let rbPart = '';
    const rbIdx = rest.indexOf('。' + rbMarker);
    if (rbIdx >= 0) {
      rbPart = rest.slice(rbIdx + 1 + rbMarker.length);
      rest = rest.slice(0, rbIdx);
    }
    const split = (s: string) => s.split(';').map(x => x.trim()).filter(Boolean);
    return { title, items: [...split(rest), ...split(rbPart).map(x => `切回失败:${x}`)] };
  };

  const confirmIpv6Switch = async () => {
    if (!ipv6Confirm) return;
    const { node, enable } = ipv6Confirm;
    setIpv6Confirm(null);
    setNodeList(prev => prev.map(n => n.id === node.id ? { ...n, ipv6Loading: true } : n));
    try {
      const res: any = enable ? await enableNodeIpv6(node.id) : await disableNodeIpv6(node.id);
      if (res.code === 0) {
        toast.success(enable ? '已开启 IPv6' : '已关闭 IPv6');
        setNodeList(prev => prev.map(n => n.id === node.id ? { ...n, ipv6Dual: enable ? 1 : 0 } : n));
        // 节点上本来就没有服务的转发(老版本留下的失败转发):跳过了,列出来让车主知道
        const skipped: string[] = Array.isArray(res?.data?.skipped) ? res.data.skipped.filter((x: any) => typeof x === 'string') : [];
        if (skipped.length) {
          setIpv6Errors({ title: `${node.name}:${enable ? '已开启' : '已关闭'},有 ${skipped.length} 条转发没切(节点上本来就没有)`, items: skipped });
        }
      } else {
        const fallback = enable ? '开启 IPv6 失败' : '关闭 IPv6 失败';
        const msg: string = typeof res?.msg === 'string' ? res.msg : '';
        if (/timeout/i.test(msg) || msg.includes('网络请求失败')) {
          // 请求超时 / 网络错误:节点上可能已经切完,不能当失败
          toast.error('结果未知:可能已经切换完成,请刷新页面确认当前状态');
          loadNodes();
          return;
        }
        let items = collectIpv6Errors(res);
        let title = msg || fallback;
        if (!items.length && msg) {
          const parsed = parseIpv6Msg(msg);
          title = parsed.title || fallback;
          items = parsed.items;
        }
        toast.error(title);
        if (items.length) {
          setIpv6Errors({ title: `${node.name}:${title}`, items });
        }
      }
    } catch (error) {
      toast.error('网络错误,请刷新看一下当前状态');
    } finally {
      setNodeList(prev => prev.map(n => n.id === node.id ? { ...n, ipv6Loading: false } : n));
    }
  };

  // 重置表单
  const resetForm = () => {
    setForm({
      id: null,
      name: '',
      ipString: '',
      serverIp: '',
      domain: '',
      serverIpv6: '',
      ipv6Sub: 0,
      portSta: 1000,
      portEnd: 65535,
      http: 0,
      tls: 0,
      socks: 0,
      region: '',
      expireDate: '',
      quotaGb: '',
      resetDay: '1',
      trafficMode: 'both',
      publicShow: true,
      publicName: ''
    });
    setRegionInput('');
    setEditTab('basic');
    setErrors({});
  };

  return (
    
      <div className="px-3 lg:px-6 py-8">
        {/* 页面头部:标题 + 卡片/列表切换 + 搜索 + 新增 */}
        <div className="flex items-center justify-between gap-3 mb-6 flex-wrap">
          <h1 className="text-xl font-bold">中转机器</h1>

          <div className="flex items-center gap-2 flex-wrap">
            {/* 视图切换:没装 @heroui/tabs,两个按钮拼一个分组就够了 */}
            <div className="flex items-center rounded-lg border border-default-200 overflow-hidden">
              <Button
                size="sm"
                variant={viewMode === VIEW_CARD ? 'solid' : 'light'}
                color={viewMode === VIEW_CARD ? 'primary' : 'default'}
                className="min-w-0 h-8 px-3 text-xs rounded-none"
                onPress={() => setViewMode(VIEW_CARD)}
              >
                卡片
              </Button>
              <Button
                size="sm"
                variant={viewMode === VIEW_LIST ? 'solid' : 'light'}
                color={viewMode === VIEW_LIST ? 'primary' : 'default'}
                className="min-w-0 h-8 px-3 text-xs rounded-none"
                onPress={() => setViewMode(VIEW_LIST)}
              >
                列表
              </Button>
            </div>

            {/* 按机器名 / IP 实时过滤(不持久化) */}
            <Input
              size="sm"
              aria-label="搜索中转机器"
              placeholder="搜索机器名 / IP"
              className="w-48"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              isClearable
              onClear={() => setSearch('')}
            />

            <Button
              size="sm"
              variant="flat"
              color="default"
              title="卡片上显示哪些模块 + 本页的延迟目标"
              onPress={openCardDisplay}
            >
              ⚙ 显示
            </Button>

            <Button
              size="sm"
              variant="flat"
              color="primary"
              onPress={handleAdd}
            >
              新增
            </Button>
          </div>
        </div>

        {/* 转发机列表 */}
        {loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="flex items-center gap-3">
              <Spinner size="sm" />
              <span className="text-default-600">正在加载...</span>
            </div>
          </div>
        ) : nodeList.length === 0 ? (
          <Card className="shadow-sm border border-gray-200 dark:border-gray-700">
            <CardBody className="text-center py-16">
              <div className="flex flex-col items-center gap-4">
                <div className="w-16 h-16 bg-default-100 rounded-full flex items-center justify-center">
                  <svg className="w-8 h-8 text-default-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 12h14M5 12l4-4m-4 4l4 4" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-foreground">暂无转发机配置</h3>
                  <p className="text-default-500 text-sm mt-1">还没有创建任何转发机配置，点击上方按钮开始创建</p>
                </div>
              </div>
            </CardBody>
          </Card>
        ) : filteredNodes.length === 0 ? (
          <div className="text-center text-default-400 py-16 text-sm">
            没有匹配的转发机(换个机器名或 IP 试试)
          </div>
        ) : viewMode === VIEW_LIST ? (
          /* 列表视图:一行一台机器。列和 relay.tsx 的表格一个样式(斑马纹 / border-t / whitespace-nowrap)。
             上传/下载/上行/下行拆成四列,数字右对齐 + 单位定宽,方便竖着一列比大小 */
          <div className="overflow-x-auto rounded-xl border border-default-200">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-default-50 text-xs text-default-600">
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">状态</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">机器名</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">IP</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">CPU</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">内存</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">上传</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">下载</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">上行</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">下行</th>
                  <th className="text-left font-medium px-3 py-2 whitespace-nowrap">版本</th>
                  <th className="text-right font-medium px-3 py-2 whitespace-nowrap">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredNodes.map((node, idx) => {
                  const online = node.connectionStatus === 'online';
                  const sys = online ? node.systemInfo : null;
                  const extraIp = nodeIpExtra(node);
                  return (
                    <tr
                      key={node.id}
                      className={"border-t border-default-100 " + (idx % 2 === 1 ? "bg-default-50" : "")}
                    >
                      <td className="px-3 py-2 whitespace-nowrap">
                        <Chip size="sm" variant="flat" color={online ? 'success' : 'danger'}>
                          {online ? '在线' : '离线'}
                        </Chip>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="flex items-center gap-1.5 font-semibold">
                          <RegionFlag code={regionCode(node.region)} title={`地区:${regionLabel(node.region)}`} />
                          {node.name}
                        </span>
                        {/* sing-box 挂了这里照样「在线」,单独标一下(「⋯」里有重推配置) */}
                        {online && node.singboxRunning === false
                          && (inboundNodeIds === null || inboundNodeIds.has(node.id)) && (
                          <span className="ml-2 text-[11px] text-danger" title="sing-box 没在跑,这台机上用 sing-box 的协议全部不可用">
                            ⚠️ sing-box
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs text-default-600" title={node.ip || ''}>
                        {nodeMainIp(node)}{extraIp > 0 ? ` +${extraIp}` : ''}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-right font-mono text-xs tabular-nums">{usageText(node, 'cpu')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right font-mono text-xs tabular-nums">{usageText(node, 'memory')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">{sizeCell(sys ? formatSpeed(sys.uploadSpeed) : '-')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">{sizeCell(sys ? formatSpeed(sys.downloadSpeed) : '-')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">{sizeCell(sys ? formatTraffic(sys.uploadTraffic) : '-')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">{sizeCell(sys ? formatTraffic(sys.downloadTraffic) : '-')}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs font-mono">
                        {/* 和卡片一样:旧版本是一颗橙色可点的升级按钮 */}
                        {renderVersionChip(node)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="flex items-center justify-end gap-1">
                          {/* 用最多的两个直接摆出来,其余收进「⋯」 */}
                          <Button
                            size="sm"
                            variant="flat"
                            color="default"
                            className="min-w-0 h-7 px-2 text-xs"
                            isLoading={node.copyLoading}
                            onPress={() => handleCopyInstallCommand(node)}
                          >
                            安装命令
                          </Button>
                          <Button
                            size="sm"
                            variant="flat"
                            color="default"
                            className="min-w-0 h-7 px-2 text-xs"
                            onPress={() => handleEdit(node)}
                          >
                            编辑
                          </Button>
                          {/* 其余动作:监控 / 重推配置 / 指向这台机器 / IPv6 / 清空 / 删除(清空在删除前面)。
                              用 HeroUI Dropdown(portal 渲染 + React Aria 定位/收起),
                              比自己写 fixed 面板稳:不会被表格的 overflow 裁掉,也不会被自己的
                              点击外部监听抢掉那次点击 */}
                          <Dropdown placement="bottom-end">
                            <DropdownTrigger>
                              <Button size="sm" variant="flat" className="min-w-0 h-7 px-2 text-xs" aria-label="更多操作">
                                ⋯
                              </Button>
                            </DropdownTrigger>
                            <DropdownMenu
                              aria-label={`${node.name} 的更多操作`}
                              onAction={(key) => runRowAction(String(key), node)}
                            >
                              <DropdownItem key="monitor">监控</DropdownItem>
                              <DropdownItem key="repush">重推配置</DropdownItem>
                              <DropdownItem key="point">换 IP</DropdownItem>
                              <DropdownItem
                                key="ipv6"
                                isDisabled={node.canSwitchListen === false}
                              >
                                {node.ipv6Dual === 1 ? '关闭 IPv6' : '开启 IPv6'}
                              </DropdownItem>
                              {/* 停服:三个档位(只停服务 / 清空本机 / 连面板一起清),排在删除前面 */}
                              <DropdownItem key="stop">停服</DropdownItem>
                              <DropdownItem key="delete">删除</DropdownItem>
                            </DropdownMenu>
                          </Dropdown>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* 固定卡片宽度(不随内容伸缩):一排几张一样宽,同一行一样高,数字不会被挤断 */
          <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, 22rem)" }}>
            {filteredNodes.map((node) => {
              const online = node.connectionStatus === 'online';
              const v6on = node.ipv6Dual === 1;
              const extraIp = nodeIpExtra(node);
              const monitor = monitorById[node.id];
              return (
              <Card 
                key={node.id} 
                className="h-full w-[22rem] shadow-sm border border-divider hover:shadow-md transition-shadow duration-200"
              >
                <CardHeader className="pb-1 pt-3 px-3">
                  <div className="flex w-full items-start justify-between gap-2">
                    {/* ① 国旗 + 机器名;在线圆点在名字左边,和监控页一致 */}
                    <NodeTitle name={node.name} region={node.region} online={online} />
                    {/* 右上角:线路数 / 在线 / IPv6 / 版本号 —— 行为和位置都不变,只是统一不换行 */}
                    <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                      {/* 线路总数(直连 + 中转),鼠标移上去看说明 */}
                      <span
                        className="text-xs font-mono tabular-nums text-default-500 cursor-help"
                        title={`这台机器共 ${node.lineTotal ?? 0} 条线路（直连 + 中转）`}
                      >
                        {node.lineTotal ?? 0}
                      </span>
                      <Chip 
                        color={node.connectionStatus === 'online' ? 'success' : 'danger'} 
                        variant="flat" 
                        size="sm"
                        className="text-xs"
                      >
                        {node.connectionStatus === 'online' ? '在线' : '离线'}
                      </Chip>
                      {/* IPv6 从原来的大方块降级成标题栏上的小 Chip;点了还是走原来那个确认框 */}
                      <Button
                        size="sm"
                        variant="flat"
                        color={v6on ? 'success' : 'default'}
                        className="min-w-0 min-h-6 h-6 px-2 text-[11px] gap-0.5"
                        isDisabled={node.canSwitchListen === false}
                        isLoading={node.ipv6Loading}
                        title={ipv6Hint(node)}
                        onPress={() => setIpv6Confirm({ node, enable: !v6on })}
                      >
                        IPv6<span className="text-[9px] leading-none">{v6on ? '●' : '○'}</span>
                      </Button>
                      {/* 版本号也挪到这一行:旧版本是橙色可点的升级按钮(节点端自更新),最新就是灰色小 Chip */}
                      {renderVersionChip(node)}
                    </div>
                  </div>
                </CardHeader>

                <CardBody className="flex h-full flex-1 flex-col gap-2 pt-0 pb-3 px-3">
                  {/* 「在线」只代表 gost 活着。sing-box 是另一个服务,它挂了这里照样绿,
                      但那台机上的协议全都用不了 —— 必须单独标出来 */}
                  {node.connectionStatus === 'online' && node.singboxRunning === false
                    && (inboundNodeIds === null || inboundNodeIds.has(node.id)) && (
                    node.singboxInstalling ? (
                      <div className="mb-3 rounded-lg border border-default-300 bg-default-100 px-2.5 py-2">
                        <div className="text-xs font-medium text-default-600">⏳ sing-box 安装中</div>
                        <div className="text-[11px] text-default-500 mt-0.5 leading-relaxed">
                          首次建协议时会现下约 57MB,一般 1-2 分钟,装好自动恢复。
                        </div>
                      </div>
                    ) : (
                      <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-2">
                        <div className="text-xs font-semibold text-danger">
                          ⚠️ sing-box {node.singboxInstallErr ? '安装失败' : '未运行'}
                        </div>
                        <div className="text-[11px] text-default-500 mt-0.5 leading-relaxed">
                          {node.singboxInstallErr ? (
                            <>这台机上的协议全部不可用。节点报的原因:<code className="font-mono break-all">{node.singboxInstallErr}</code>
                            。多半是下载 GitHub 失败,国内机改用镜像版命令重跑节点安装脚本。</>
                          ) : node.singboxInstalled === false ? (
                            <>这台机上的协议全部不可用。<span className="text-danger">sing-box 没装上</span>(装节点时下载 GitHub 失败,
                            国内机常见)—— 在这台机器上重跑一次节点安装脚本即可。</>
                          ) : (
                            <>这台机上的协议全部不可用。执行 <code className="font-mono">systemctl enable --now sing-box</code> 恢复;
                            若提示 unit 不存在,说明没装上,重跑节点安装脚本。</>
                          )}
                        </div>
                      </div>
                    )
                  )}
                  {/* ② 副行:v4 · v6 · 系统图标 · 运行 X 天(同一行,放不下省略号,绝不换行) */}
                  <NodeSubLine
                    ip={nodeMainIp(node)}
                    extra={extraIp}
                    ipv6={v6Addr(node)}
                    os={monitor?.os}
                    uptime={monitor?.uptime}
                    settings={showSettings}
                  />

                  {/* ③④⑤ 监控区:指标条 / 网速累计 / 三网 / 线路类型 —— 和监控页总览同一个组件、同一套阈值。
                      /monitor/overview 没拉到(monitor 为空)整块不渲染,卡片不会空一块 */}
                  <NodeStats m={monitor} settings={showSettings} />

                  {/* 操作按钮:7 个动作两行四列(安装/编辑/监控/重推 → 换IP/停服/删除)。
                      统一浅灰扁平(default/flat),不用 7 种颜色 —— 颜色只留给异常,
                      删除的危险性靠点开后的红色二次确认框表达 */}
                  <div className="mt-auto grid grid-cols-4 gap-1.5 pt-0.5">
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="安装命令"
                      onPress={() => handleCopyInstallCommand(node)}
                      isLoading={node.copyLoading}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      安装
                    </Button>
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="编辑"
                      onPress={() => handleEdit(node)}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="监控"
                      onPress={() => setMonitorNode(node)}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      监控
                    </Button>
                    {/* 整机重推:这台机器名下所有线路的 sing-box + gost 服务一起按库里重铺,
                        换机器/机器重装后 gost 公网口全没了时用 */}
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="重推配置"
                      onPress={() => handleRepush(node)}
                      isLoading={repushing === node.id}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      重推
                    </Button>
                    {/* 换机器/换 IP 时,直接把「连接域名」的 A 记录指到这台机器,不用去 Cloudflare 网页改 */}
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="换 IP(改这台机器的 IP,并把域名 A 记录指过去)"
                      onPress={() => openPoint(node)}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      换IP
                    </Button>
                    {/* 停服:三个档位(停服务 / 清空本机 / 连面板一起清),点了先选档位再二次确认 */}
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="停服(可选:只关端口 / 清空本机 / 连面板数据一起清)"
                      onPress={() => handleStop(node)}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      停服
                    </Button>
                    <Button
                      size="sm"
                      variant="flat"
                      color="default"
                      title="删除"
                      onPress={() => handleDelete(node)}
                      className="min-h-7 h-7 px-2 text-xs whitespace-nowrap"
                    >
                      删除
                    </Button>
                  </div>
                </CardBody>
              </Card>
              );
            })}
          </div>
        )}

        {/* 新增/编辑转发机对话框 */}
        <Modal 
          isOpen={dialogVisible} 
          onClose={() => setDialogVisible(false)}
          size="2xl"
          scrollBehavior="outside"
          backdrop="blur"
          placement="center"
        >
          <ModalContent>
            <ModalHeader>{dialogTitle}</ModalHeader>
            {/* 编辑分两个 tab:基本(机器/端口/协议) / 监控与额度(地区、到期、额度、状态页) */}
            {isEdit && (
              <div className="flex gap-1 px-6 pb-1">
                <Button
                  size="sm"
                  variant={editTab === 'basic' ? 'solid' : 'flat'}
                  color={editTab === 'basic' ? 'primary' : 'default'}
                  className="min-w-0 h-8 px-3 text-xs"
                  onPress={() => setEditTab('basic')}
                >
                  基本
                </Button>
                <Button
                  size="sm"
                  variant={editTab === 'meta' ? 'solid' : 'flat'}
                  color={editTab === 'meta' ? 'primary' : 'default'}
                  className="min-w-0 h-8 px-3 text-xs"
                  onPress={() => setEditTab('meta')}
                >
                  监控与额度
                </Button>
              </div>
            )}
            <ModalBody>
              {(!isEdit || editTab === 'basic') && (
              <div className="space-y-4">
                <Input
                  label="中转机器名称"
                  placeholder="请输入中转机器名称"
                  value={form.name}
                  onChange={(e) => setForm(prev => ({ ...prev, name: e.target.value }))}
                  isInvalid={!!errors.name}
                  errorMessage={errors.name}
                  variant="bordered"
                />

                <Input
                  label="服务器IP"
                  placeholder="请输入服务器IP地址，如: 192.168.1.100 或 example.com"
                  value={form.serverIp}
                  onChange={(e) => setForm(prev => ({
                    ...prev,
                    serverIp: e.target.value,
                    // 入口IP 默认自动跟随服务器IP;用户手动改过入口IP后就不再覆盖
                    ipString: (!prev.ipString || prev.ipString === prev.serverIp) ? e.target.value : prev.ipString,
                  }))}
                  isInvalid={!!errors.serverIp}
                  errorMessage={errors.serverIp}
                  variant="bordered"
                />

                <Input
                  label="连接域名(可选)"
                  placeholder="如 hk.example.com,留空则给车友显示上面的 IP"
                  value={form.domain}
                  onChange={(e) => setForm(prev => ({ ...prev, domain: e.target.value }))}
                  isInvalid={!!errors.domain}
                  errorMessage={errors.domain}
                  variant="bordered"
                  description="填了之后,车友订阅里的节点地址显示成这个域名,看不到你的服务器 IP。需要先把域名解析(A 记录)到上面那个 IP。注意:域名只是不直接显示 IP,对方 ping 一下还是查得到"
                />

                {isEdit && (() => {
                  const editing = nodeList.find(n => n.id === form.id);
                  const reported = (editing?.reportedIpv6 || []).filter(Boolean);
                  const dual = editing?.ipv6Dual === 1;
                  return (
                    <>
                      <Input
                        label="公网 IPv6(可选)"
                        placeholder="如 2001:db8::1"
                        value={form.serverIpv6}
                        onChange={(e) => setForm(prev => ({ ...prev, serverIpv6: e.target.value }))}
                        isInvalid={!!errors.serverIpv6}
                        errorMessage={errors.serverIpv6}
                        variant="bordered"
                        description={`公网 IPv6,留空清除。节点上报的:${reported.length ? reported.join('、') : '没有(节点没上报公网 IPv6)'}`}
                      />
                      <div className="px-1">
                        <div className="text-sm">
                          <div>订阅里出哪种线路</div>
                          <div className="text-xs text-default-500 mt-0.5">
                            v6 线路名字后面都带「v6」;车友网络没有 IPv6 时 v6 线路连不上。
                            只有这台已开启 IPv6(卡片上的「开启 IPv6」)且填了公网 IPv6 时 v6 才生效
                            {dual ? '' : ',当前未开启,选了 v6 也暂时只出 IPv4'};「只出 IPv6」在 v6 用不了时自动退回只出 IPv4,订阅不会空。
                          </div>
                          {form.domain.trim() && (
                            <div className="text-xs text-warning-600 mt-0.5">
                              注意:填了连接域名,但 v6 线路用的是裸 IPv6 地址,车友能直接看到这台机器的 IPv6。
                            </div>
                          )}
                        </div>
                        <div className="flex gap-2 mt-2">
                          {[[0, '只出 IPv4'], [1, 'IPv4 + IPv6'], [2, '只出 IPv6']].map(([v, label]) => (
                            <Button
                              key={v as number}
                              size="sm"
                              variant={form.ipv6Sub === v ? 'solid' : 'flat'}
                              color={form.ipv6Sub === v ? 'primary' : 'default'}
                              onPress={() => setForm(prev => ({ ...prev, ipv6Sub: v as number }))}
                            >
                              {label as string}
                            </Button>
                          ))}
                        </div>
                      </div>
                    </>
                  );
                })()}

                <Textarea
                  label="入口IP"
                  placeholder="一行一个IP地址或域名，例如:&#10;192.168.1.100&#10;example.com"
                  value={form.ipString}
                  onChange={(e) => setForm(prev => ({ ...prev, ipString: e.target.value }))}
                  isInvalid={!!errors.ipString}
                  errorMessage={errors.ipString}
                  variant="bordered"
                  minRows={3}
                  maxRows={5}
                  description="默认自动和服务器IP一致，一般不用管；套CDN/域名/多IP时才改（支持多个，每行一个）"
                />

                <div className="grid grid-cols-2 gap-4">
                  <Input
                    label="起始端口"
                    type="number"
                    placeholder="1000"
                    value={form.portSta.toString()}
                    onChange={(e) => setForm(prev => ({ ...prev, portSta: parseInt(e.target.value) || 1000 }))}
                    isInvalid={!!errors.portSta}
                    errorMessage={errors.portSta}
                    variant="bordered"
                    min={1}
                    max={65535}
                  />

                  <Input
                    label="结束端口"
                    type="number"
                    placeholder="65535"
                    value={form.portEnd.toString()}
                    onChange={(e) => setForm(prev => ({ ...prev, portEnd: parseInt(e.target.value) || 65535 }))}
                    isInvalid={!!errors.portEnd}
                    errorMessage={errors.portEnd}
                    variant="bordered"
                    min={1}
                    max={65535}
                  />
                </div>

                {/* 屏蔽协议 */}
                <div className="mt-1">
                  <div className="text-sm font-medium text-default-700">屏蔽协议</div>
                  <div className="text-xs text-default-500 mb-2">开启开关以屏蔽对应协议</div>
                  {protocolDisabled && (
                    <Alert
                      color="warning"
                      variant="flat"
                      description={protocolDisabledReason || '等待转发机上线后再设置'}
                      className="mb-2"
                    />
                  )}
                  <div className={`grid grid-cols-1 sm:grid-cols-3 gap-3 bg-default-50 dark:bg-default-100 p-3 rounded-md border border-default-200 dark:border-default-100/30 ${protocolDisabled ? 'opacity-70' : ''}`}>
                    {/* HTTP tile */}
                    <div className="px-3 py-3 rounded-lg bg-white dark:bg-default-50 border border-default-200 dark:border-default-100/30 hover:border-primary-200 transition-colors">
                      <div className="flex items-center gap-2 mb-2">
                        <svg className="w-4 h-4 text-default-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 10h20"/></svg>
                        <div className="text-sm font-medium text-default-700">HTTP</div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="text-xs text-default-500">禁用/启用</div>
                        <Switch
                          size="sm"
                          isSelected={form.http === 1}
                          isDisabled={protocolDisabled}
                          onValueChange={(v) => setForm(prev => ({ ...prev, http: v ? 1 : 0 }))}
                        />
                      </div>
                      <div className="mt-1 text-xs text-default-400">{form.http === 1 ? '已开启' : '已关闭'}</div>
                    </div>

                    {/* TLS tile */}
                    <div className="px-3 py-3 rounded-lg bg-white dark:bg-default-50 border border-default-200 dark:border-default-100/30 hover:border-primary-200 transition-colors">
                      <div className="flex items-center gap-2 mb-2">
                        <svg className="w-4 h-4 text-default-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 10V7a6 6 0 1 1 12 0v3"/><rect x="4" y="10" width="16" height="10" rx="2"/></svg>
                        <div className="text-sm font-medium text-default-700">TLS</div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="text-xs text-default-500">禁用/启用</div>
                        <Switch
                          size="sm"
                          isSelected={form.tls === 1}
                          isDisabled={protocolDisabled}
                          onValueChange={(v) => setForm(prev => ({ ...prev, tls: v ? 1 : 0 }))}
                        />
                      </div>
                      <div className="mt-1 text-xs text-default-400">{form.tls === 1 ? '已开启' : '已关闭'}</div>
                    </div>

                    {/* SOCKS tile */}
                    <div className="px-3 py-3 rounded-lg bg-white dark:bg-default-50 border border-default-200 dark:border-default-100/30 hover:border-primary-200 transition-colors">
                      <div className="flex items-center gap-2 mb-2">
                        <svg className="w-4 h-4 text-default-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        <div className="text-sm font-medium text-default-700">SOCKS</div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="text-xs text-default-500">禁用/启用</div>
                        <Switch
                          size="sm"
                          isSelected={form.socks === 1}
                          isDisabled={protocolDisabled}
                          onValueChange={(v) => setForm(prev => ({ ...prev, socks: v ? 1 : 0 }))}
                        />
                      </div>
                      <div className="mt-1 text-xs text-default-400">{form.socks === 1 ? '已开启' : '已关闭'}</div>
                    </div>
                  </div>
                </div>



                <Alert
                        color="danger"
                        variant="flat"
                        description="请不要在出口转发机执行屏蔽协议，否则可能影响转发；屏蔽协议仅需在入口转发机执行。"
                        className="mt-3"
                      />
                
                <Alert
                        color="primary"
                        variant="flat"
                        description="服务器ip是你要添加的服务器的ip地址，不是面板的ip地址。入口ip是用于展示在转发页面，面向用户的访问地址。实在理解不到说明你没这个需求，都填转发机的服务器ip就行！"
                        className="mt-4"
                      />
              </div>
              )}

              {/* 监控与额度:原来在监控页「到期 / 额度」弹窗里的 6 项 + 地区,现在跟转发机一起保存 */}
              {isEdit && editTab === 'meta' && (
                <div className="space-y-4">
                  {/* 地区:可搜索(中文名 / 两位代码 / 拼音首字母),常用国家按被选次数排前面;
                      国旗是图片,选中后输入框里只显示中文名,左边挂一面小国旗 */}
                  <Autocomplete
                    label="地区"
                    placeholder="搜中文名 / 代码 / 拼音,如「德」「us」「dg」"
                    selectedKey={form.region || null}
                    inputValue={regionInput}
                    onInputChange={setRegionInput}
                    // 打开时清空输入框,才能看到「常用 / 全部」整张表(否则只筛出当前选中的那一个国家);
                    // 关掉时把中文名写回去,输入框看起来还是「美国」而不是空
                    onOpenChange={(open) => {
                      setRegionInput(open ? '' : (form.region ? regionLabel(form.region) : ''));
                    }}
                    onSelectionChange={(key) => {
                      const code = key ? String(key) : '';
                      setForm(prev => ({ ...prev, region: code }));
                      setRegionInput(code ? regionLabel(code) : '');
                    }}
                    isClearable
                    onClear={() => {
                      setForm(prev => ({ ...prev, region: '' }));
                      setRegionInput('');
                    }}
                    variant="bordered"
                    startContent={form.region ? <RegionFlag code={regionCode(form.region)} className="mr-0.5" /> : undefined}
                    description="只用来给三网延迟配色(各地机房到国内延迟差好几倍)。留空 = 按「其他」档,不报错。不做 IP 自动识别"
                    listboxProps={{ emptyContent: '没有匹配的国家' }}
                  >
                    {(() => {
                      // 「常用」= 被选过(cnt > 0)的国家,按次数降序(后端已排好);
                      // 「全部」= 其余国家,按 tier(地理/线路水平)分组顺序,每组内按中文名。
                      const cntOf = new Map(regionUsage.map(u => [u.region, Number(u.cnt) || 0]));
                      const used = regionUsage
                        .map(u => REGIONS.find(r => r.code === u.region))
                        .filter((r): r is (typeof REGIONS)[number] => !!r && (cntOf.get(r.code) || 0) > 0);
                      const usedCodes = new Set(used.map(r => r.code));
                      const rest = REGIONS.filter(r => !usedCodes.has(r.code));
                      // 次数只用来排序,不渲染出来(用户要求下拉里只看得到国旗 + 中文名)
                      const item = (r: (typeof REGIONS)[number]) => (
                        <AutocompleteItem
                          key={r.code}
                          textValue={`${r.code} ${r.name} ${r.py}`}
                          startContent={<RegionFlag code={r.code} className="mr-0.5" />}
                        >
                          {r.name}
                        </AutocompleteItem>
                      );
                      return (
                        <>
                          {used.length > 0 && (
                            <AutocompleteSection title="常用">
                              {used.map(r => item(r))}
                            </AutocompleteSection>
                          )}
                          <AutocompleteSection title="全部">
                            {rest.map(r => item(r))}
                          </AutocompleteSection>
                        </>
                      );
                    })()}
                  </Autocomplete>

                  <Input
                    type="date"
                    label="VPS 到期日"
                    description="填了才会提醒;留空 = 不提醒"
                    value={form.expireDate}
                    onValueChange={(v) => setForm(prev => ({ ...prev, expireDate: v }))}
                    variant="bordered"
                  />

                  <Input
                    type="number"
                    label="月流量额度(GB)"
                    description="留空 = 不限,不提醒;填了卡片上会显示额度条"
                    value={form.quotaGb}
                    onValueChange={(v) => setForm(prev => ({ ...prev, quotaGb: v }))}
                    variant="bordered"
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      type="number"
                      label="每月几号重置"
                      min={1}
                      max={31}
                      value={form.resetDay || '1'}
                      onValueChange={(v) => setForm(prev => ({ ...prev, resetDay: v }))}
                      variant="bordered"
                    />
                    <Select
                      label="怎么算"
                      selectedKeys={[form.trafficMode || 'both']}
                      onSelectionChange={(k) => setForm(prev => ({ ...prev, trafficMode: String(Array.from(k)[0] || 'both') }))}
                      variant="bordered"
                    >
                      <SelectItem key="both">上下行相加</SelectItem>
                      <SelectItem key="out">只算上行</SelectItem>
                      <SelectItem key="max">取较大的一边</SelectItem>
                    </Select>
                  </div>

                  <p className="text-xs text-default-500 leading-relaxed">
                    流量从面板升级后开始记,跟商家后台的数字会有出入,当个参考。不同商家算法不同,按你的商家选「怎么算」。
                  </p>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-sm">在公开状态页显示</span>
                    <Switch
                      size="sm"
                      isSelected={!!form.publicShow}
                      onValueChange={(v) => setForm(prev => ({ ...prev, publicShow: v }))}
                    />
                  </div>

                  <Input
                    label="状态页上的名字"
                    description="留空用转发机名。不想让人看出机房,可以改个名"
                    value={form.publicName}
                    onValueChange={(v) => setForm(prev => ({ ...prev, publicName: v }))}
                    variant="bordered"
                  />
                </div>
              )}
            </ModalBody>
            <ModalFooter>
              <Button
                variant="flat"
                onPress={() => setDialogVisible(false)}
              >
                取消
              </Button>
              <Button
                color="primary"
                onPress={handleSubmit}
                isLoading={submitLoading}
              >
                {submitLoading ? '提交中...' : '确定'}
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 删除确认模态框 */}
        <Modal 
          isOpen={deleteModalOpen}
          onOpenChange={setDeleteModalOpen}
          size="2xl"
        scrollBehavior="outside"
        backdrop="blur"
        placement="center"
        >
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader className="flex flex-col gap-1">
                  <h2 className="text-xl font-bold">确认删除</h2>
                </ModalHeader>
                <ModalBody className="space-y-3">
                  <p>确定要删除中转机 <strong>"{nodeToDelete?.name}"</strong> 吗？</p>

                  {/* 面板里会删什么 —— 和机器在不在线无关 */}
                  <div className="space-y-1 rounded-lg bg-danger-50 px-3 py-2 text-small text-danger-600">
                    <p>面板里会一并删除：</p>
                    <p>· 它作为入口的全部隧道，以及隧道下的全部转发</p>
                    <p>· 它上面的全部线路、协议、车友分配</p>
                    <p>· 这些线路会立刻从车友的订阅里消失</p>
                  </div>

                  {/* 机器上会怎样 —— 完全取决于这台机器此刻在不在线 */}
                  {nodeToDelete?.connectionStatus === 'online' ? (
                    <div className="space-y-1 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs leading-relaxed">
                      <p className="font-semibold text-success">这台机器在线，会同时把它清干净：</p>
                      <p>· 关闭全部对外端口，停掉 sing-box 和 gost</p>
                      <p>· 删掉机器上的 <code className="font-mono">/etc/gost</code>（协议、落地账号密码、节点 secret、二进制）</p>
                      <p>· 删掉两个 systemd 单元，之后重启也不会自己跑起来</p>
                    </div>
                  ) : (
                    <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
                      <p className="font-semibold text-warning">⚠️ 这台机器现在离线，机器上不会被清理</p>
                      <p>面板记录删掉后，机器上的服务还会继续跑、端口继续开着，而面板已经看不到它了。</p>
                      <p>要清干净：先让它上线再删一次；或者事后在那台机器上执行：</p>
                      <code className="block break-all rounded bg-black/5 px-2 py-1 font-mono text-[11px]">
                        systemctl disable --now gost sing-box &amp;&amp; rm -rf /etc/gost
                      </code>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <p className="text-small">
                      确认无误请手打 <strong className="text-danger">删除</strong> 两个字：
                    </p>
                    <Input
                      size="sm"
                      value={deleteConfirmText}
                      onValueChange={setDeleteConfirmText}
                      placeholder="在此输入「删除」"
                      isDisabled={deleteLoading}
                      autoFocus
                    />
                  </div>

                  <p className="text-small text-default-500">此操作不可恢复。</p>
                </ModalBody>
                <ModalFooter>
                  <Button variant="light" onPress={onClose} isDisabled={deleteLoading}>
                    取消
                  </Button>
                  <Button
                    color="danger"
                    onPress={confirmDelete}
                    isLoading={deleteLoading}
                    isDisabled={deleteConfirmText.trim() !== '删除'}
                  >
                    {deleteLoading ? '删除中...' : '确认删除'}
                  </Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>

        {/* 「停服」:第一步选档位,第二步二次确认(②③ 会删东西,③ 不可恢复要红字警告) */}
        <Modal
          isOpen={!!stopTarget}
          onClose={() => { if (!stopLoading) { setStopTarget(null); setStopStep(1); } }}
          size="lg"
          backdrop="blur"
          placement="center"
          isDismissable={!stopLoading}
        >
          <ModalContent>
            <ModalHeader className="flex flex-col gap-1">
              <h2 className="text-xl font-bold">
                {stopStep === 1 ? '这台机器要做什么？' : `确认:${stopModeLabel(stopMode)}`}
              </h2>
              <span className="text-sm font-normal text-default-500">「{stopTarget?.name}」</span>
            </ModalHeader>
            <ModalBody className="space-y-3">
              {stopStep === 1 ? (
                <RadioGroup
                  value={stopMode}
                  onValueChange={(v: string) => setStopMode(v as 'stop' | 'node')}
                  classNames={{ wrapper: 'gap-3' }}
                >
                  <Radio value="stop">
                    <div className="ml-1">
                      <div className="text-sm font-medium">① 停止服务 <span className="font-normal text-default-500">(保留全部数据,随时可恢复)</span></div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-default-500 leading-relaxed">
                        <li>端口全关、协议全停,客户断线</li>
                        <li>/etc/gost 里的配置、面板里的线路/分配/转发 <b>全部保留</b></li>
                        <li>恢复方式:回来后点「重推配置」即可</li>
                      </ul>
                    </div>
                  </Radio>
                  <Radio value="node">
                    <div className="ml-1">
                      <div className="text-sm font-medium">② 清空本机数据 <span className="font-normal text-default-500">(面板里线路保留)</span></div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-default-500 leading-relaxed">
                        <li>在①的基础上,把机器上 <code className="font-mono">/etc/gost</code> 整个删掉</li>
                        <li>所有协议、落地账号密码、转发服务、节点 secret、二进制、systemd 单元一起没</li>
                        <li>面板里的线路/分配/转发全部保留,可以直接迁给新机器</li>
                        <li className="text-default-400">机器连面板里的数据都不要了 → 用「删除」</li>
                      </ul>
                    </div>
                  </Radio>
                </RadioGroup>
              ) : (
                <>
                  <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5">
                    <div className="text-sm font-semibold text-warning">
                      确定要执行吗?会发生:
                    </div>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-default-600">
                      {stopTarget && (
                        <li>
                          这台机器上的 <b>{lineCounts[stopTarget.id]
                            ? `${lineCounts[stopTarget.id].direct} 条直连 / ${lineCounts[stopTarget.id].relay} 条中转`
                            : '直连 + 中转'}</b> 线路,客户会<b>立即断线</b>
                        </li>
                      )}
                      <li>所有<b>公网转发端口会关闭</b>、协议(sing-box)全部停掉</li>
                      {stopMode === 'stop' && (
                        <li>面板里的线路/分配/转发 <b>一条不删</b>;机器上 /etc/gost 也原样保留 —— 点「重推配置」就能恢复</li>
                      )}
                      {stopMode === 'node' && (
                        <>
                          <li>
                            机器上 <code className="font-mono">/etc/gost</code> 整个删除:协议、落地账号密码、
                            转发服务、节点 secret、gost/sing-box 二进制、systemd 单元
                          </li>
                          <li>面板里的线路/分配/转发 <b>全部保留</b>,可以直接迁到新机器</li>
                        </>
                      )}
                    </ul>
                  </div>
                  {stopTarget && stopTarget.connectionStatus !== 'online' && (
                    <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                      面板现在显示这台机器<span className="font-semibold">离线</span>。停服要求机器真的连着面板,
                      离线会被直接拒绝 —— 点确认前先确认它已经上线。
                    </div>
                  )}
                </>
              )}
            </ModalBody>
            <ModalFooter>
              {stopStep === 1 ? (
                <>
                  <Button variant="light" onPress={() => setStopTarget(null)}>取消</Button>
                  <Button color="warning" onPress={() => setStopStep(2)}>
                    下一步
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="light" onPress={() => setStopStep(1)} isDisabled={stopLoading}>
                    上一步
                  </Button>
                  <Button
                    color="warning"
                    onPress={confirmStop}
                    isLoading={stopLoading}
                  >
                    {stopLoading ? '执行中...'
                      : stopMode === 'node' ? '确认清空本机' : '确认停服'}
                  </Button>
                </>
              )}
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 节点端升级确认:机器自己下载新二进制 → 校验 → 备份 → 替换 → 重启 */}
        <Modal
          isOpen={!!versionConfirm}
          onClose={() => { if (!versionConfirm || upgrading !== versionConfirm.id) setVersionConfirm(null); }}
          size="md"
          backdrop="blur"
          placement="center"
          isDismissable={upgrading === null}
        >
          <ModalContent>
            <ModalHeader className="flex flex-col gap-1">
              <h2 className="text-lg font-bold">
                {versionConfirm && !canSelfUpdate(versionConfirm) ? '这台机器的节点端太旧' : '升级节点端'}
              </h2>
              <span className="text-sm font-normal text-default-500">「{versionConfirm?.name}」</span>
            </ModalHeader>
            <ModalBody className="space-y-2 text-sm">
              <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning leading-relaxed">
                {versionText(versionConfirm || ({} as Node))} → <b>v{agentLatest}</b>
              </div>
              {versionConfirm && !canSelfUpdate(versionConfirm) ? (
                <ul className="list-disc space-y-1 pl-5 text-xs text-default-600 leading-relaxed">
                  <li>
                    自更新要节点端 <b>{agentMin || '1.3.0'}</b> 及以上,这台机器上的还是 {versionText(versionConfirm)} ——
                    它不认识升级命令,只能在机器上跑一次安装命令。
                  </li>
                  <li>
                    做法:点这台机器的<b>「安装」</b>按钮复制安装命令,SSH 上去粘一下回车即可。
                    会重新下载当前最新的节点端(线路会中断约 1 分钟),装完就是 v{agentLatest}。
                  </li>
                  <li><b>这是最后一次需要重装</b>:装到 {agentMin || '1.3.0'} 以后,以后再升级都是点这个橙色版本号。</li>
                </ul>
              ) : (
                <ul className="list-disc space-y-1 pl-5 text-xs text-default-600 leading-relaxed">
                  <li>机器自己下载新程序(release 里的 gost),校验通过后备份旧程序再替换</li>
                  <li>节点进程重启一次,这台机器上的线路会<b>中断约 10~30 秒</b>(机器本身不重启)</li>
                  <li>下载或校验失败会保留旧程序,什么都不变;升级后版本号会变成 v{agentLatest}</li>
                </ul>
              )}
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setVersionConfirm(null)} isDisabled={!!versionConfirm && upgrading === versionConfirm.id}>
                {versionConfirm && !canSelfUpdate(versionConfirm) ? '知道了' : '取消'}
              </Button>
              {versionConfirm && canSelfUpdate(versionConfirm) && (
                <Button
                  color="warning"
                  onPress={confirmUpgrade}
                  isLoading={upgrading === versionConfirm.id}
                >
                  立即升级
                </Button>
              )}
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 转发机页自己的「显示设置」:10 个显示开关(card_*)+ 本页专用的延迟目标(scope=card)。
            开关点一下立刻写库并重渲染卡片,不用刷新页面;监控页的开关在监控页,两套互不影响 */}
        <Modal
          isOpen={cardDisplayOpen}
          onClose={() => { setCardDisplayOpen(false); setCardTargetEdit(null); }}
          size="2xl"
          scrollBehavior="inside"
          placement="center"
        >
          <ModalContent>
            <ModalHeader className="flex flex-col gap-1">
              <span>中转机器页显示设置</span>
              <span className="text-sm font-normal text-default-500">
                这里只影响「转发机」页的卡片;「监控」页的开关在监控页里,两边互不影响
              </span>
            </ModalHeader>
            <ModalBody className="space-y-4">
              {/* ① 10 个模块开关 */}
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-sm font-medium">卡片上显示哪些模块</div>
                  <Button
                    size="sm"
                    variant="flat"
                    color="default"
                    onPress={() => {
                      for (const it of CARD_SHOW_ITEMS) {
                        if ((showSettings?.[it.key] ?? '1') === '0') toggleCardShow(it.key, true);
                      }
                    }}
                  >
                    全部打开
                  </Button>
                </div>
                <div className="divide-y divide-default-100 rounded-xl border border-default-200">
                  {CARD_SHOW_ITEMS.map((it) => (
                    <div key={it.key} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <div className="text-sm">{it.label}</div>
                        <div className="truncate text-[11px] text-default-500">{it.hint}</div>
                      </div>
                      <Switch
                        size="sm"
                        isSelected={(showSettings?.[it.key] ?? '1') !== '0'}
                        onValueChange={(v) => toggleCardShow(it.key, v)}
                      />
                    </div>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-default-500">
                  点一下立刻生效,关掉弹窗卡片就是新样子。1.3.0 的机器没有的字段显示「—」。
                </p>
              </div>

              {/* ② 本页专用的延迟目标 */}
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium">本页的延迟目标</div>
                    <div className="text-[11px] text-default-500">
                      只加在转发机卡片的「三网」区。监控页的目标在监控页里加,两边独立。
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="flat"
                    color="primary"
                    onPress={() => setCardTargetEdit({ name: '', host: '', port: 80, enabled: true, scope: 'card' })}
                  >
                    添加目标
                  </Button>
                </div>
                {cardTargets === null ? (
                  <div className="py-3 text-center"><Spinner size="sm" /></div>
                ) : cardTargets.length === 0 ? (
                  <div className="rounded-lg border border-default-200 px-3 py-3 text-xs text-default-500">
                    本页还没有延迟目标。加一个之后,在线的转发机会在 5 分钟内测出第一组数据,卡片上多一行。
                  </div>
                ) : (
                  <div className="divide-y divide-default-100 rounded-xl border border-default-200">
                    {cardTargets.map((t) => (
                      <div key={t.id} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm">{t.name}</span>
                            {t.scope === 'both' && (
                              <Chip size="sm" variant="flat" color="default" className="h-4 px-1 text-[9px]">
                                两页都显示
                              </Chip>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-default-500">{t.host}:{t.port}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Switch
                            size="sm"
                            isSelected={t.enabled === 1}
                            onValueChange={async (v) => {
                              await saveProbeTarget({ ...t, enabled: v });
                              loadCardTargets();
                            }}
                          />
                          <Button size="sm" variant="flat" color="default" onPress={() => setCardTargetEdit({ ...t })}>
                            编辑
                          </Button>
                          <Button size="sm" variant="flat" color="danger" onPress={() => removeCardTarget(t)}>
                            删除
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <p className="mt-1 text-[11px] text-default-500">
                  删除「两页都显示」的目标 = 只从本页去掉,监控页保留(不会真删)。
                </p>
              </div>
            </ModalBody>
            <ModalFooter>
              <Button variant="flat" color="default" onPress={() => setCardDisplayOpen(false)}>完成</Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 延迟目标编辑(转发机页的,scope 默认 card) */}
        <Modal isOpen={!!cardTargetEdit} onClose={() => setCardTargetEdit(null)} placement="center">
          <ModalContent>
            <ModalHeader>{cardTargetEdit?.id ? '编辑延迟目标' : '添加延迟目标'}</ModalHeader>
            <ModalBody>
              <Input
                label="名称"
                value={cardTargetEdit?.name || ''}
                onValueChange={(v) => setCardTargetEdit({ ...cardTargetEdit, name: v })}
                placeholder="如:上海电信"
              />
              <Input
                label="地址"
                value={cardTargetEdit?.host || ''}
                onValueChange={(v) => setCardTargetEdit({ ...cardTargetEdit, host: v })}
                placeholder="IP 或域名"
              />
              <Input
                type="number"
                label="端口"
                value={String(cardTargetEdit?.port ?? '')}
                onValueChange={(v) => setCardTargetEdit({ ...cardTargetEdit, port: v })}
              />
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setCardTargetEdit(null)}>取消</Button>
              <Button color="primary" isLoading={cardSaving} onPress={saveCardTarget}>保存</Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        <NodeMonitorModal node={monitorNode} scope="card" onClose={() => setMonitorNode(null)} />

        {/* 「指向这台机器」:选账号 → 选/填域名(默认这台机器的连接域名)→ 把 A 记录指到它的 IP */}
        <Modal isOpen={!!pointNode} onClose={() => setPointNode(null)} size="lg">
          <ModalContent>
            <ModalHeader className="flex flex-col gap-1">
              <span>换 IP - {pointNode?.name}</span>
              <span className="text-sm font-normal text-default-500">
                当前 IP:<span className="font-mono">{nodePointIp(pointNode) || '这台机器没填 IP'}</span>
              </span>
            </ModalHeader>
            <ModalBody className="space-y-3">
              {pointLoading ? (
                <div className="text-sm text-default-500">正在加载 Cloudflare 账号...</div>
              ) : pointAccounts.length === 0 ? (
                <div className="text-sm text-default-500">
                  还没有 Cloudflare 账号。先去左侧菜单的「DNS」页添加一个 API Token(需要 Zone.DNS 编辑权限),
                  再回来一键指向。
                </div>
              ) : (
                <>
                  <Input
                    label="新 IP"
                    placeholder="1.2.3.4"
                    value={pointNewIp}
                    onValueChange={setPointNewIp}
                    description="改这里 = 换 IP:先改面板里这台机器的 IP,再把域名 A 记录指过去。机器本身不用动。"
                  />
                  <Select
                    label="Cloudflare 账号"
                    placeholder="选一个账号"
                    selectedKeys={pointAccountId ? [String(pointAccountId)] : []}
                    onSelectionChange={(k) => {
                      const v = Array.from(k)[0];
                      setPointAccountId(v == null ? null : Number(v));
                    }}
                  >
                    {pointAccounts.map((a: any) => (
                      <SelectItem key={String(a.id)} textValue={a.name}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </Select>
                  <Autocomplete
                    label="域名"
                    allowsCustomValue
                    placeholder="hk.example.com"
                    defaultItems={pointZones.map((z: any) => ({ value: z.name, label: z.name }))}
                    inputValue={pointDomain}
                    onInputChange={setPointDomain}
                    onSelectionChange={(k) => {
                      if (k) setPointDomain(String(k));
                    }}
                    description={
                      pointNode?.domain
                        ? '默认是这台机器的「连接域名」;也可以选账号下的域名或手输子域名'
                        : '这台机器还没填「连接域名」,手动填要指向哪个域名'
                    }
                  >
                    {(item: any) => <AutocompleteItem key={item.value}>{item.label}</AutocompleteItem>}
                  </Autocomplete>
                  <div className="text-xs text-default-500 bg-default-100 rounded-lg px-3 py-2">
                    会把该域名的 <b>A 记录</b> 改成新 IP:已经有这条记录就改内容,没有就新建一条。
                    橙云代理会自动关闭 —— 节点端口不在 Cloudflare 的代理端口里,开着它客户端连不上。
                  </div>
                </>
              )}
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setPointNode(null)}>
                取消
              </Button>
              <Button
                color="primary"
                isDisabled={pointAccounts.length === 0}
                isLoading={pointSaving}
                onPress={handlePointSave}
              >
                确认换 IP
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 开启 / 关闭 IPv6 确认 */}
        <Modal isOpen={!!ipv6Confirm} onClose={() => setIpv6Confirm(null)} size="md">
          <ModalContent>
            <ModalHeader>
              {ipv6Confirm?.enable ? '开启 IPv6' : '关闭 IPv6'}:{ipv6Confirm?.node.name}
            </ModalHeader>
            <ModalBody>
              <p className="text-sm">
                {ipv6Confirm?.enable
                  ? '会把这台转发机上协议用的公网端口改成 IPv4 和 IPv6 都收。正在用的 IPv4 连接不断;Hysteria2 / TUIC 这类 UDP 连接会重连一次。失败会自动尝试切回原样。'
                  : '会把这台转发机上协议用的公网端口改回只收 IPv4,通过 IPv6 连进来的车友会断开。正在用的 IPv4 连接不断;Hysteria2 / TUIC 这类 UDP 连接会重连一次。失败会自动尝试切回原样。'}
              </p>
            </ModalBody>
            <ModalFooter>
              <Button variant="light" onPress={() => setIpv6Confirm(null)}>取消</Button>
              <Button color={ipv6Confirm?.enable ? 'primary' : 'warning'} onPress={confirmIpv6Switch}>
                {ipv6Confirm?.enable ? '开启' : '关闭'}
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* IPv6 切换失败的逐条原因 */}
        <Modal isOpen={!!ipv6Errors} onClose={() => setIpv6Errors(null)} size="lg" scrollBehavior="inside">
          <ModalContent>
            <ModalHeader>{ipv6Errors?.title}</ModalHeader>
            <ModalBody>
              <ul className="text-sm space-y-1 list-disc pl-5">
                {ipv6Errors?.items.map((it, i) => <li key={i} className="break-all">{it}</li>)}
              </ul>
            </ModalBody>
            <ModalFooter>
              <Button onPress={() => setIpv6Errors(null)}>知道了</Button>
            </ModalFooter>
          </ModalContent>
        </Modal>

        {/* 安装命令模态框 */}
        <Modal 
          isOpen={installCommandModal} 
          onClose={() => setInstallCommandModal(false)}
          size="2xl"
        scrollBehavior="outside"
        backdrop="blur"
        placement="center"
        >
          <ModalContent>
            <ModalHeader>安装命令 - {currentNodeName}</ModalHeader>
            <ModalBody>
              <div className="space-y-4">
                <p className="text-sm text-default-600">
                  请复制以下安装命令到服务器上执行：
                </p>
                <div className="relative">
                  <Textarea
                    value={installCommand}
                    readOnly
                    variant="bordered"
                    minRows={6}
                    maxRows={10}
                    className="font-mono text-sm"
                    classNames={{
                      input: "font-mono text-sm"
                    }}
                  />
                  <Button
                    size="sm"
                    color="primary"
                    variant="flat"
                    className="absolute top-2 right-2"
                    onPress={handleManualCopy}
                  >
                    复制
                  </Button>
                </div>
                <div className="text-xs text-default-500">
                  💡 提示：如果复制按钮失效，请手动选择上方文本进行复制
                </div>
              </div>
            </ModalBody>
            <ModalFooter>
              <Button
                variant="flat"
                onPress={() => setInstallCommandModal(false)}
              >
                关闭
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>
      </div>
    
  );
} 