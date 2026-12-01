/**
 * 转发机卡片 / 监控页总览卡片共用的一套东西:
 *   ① 地区(手填)→ 国旗 + 延迟分档配色
 *   ② 字节/时长格式化
 *   ③ 系统图标的 inline SVG(不引新依赖)
 *   ④ 指标条 + 网速/累计两格 + 三网一行的渲染(按监控设置里的显示开关决定渲染哪些块)
 *
 * 两个页面都用这个组件,配色和阈值只有一份,不会改了一边忘了另一边。
 */
import type { ReactNode } from "react";

// ==================== 地区 ====================

export type RegionKey = "hk" | "jp" | "sg" | "us" | "eu";

/** 下拉里的五项 + 留空。sg = 新加坡/韩国/台湾,eu = 欧洲/其他 */
export const REGION_OPTIONS: { key: RegionKey; label: string }[] = [
  { key: "hk", label: "香港" },
  { key: "jp", label: "日本" },
  { key: "sg", label: "新加坡·韩国·台湾" },
  { key: "us", label: "美国" },
  { key: "eu", label: "欧洲·其他" },
];

const REGION_FLAGS: Record<RegionKey, string> = {
  hk: "🇭🇰",
  jp: "🇯🇵",
  sg: "🇸🇬",
  us: "🇺🇸",
  eu: "🇪🇺",
};

/** 卡片左上角的国旗;没填地区用 🌐 */
export const regionFlag = (region?: string | null): string =>
  REGION_FLAGS[((region || "").toLowerCase() as RegionKey)] || "🌐";

export const COLOR_GREEN = "#22c55e";
export const COLOR_DEEP_GREEN = "#059669";
export const COLOR_YELLOW = "#eab308";
export const COLOR_ORANGE = "#f97316";
export const COLOR_RED = "#ef4444";

/** 延迟分档(毫秒):[绿上界, 黄上界, 橙上界],超过橙上界 = 红 */
const DELAY_STEPS: Record<RegionKey, [number, number, number]> = {
  hk: [50, 100, 160],
  jp: [60, 110, 170],
  sg: [80, 140, 200],
  us: [150, 230, 310],
  eu: [220, 300, 380],
};

/** 延迟数值和色块用同一个函数,保证颜色一致 */
export const delayColor = (avg: number | null | undefined, region?: string | null): string => {
  if (avg == null || !isFinite(avg)) return COLOR_RED;
  const key = (region || "").toLowerCase() as RegionKey;
  const steps = DELAY_STEPS[key] || DELAY_STEPS.eu;
  if (avg < steps[0]) return COLOR_GREEN;
  if (avg <= steps[1]) return COLOR_YELLOW;
  if (avg <= steps[2]) return COLOR_ORANGE;
  return COLOR_RED;
};

/**
 * 延迟分档:0 正常 / 1 黄 / 2 橙 / 3 红。
 * 卡片上「颜色只留给异常」:0 档用中性灰,不用绿色 —— 绿色只留给「在线」。
 */
export const delayLevel = (avg: number | null | undefined, region?: string | null): 0 | 1 | 2 | 3 => {
  if (avg == null || !isFinite(avg)) return 3;
  const key = (region || "").toLowerCase() as RegionKey;
  const steps = DELAY_STEPS[key] || DELAY_STEPS.eu;
  if (avg < steps[0]) return 0;
  if (avg <= steps[1]) return 1;
  if (avg <= steps[2]) return 2;
  return 3;
};

/** 丢包分档:0-1% 正常(中性)/1-3% 黄 / 3-8% 橙 / >8% 红 */
export const lossLevel = (loss: number | null | undefined): 0 | 1 | 2 | 3 => {
  const v = loss == null || !isFinite(loss) ? 0 : loss;
  if (v <= 1) return 0;
  if (v <= 3) return 1;
  if (v <= 8) return 2;
  return 3;
};

/** 档位 → 颜色:0 绿 / 1 黄 / 2 橙 / 3 红。正常也要有颜色,"好"就是绿色 */
export const levelColor = (level: number): string =>
  level <= 0 ? COLOR_GREEN : level === 1 ? COLOR_YELLOW : level === 2 ? COLOR_ORANGE : COLOR_RED;

/** 只有真的没数据才用中性灰;有数据一律按档位上色 */
const NEUTRAL_DOT = "#9ca3af";

/** 丢包(不分地区):0% 深绿 / 0-1% 绿 / 1-3% 黄 / 3-8% 橙 / >8% 红 */
export const lossColor = (loss: number | null | undefined): string => {
  const v = loss == null || !isFinite(loss) ? 0 : loss;
  if (v <= 0) return COLOR_DEEP_GREEN;
  if (v <= 1) return COLOR_GREEN;
  if (v <= 3) return COLOR_YELLOW;
  if (v <= 8) return COLOR_ORANGE;
  return COLOR_RED;
};

/** 公开状态页的 Chip 用:HeroUI 只有 success/warning/danger 三档,把四档压成三档 */
export const latencyColor = (
  avg: number | null,
  loss: number,
  region?: string | null,
): "success" | "warning" | "danger" => {
  if (avg == null || loss > 8) return "danger";
  const c = delayColor(avg, region);
  if (c === COLOR_RED) return "danger";
  if (c === COLOR_ORANGE) return "warning";
  if (c === COLOR_YELLOW) return "warning";
  return loss <= 1 ? "success" : "warning";
};

// ==================== 格式化 ====================

export const fmtBytes = (v?: number | null) => {
  if (v == null) return "—";
  if (!v) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 2 : n < 100 && i > 0 ? 1 : 0)} ${u[i]}`;
};

/** 字节 → GB,卡片上「5.5 / 48.3 GB」那种一位小数 */
export const fmtGb = (bytes: number) => {
  const gb = bytes / 1024 ** 3;
  if (gb >= 0.1) return `${gb.toFixed(1)} GB`;
  if (gb >= 0.01) return `${gb.toFixed(2)} GB`;
  return "0 GB";
};

/** 开机时长(秒)→「18 天」/「7 小时」 */
export const fmtUptime = (sec: number) => {
  const d = Math.floor(sec / 86400);
  if (d >= 1) return `${d} 天`;
  const h = Math.floor(sec / 3600);
  return h >= 1 ? `${h} 小时` : "不足 1 小时";
};

/** 只有数字才算「有数据」;null / undefined / NaN 一律当作「这台机器没报」 */
export const num = (v: unknown): number | null =>
  typeof v === "number" && isFinite(v) ? v : null;

/** 进度条:<60% 绿 / 60-85% 黄 / >85% 红 */
export const barColor = (pct: number) => {
  if (pct > 85) return COLOR_RED;
  if (pct >= 60) return COLOR_YELLOW;
  return COLOR_GREEN;
};

// ==================== 显示开关 ====================

/** monitor_setting 的 k/v 表:没存过(或空串)= 默认开 */
export const isShown = (settings: Record<string, string> | null | undefined, key: string): boolean => {
  const v = settings?.[key];
  if (v == null || v === "") return true;
  return v !== "0";
};

// ==================== 系统图标(只图标,不写系统名) ====================

/** Ubuntu / Debian / CentOS / Alpine 认得出就画各自的;认不出用通用 Linux 图标兜底 */
export function OsIcon({ os, className = "" }: { os?: string | null; className?: string }) {
  const name = (os || "").toLowerCase();
  const cls = `shrink-0 ${className}`;
  if (name.includes("ubuntu")) {
    return (
      <svg className={cls} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="Ubuntu">
        <circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="8" cy="3.4" r="1.15" fill="currentColor" />
        <circle cx="4" cy="10.4" r="1.15" fill="currentColor" />
        <circle cx="12" cy="10.4" r="1.15" fill="currentColor" />
      </svg>
    );
  }
  if (name.includes("debian")) {
    return (
      <svg className={cls} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="Debian">
        <path d="M3.1 10.9c1.5 2.3 4.4 3.2 6.9 2.2 2.7-1.1 4-4.2 3-6.9C12 3.9 9.3 2.6 6.8 3.4"
          fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <path d="M9.6 5.1c-1.4-.6-2.9.2-3.3 1.5-.4 1.2.3 2.4 1.5 2.7 1.1.3 2.1-.4 2.3-1.4"
          fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (name.includes("centos")) {
    return (
      <svg className={cls} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="CentOS">
        <path d="M8 1.6 13.7 4.8v6.4L8 14.4 2.3 11.2V4.8z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M8 4.9 11.2 6.7v3.6L8 12.1 4.8 10.3V6.7z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name.includes("alpine")) {
    return (
      <svg className={cls} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="Alpine">
        <path d="M1.3 12.6 6.1 3.9l2.9 5.3 1.8-3.1 3.9 6.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    );
  }
  if (!name.trim()) return null;
  return (
    <svg className={cls} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label={os || "Linux"}>
      <rect x="1.6" y="3" width="12.8" height="10" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.4 6.6 6.3 8 4.4 9.4M8.2 10h3.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ==================== 数据类型 ====================

export type ProbePoint = { avg: number | null; loss: number };
export type MonitorProbe = { targetId: number; name: string; avg: number | null; loss: number | null };

/** /monitor/overview 单个元素的形状(只列卡片用到的字段) */
export type MonitorNode = {
  id: number;
  online?: boolean;
  cpu?: number | null;
  mem?: number | null;
  rxRate?: number | null;
  txRate?: number | null;
  os?: string | null;
  cores?: number | null;
  load1?: number | null;
  load5?: number | null;
  load15?: number | null;
  memUsed?: number | null;
  memTotal?: number | null;
  diskUsed?: number | null;
  diskTotal?: number | null;
  uptime?: number | null;
  probes?: MonitorProbe[];
  probeHistory?: Record<string, ProbePoint[]>;
  probeSupported?: boolean;
  region?: string | null;
  /** 公网 IPv6(和 IPv4 同一行显示) */
  serverIpv6?: string | null;
  cycleRx?: number | null;
  cycleTx?: number | null;
  cycleUsed?: number | null;
  quotaGb?: number | null;
  resetDay?: number | null;
  expireDate?: string | null;
};

type Settings = Record<string, string> | null | undefined;

// ==================== 指标行 ====================

function MetricRow({ label, pct, detail }: { label: string; pct: number | null; detail?: string | null }) {
  if (pct == null) {
    // 没数据(M.1.3.0 / 没上报):整行一个「—」,不留空条;流量这种「没有百分比但有说明」的要把小字留着
    return (
      <div>
        <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
          <span className="text-[11px] text-default-500">{label}</span>
          <span className="text-[11px] text-default-400">—</span>
        </div>
        {detail ? (
          <div className="mt-0.5 truncate whitespace-nowrap text-[10px] text-default-400" title={detail}>
            {detail}
          </div>
        ) : null}
      </div>
    );
  }
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
        <span className="text-[11px] text-default-500">{label}</span>
        <span className="text-[11px] font-mono tabular-nums">{v.toFixed(1)}%</span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-default-200">
        <div className="h-full rounded-full" style={{ width: `${v}%`, backgroundColor: barColor(v) }} />
      </div>
      <div className="mt-0.5 truncate whitespace-nowrap text-[10px] text-default-400" title={detail || undefined}>
        {detail || "—"}
      </div>
    </div>
  );
}

/** 一排历史采样点(监控页用):小实心圆,间距 4px、无边框 */
function HistoryDots({ points, color }: { points: ProbePoint[]; color: (p: ProbePoint) => string }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
      {points.map((p, i) => (
        <span key={i} className="h-[5px] w-[5px] shrink-0 rounded-full" style={{ backgroundColor: color(p) }} />
      ))}
    </div>
  );
}

type StatsMode = "card" | "monitor";

/** 圆点颜色:有数据就按延迟档位上色(快=绿),只有没数据才灰 */
const dotColor = (avg: number | null, region?: string | null): string => {
  if (avg == null || !isFinite(avg)) return NEUTRAL_DOT;
  return delayColor(avg, region);
};

/**
 * 监控数据区:指标条 + 网速/累计两格 + 三网一行。
 * m 为 null = 没拉到监控数据 → 整个区域不渲染(卡片上没有这一块,也不会报错)。
 * mode=card   转发机卡片:三网只有 圆点+运营商+延迟+丢包 三行,没有历史色块
 * mode=monitor 监控页:同一行多一串历史小圆点
 */
export function NodeStats({
  m,
  settings,
  mode = "card",
}: {
  m: MonitorNode | null | undefined;
  settings: Settings;
  mode?: StatsMode;
}) {
  if (!m) return null;

  const region = m.region;
  const cpu = num(m.cpu);
  const mem = num(m.mem);
  const cores = num(m.cores);
  const l1 = num(m.load1), l5 = num(m.load5), l15 = num(m.load15);
  const memUsed = num(m.memUsed), memTotal = num(m.memTotal);
  const diskUsed = num(m.diskUsed), diskTotal = num(m.diskTotal);
  const used = num(m.cycleUsed) ?? 0;
  const quotaGb = num(m.quotaGb);
  const quota = quotaGb ? quotaGb * 1024 ** 3 : 0;
  const trafficPct = quota > 0 ? Math.min(100, (used / quota) * 100) : null;
  const diskPct = diskUsed != null && diskTotal ? Math.min(100, (diskUsed / diskTotal) * 100) : null;
  const reset = `${String(new Date().getMonth() + 1).padStart(2, "0")}/${String(m.resetDay || 1).padStart(2, "0")} 重置`;

  const showCpu = isShown(settings, "show_cpu");
  const showMem = isShown(settings, "show_mem");
  const showDisk = isShown(settings, "show_disk");
  const showTraffic = isShown(settings, "show_traffic");
  const showSpeed = isShown(settings, "show_speed");
  const showTotal = isShown(settings, "show_total");
  const showDelay = isShown(settings, "show_probe_delay");
  const showLoss = isShown(settings, "show_probe_loss");
  const showLoad = isShown(settings, "show_load");

  const cpuDetail = cores != null
    ? showLoad
      ? `${cores} 核 · 负载 ${(l1 ?? 0).toFixed(2)}, ${(l5 ?? 0).toFixed(2)}, ${(l15 ?? 0).toFixed(2)}`
      : `${cores} 核`
    : null;

  const anyMetric = showCpu || showMem || showDisk || showTraffic;
  const anyBlock = showSpeed || showTotal;
  const anyProbe = showDelay || showLoss;
  const probes = m.probes || [];
  const hist = m.probeHistory || {};

  return (
    <div className="space-y-2.5">
      {anyMetric && (
        <div className="space-y-2">
          {showCpu && <MetricRow label="CPU" pct={cpu} detail={cpuDetail} />}
          {showMem && (
            <MetricRow
              label="内存"
              pct={mem}
              detail={memUsed != null && memTotal ? `${fmtGb(memUsed)} / ${fmtGb(memTotal)}` : null}
            />
          )}
          {showDisk && (
            <MetricRow
              label="硬盘"
              pct={diskPct}
              detail={diskUsed != null && diskTotal ? `${fmtGb(diskUsed)} / ${fmtGb(diskTotal)}` : null}
            />
          )}
          {showTraffic && (
            <MetricRow
              label="流量"
              pct={trafficPct}
              detail={quota > 0
                ? `${fmtGb(used)} / ${quotaGb} GB · ${reset}`
                : `不限额度 · 已用 ${fmtGb(used)} · ${reset}`}
            />
          )}
        </div>
      )}

      {anyBlock && (
        <div className={`grid gap-2 text-center ${showSpeed && showTotal ? "grid-cols-2" : "grid-cols-1"}`}>
          {showSpeed && (
            <div className="min-w-0 rounded-lg bg-default-100 px-1 py-1">
              <div className="text-[10px] text-default-500">网速</div>
              <div className="whitespace-nowrap font-mono text-[11px] tabular-nums">↓ {fmtBytes(m.rxRate)}/s</div>
              <div className="whitespace-nowrap font-mono text-[11px] tabular-nums">↑ {fmtBytes(m.txRate)}/s</div>
            </div>
          )}
          {showTotal && (
            <div className="min-w-0 rounded-lg bg-default-100 px-1 py-1">
              <div className="text-[10px] text-default-500">累计</div>
              <div className="whitespace-nowrap font-mono text-[11px] tabular-nums">↑ {fmtBytes(m.cycleTx)}</div>
              <div className="whitespace-nowrap font-mono text-[11px] tabular-nums">↓ {fmtBytes(m.cycleRx)}</div>
            </div>
          )}
        </div>
      )}

      {anyProbe && (
        <div className="space-y-1">
          {!m.online ? (
            <div className="whitespace-nowrap text-[10px] text-default-400">离线中,延迟暂停监测</div>
          ) : !m.probeSupported ? (
            <div className="whitespace-nowrap text-[10px] text-default-400">延迟监测:节点需升级到 1.2.5+</div>
          ) : probes.length === 0 ? (
            <div className="whitespace-nowrap text-[10px] text-default-400">延迟:等待数据</div>
          ) : (
            <>
              {mode === "monitor" && <div className="text-[10px] text-default-500">延迟</div>}
              {probes.map((p) => {
                // 历史不够(刚上线的机器)就至少拿最新的一个点画一个点
                const pts: ProbePoint[] = (hist[String(p.targetId)] || []).length > 0
                  ? hist[String(p.targetId)]
                  : [{ avg: p.avg, loss: p.loss ?? 0 }];
                const dLv = delayLevel(p.avg, region);
                const lLv = lossLevel(p.loss);
                return (
                  <div key={p.targetId} className="flex items-center gap-1.5 whitespace-nowrap">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor(p.avg, region) }}
                    />
                    <span className="w-12 shrink-0 truncate text-[11px] text-default-500" title={p.name}>
                      {p.name}
                    </span>
                    {showDelay ? (
                      <span
                        className="w-[3.2rem] shrink-0 text-right font-mono text-[13px] tabular-nums"
                        style={{ color: levelColor(dLv) }}
                      >
                        {p.avg == null ? "不通" : `${Math.round(p.avg)} ms`}
                      </span>
                    ) : null}
                    {mode === "monitor" && (
                      <HistoryDots points={pts} color={(pt) => dotColor(pt.avg, region)} />
                    )}
                    {showLoss ? (
                      <span
                        className="w-[3.4rem] shrink-0 text-right font-mono text-[13px] tabular-nums"
                        style={{ color: levelColor(lLv) }}
                        title={p.loss == null ? undefined : `丢包 ${p.loss}%`}
                      >
                        {`丢包 ${Math.round(p.loss || 0)}%`}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** 卡片标题行的国旗 + 机器名(两页共用,字体/截断一致) */
export function NodeTitle({
  name,
  region,
  online,
  children,
}: {
  name: string;
  region?: string | null;
  online?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className="shrink-0 text-sm leading-none" title={`地区:${region || "未设置"}`}>
        {regionFlag(region)}
      </span>
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${online ? "bg-success" : "bg-danger"}`}
        title={online ? "在线" : "离线"}
      />
      <span className="truncate text-sm font-semibold" title={name}>{name}</span>
      {online === false ? <span className="shrink-0 text-[10px] text-danger">离线</span> : null}
      {children}
    </div>
  );
}

/**
 * 副行:IPv4(+N) · IPv6 · 系统图标 · 运行 X 天。
 * v4 和 v6 放同一行;放不下只截这一段(省略号 + title 看全量),图标和运行时长不换行。
 */
export function NodeSubLine({
  ip,
  extra = 0,
  ipv6,
  os,
  uptime,
  settings,
  title,
}: {
  ip: string;
  extra?: number;
  ipv6?: string | null;
  os?: string | null;
  uptime?: number | null;
  settings: Settings;
  title?: string;
}) {
  const addr = `${ip || "—"}${extra > 0 ? ` +${extra}` : ""}${ipv6 ? ` · ${ipv6}` : ""}`;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px] text-default-500"
      title={title || addr}
    >
      <span className="min-w-0 truncate font-mono">{addr}</span>
      {os ? (
        <>
          <span className="shrink-0 text-default-300">·</span>
          <span className="shrink-0" title={os}><OsIcon os={os} className="h-3.5 w-3.5" /></span>
        </>
      ) : null}
      {isShown(settings, "show_uptime") && uptime != null ? (
        <>
          <span className="shrink-0 text-default-300">·</span>
          <span className="shrink-0">运行 {fmtUptime(uptime)}</span>
        </>
      ) : null}
    </div>
  );
}

