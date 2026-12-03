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
import { useState } from "react";

// ==================== 地区 ====================

/**
 * 单个国家(手填,存在 node.region)。不再用「大区」:同一个「欧洲」里德国和巴西差 200ms,
 * 一档配色等于没配。留空 = other(🌐 + 最宽的一档),不报错。
 * 老数据里的 eu(旧的「欧洲·其他」)读的时候按 other 处理,不用改库。
 *
 * 【加国家只改这里】国旗不用手写:两位 ISO 3166-1 alpha-2 代码自动拼出 regional indicator
 * (de → 🇩🇪);只有 other 用 🌐。阈值按 tier 走,新国家挂到某个 tier 上就行。
 */
export type RegionTier =
  | "HK" | "NEAR" | "KR" | "SEA" | "SAS" | "ME" | "RU" | "US" | "NA"
  | "EUW" | "EUS" | "EUE" | "OC" | "OCF" | "SA" | "CA" | "AF" | "OTHER";

export type RegionDef = { code: string; name: string; tier: RegionTier; py: string };

/** 按 tier 分组写,「全部」下拉的顺序就是这个顺序 */
const group = (tier: RegionTier, rows: [string, string, string][]): RegionDef[] =>
  rows.map(([code, name, py]) => ({ code, name, tier, py }));

export const REGIONS: RegionDef[] = [
  ...group("HK", [["hk", "香港", "xg"], ["mo", "澳门", "am"]]),
  ...group("NEAR", [["tw", "台湾", "tw"], ["jp", "日本", "rb"]]),
  ...group("KR", [["kr", "韩国", "hg"]]),
  ...group("SEA", [
    ["sg", "新加坡", "xjp"], ["my", "马来西亚", "mlxy"], ["th", "泰国", "tg"],
    ["vn", "越南", "yn"], ["ph", "菲律宾", "flb"], ["id", "印度尼西亚", "ydnxy"],
    ["kh", "柬埔寨", "jpz"], ["la", "老挝", "lw"], ["mm", "缅甸", "md"], ["bn", "文莱", "wl"],
  ]),
  ...group("SAS", [
    ["in", "印度", "yd"], ["pk", "巴基斯坦", "bjst"], ["bd", "孟加拉", "mjl"],
    ["lk", "斯里兰卡", "slk"], ["np", "尼泊尔", "nbe"],
  ]),
  ...group("ME", [
    ["kz", "哈萨克斯坦", "hskst"], ["uz", "乌兹别克斯坦", "wzbkst"], ["ae", "阿联酋", "alq"],
    ["sa", "沙特阿拉伯", "stalb"], ["qa", "卡塔尔", "kte"], ["il", "以色列", "ysl"],
    ["tr", "土耳其", "tqe"], ["jo", "约旦", "yd"], ["lb", "黎巴嫩", "lbn"],
    ["iq", "伊拉克", "ylk"], ["om", "阿曼", "am"], ["kw", "科威特", "kwt"], ["bh", "巴林", "bl"],
  ]),
  ...group("RU", [["ru", "俄罗斯", "els"]]),
  ...group("US", [["us", "美国", "mg"]]),
  ...group("NA", [["ca", "加拿大", "jnd"], ["mx", "墨西哥", "mxg"]]),
  ...group("EUW", [
    ["de", "德国", "dg"], ["gb", "英国", "yg"], ["nl", "荷兰", "hl"], ["fr", "法国", "fg"],
    ["be", "比利时", "bls"], ["lu", "卢森堡", "lsb"], ["ch", "瑞士", "rs"], ["at", "奥地利", "adl"],
    ["ie", "爱尔兰", "ael"], ["dk", "丹麦", "dm"], ["se", "瑞典", "rd"], ["no", "挪威", "nw"],
    ["fi", "芬兰", "fl"], ["is", "冰岛", "bd"],
  ]),
  ...group("EUS", [
    ["it", "意大利", "ydl"], ["es", "西班牙", "xby"], ["pt", "葡萄牙", "pt"], ["gr", "希腊", "xl"],
  ]),
  ...group("EUE", [
    ["pl", "波兰", "bl"], ["cz", "捷克", "jk"], ["sk", "斯洛伐克", "slfk"], ["hu", "匈牙利", "xyl"],
    ["ro", "罗马尼亚", "lmny"], ["bg", "保加利亚", "bljy"], ["rs", "塞尔维亚", "sewy"],
    ["hr", "克罗地亚", "kldy"], ["si", "斯洛文尼亚", "slwny"], ["ua", "乌克兰", "wkl"],
    ["by", "白俄罗斯", "bles"], ["lt", "立陶宛", "ltw"], ["lv", "拉脱维亚", "ltwy"],
    ["ee", "爱沙尼亚", "asny"], ["md", "摩尔多瓦", "medw"], ["al", "阿尔巴尼亚", "aebny"],
    ["mt", "马耳他", "met"], ["cy", "塞浦路斯", "spls"],
  ]),
  ...group("OC", [["au", "澳大利亚", "adly"], ["nz", "新西兰", "xll"]]),
  ...group("OCF", [
    ["fj", "斐济", "fj"], ["pg", "巴布亚新几内亚", "bbyxjny"],
    ["pf", "法属波利尼西亚", "fsblnxy"], ["gu", "关岛", "gd"],
  ]),
  ...group("SA", [
    ["br", "巴西", "bx"], ["ar", "阿根廷", "agt"], ["cl", "智利", "zl"], ["co", "哥伦比亚", "lbly"],
    ["pe", "秘鲁", "ml"], ["ve", "委内瑞拉", "wnrl"], ["ec", "厄瓜多尔", "egde"],
    ["uy", "乌拉圭", "wlg"], ["py", "巴拉圭", "blg"], ["bo", "玻利维亚", "blwy"],
  ]),
  ...group("CA", [
    ["pa", "巴拿马", "bnm"], ["cr", "哥斯达黎加", "gsdlj"], ["gt", "危地马拉", "wdml"],
    ["sv", "萨尔瓦多", "sewd"], ["do", "多米尼加", "dmnj"], ["pr", "波多黎各", "bdlg"],
    ["jm", "牙买加", "ymj"], ["tt", "特立尼达和多巴哥", "tldnddgb"],
  ]),
  ...group("AF", [
    ["za", "南非", "nf"], ["eg", "埃及", "aj"], ["ng", "尼日利亚", "nrly"], ["ke", "肯尼亚", "kny"],
    ["ma", "摩洛哥", "mlg"], ["tn", "突尼斯", "tns"], ["dz", "阿尔及利亚", "aejly"],
    ["gh", "加纳", "jn"], ["tz", "坦桑尼亚", "tsny"], ["sc", "塞舌尔", "sse"],
    ["mu", "毛里求斯", "mls"], ["re", "留尼汪", "lnw"], ["mg", "马达加斯加", "mdjsj"],
    ["mz", "莫桑比克", "msbk"], ["ao", "安哥拉", "agl"], ["na", "纳米比亚", "nmby"],
    ["bw", "博茨瓦纳", "bcwn"], ["zm", "赞比亚", "zby"], ["cm", "喀麦隆", "kml"],
    ["ci", "科特迪瓦", "ktdw"], ["sn", "塞内加尔", "sje"],
  ]),
  ...group("OTHER", [["other", "其他", "qt"]]),
];

const REGION_BY_CODE: Record<string, RegionDef> = Object.fromEntries(
  REGIONS.map((r) => [r.code, r]),
);

/**
 * 国旗用 flag-icons 包里的真实 SVG(4x3),不用 emoji:
 * Windows 的 Segoe UI Emoji 不画国旗,🇺🇸 会退化成「US」两个字母。
 * 这里把 271 个国旗 svg 作为静态资源收进来(只在用到时才下载),用图片而不是 CSS 背景:
 * 只有 <img> 才有 onError,才能做到「加载失败就退成两位代码的小徽章」,不会出现破图。
 */
const FLAG_URLS = import.meta.glob("../../node_modules/flag-icons/flags/4x3/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const FLAG_BY_CODE: Record<string, string> = {};
for (const [path, url] of Object.entries(FLAG_URLS)) {
  const m = path.match(/\/([a-z]{2})\.svg$/);
  if (m) FLAG_BY_CODE[m[1]] = url;
}

/** 认不出的地区:内联小地球(不引图片,永远不会失败) */
function GlobeFallback({ title, className = "" }: { title?: string; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${className}`} title={title} role="img" aria-label={title || "其他"}>
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
        <circle cx="8" cy="8" r="6.2" />
        <path d="M1.8 8h12.4M8 1.8c1.9 1.8 2.8 3.9 2.8 6.2S9.9 12.4 8 14.2C6.1 12.4 5.2 10.3 5.2 8S6.1 3.6 8 1.8z" />
      </svg>
    </span>
  );
}

/**
 * 地区国旗:宽 18px 高 13px、圆角 2px,不许把标题行撑高或换行。
 * other / 空 / 认不出的代码 → 地球;图片加载失败 → 两位代码的小徽章。
 */
export function RegionFlag({
  code,
  title,
  className = "",
}: {
  code?: string | null;
  title?: string;
  className?: string;
}) {
  const c = (code || "").trim().toLowerCase();
  const name = title || REGION_BY_CODE[c]?.name || "未设置";
  const [broken, setBroken] = useState(false);

  // other / 空 / 非法代码:没有对应国旗,画地球
  if (!c || c === "other" || !/^[a-z]{2}$/.test(c)) {
    return <GlobeFallback title={name} className={className} />;
  }

  const url = FLAG_BY_CODE[c];
  if (!url || broken) {
    // 兜底:两位代码的小徽章,尺寸和国旗完全一致,标题行高度不变
    return (
      <span
        className={`inline-flex h-[13px] w-[18px] shrink-0 items-center justify-center rounded-[2px] bg-default-200 text-[8px] font-semibold uppercase leading-none text-default-600 ${className}`}
        title={name}
        role="img"
        aria-label={name}
      >
        {c}
      </span>
    );
  }

  return (
    <img
      src={url}
      alt={name}
      title={name}
      draggable={false}
      onError={() => setBroken(true)}
      className={`h-[13px] w-[18px] shrink-0 rounded-[2px] object-cover ring-1 ring-black/10 ${className}`}
      style={{ display: "inline-block" }}
    />
  );
}

/** 兼容老值:eu(旧的「欧洲·其他」)→ other;认不出/为空 → other */
export const normalizeRegion = (region?: string | null): string => {
  const k = (region || "").trim().toLowerCase();
  if (k === "eu") return "other";
  return REGION_BY_CODE[k] ? k : "other";
};

/** 地区代码(给 RegionFlag 用);没填 = 空串 */
export const regionCode = (region?: string | null): string => {
  const k = (region || "").trim().toLowerCase();
  if (!k || k === "eu") return k === "eu" ? "other" : "";
  return REGION_BY_CODE[k] ? k : "";
};

/** 中文名,给下拉和 title 用;没填 = 未设置 */
export const regionLabel = (region?: string | null): string => {
  const k = (region || "").trim().toLowerCase();
  if (!k) return "未设置";
  return REGION_BY_CODE[k === "eu" ? "other" : k]?.name || "未设置";
};

export const COLOR_GREEN = "#22c55e";
export const COLOR_DEEP_GREEN = "#059669";
export const COLOR_YELLOW = "#eab308";
export const COLOR_ORANGE = "#f97316";
export const COLOR_RED = "#ef4444";

/**
 * 延迟分档(毫秒):[绿上界, 黄上界, 橙上界],超过橙上界 = 红。
 * 不是按物理距离算的,是按「这类地方的好线路平时能跑到多少」定的:
 * 线路烂的地方(巴西/非洲)绿档给得很宽,否则好机器也永远显示橙色。
 */
const TIER_STEPS: Record<RegionTier, [number, number, number]> = {
  HK: [60, 110, 170],
  NEAR: [75, 125, 185],
  KR: [80, 130, 190],
  SEA: [100, 160, 220],
  SAS: [130, 200, 280],
  ME: [170, 250, 330],
  RU: [155, 235, 315],
  US: [180, 260, 340],
  NA: [210, 290, 370],
  EUW: [210, 290, 370],
  EUS: [220, 300, 380],
  EUE: [225, 305, 385],
  OC: [180, 260, 340],
  OCF: [230, 310, 390],
  SA: [310, 390, 470],
  CA: [250, 330, 410],
  AF: [300, 380, 460],
  OTHER: [240, 320, 400],
};

/** 某个地区用哪一档阈值(认不出 → OTHER) */
export const tierSteps = (region?: string | null): [number, number, number] =>
  TIER_STEPS[REGION_BY_CODE[normalizeRegion(region)]?.tier || "OTHER"];

/** 延迟数值和色块用同一个函数,保证颜色一致 */
export const delayColor = (avg: number | null | undefined, region?: string | null): string => {
  if (avg == null || !isFinite(avg)) return COLOR_RED;
  const steps = tierSteps(region);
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
  const steps = tierSteps(region);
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

// ==================== 三网线路类型 ====================

/**
 * 线路档次 → 显示文字 / AS / 颜色。
 * 值来自后端 LineDetectService:cn2/ctg/163、9929/cug/4837、cmin2/cmi/9808、red(直连)、err(测失败),
 * 以及借道 via_ct/via_cu/via_cm(本家路径里没有自己的 AS,走的是别家)。
 * 借道时后端还会给一个「被借那家的档次」(cmi/9808/cn2…,存在 line_xx_via),所以卡片上能写清
 * 「借道移动 CMI」,颜色也跟被借的那条线走。
 * 这里和卡片、曲线弹窗共用同一份映射,改一处两边都变。
 */
export const LINE_TEXT: Record<string, string> = {
  cn2: "CN2", ctg: "CTG", "163": "163",
  "9929": "9929", cug: "CUG", "4837": "4837",
  cmin2: "CMIN2", cmi: "CMI", "9808": "9808",
  via_ct: "借道电信", via_cu: "借道联通", via_cm: "借道移动",
  red: "直连",
};

/** 哪些值是「借道」——这几个的颜色/AS 都跟被借的那条线走,不是本家 */
export const LINE_VIA: Record<string, boolean> = {
  via_ct: true, via_cu: true, via_cm: true,
};

export const LINE_AS: Record<string, string> = {
  cn2: "AS4809", ctg: "AS23764", "163": "AS4134",
  "9929": "AS9929", cug: "AS10099", "4837": "AS4837",
  cmin2: "AS58807", cmi: "AS58453", "9808": "AS9808",
};

/** 四档配色:绿 / 蓝 / 橙 / 红 */
export const LINE_TIER_COLOR: Record<string, string> = {
  cn2: "#22c55e", ctg: "#3b82f6", "163": "#f97316",
  "9929": "#22c55e", cug: "#3b82f6", "4837": "#f97316",
  cmin2: "#22c55e", cmi: "#3b82f6", "9808": "#f97316",
  red: "#ef4444",
};

export const LINE_NEUTRAL = "#9ca3af";

/**
 * 线路显示文字。via = 借道时被借那家的档次代号(后端 line_xx_via):
 *   cn2 → CN2、red → 直连、via_cm + cmi → 「借道移动 CMI」。
 * 没测过 / 测失败 / 认不出的值 → 「?」。
 */
export const lineText = (v?: string | null, via?: string | null): string => {
  if (!v || v === "err" || !LINE_TEXT[v]) return "?";
  const base = LINE_TEXT[v];
  if (LINE_VIA[v]) {
    // 老记录只有 via_xx、没有明细:退成「借道移动」,不瞎猜借的是哪条线
    const t = via ? LINE_TEXT[via] : null;
    return t ? `${base} ${t}` : base;
  }
  return base;
};

/** 线路颜色:借道用「被借那条线」的档次颜色(借到 CMI 就是蓝的);明细缺失时给中性灰 */
export const lineColor = (v?: string | null, via?: string | null): string => {
  if (!v || v === "err") return LINE_NEUTRAL;
  if (LINE_VIA[v]) return (via && LINE_TIER_COLOR[via]) || LINE_NEUTRAL;
  return LINE_TIER_COLOR[v] || LINE_NEUTRAL;
};

/** hover 用的 AS 号:借道时给被借那条线的(AS58453),不是借道方自己的 */
export const lineAs = (v?: string | null, via?: string | null): string | undefined => {
  if (!v) return undefined;
  if (LINE_VIA[v]) return via ? LINE_AS[via] : undefined;
  return LINE_AS[v];
};

/** 检测时间(毫秒)→「2026-12-02 10:30」;没有就空串 */
export const fmtCheckedAt = (ms?: number | null): string => {
  if (!ms || !isFinite(ms)) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};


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

/** 字节 → 数字(不带单位),计量单位统一成 G:47 / 0.6 / 800 */
const gbNum = (bytes: number): string => {
  const gb = bytes / 1024 ** 3;
  return gb >= 10 ? gb.toFixed(0) : gb.toFixed(1);
};

/**
 * 字节 → 「5.5G」这种一格内放得下的短格式(两位数列布局用)。
 * 和 fmtGb 分开:fmtGb 的输出带空格 + GB,老地方还在用,别改。
 */
export const fmtG = (bytes?: number | null): string => {
  if (bytes == null) return "—";
  return `${gbNum(bytes)}G`;
};

/** 只给数字不带 G(「0.6/3.8G」里前面那个) */
export const fmtGNum = (bytes?: number | null): string => {
  if (bytes == null) return "—";
  return gbNum(bytes);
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

/** scope: monitor 只在监控页 / card 只在转发机页 / both 两边都有(前端按页面过滤) */
export type MonitorProbe = { targetId: number; name: string; avg: number | null; loss: number | null; scope?: string | null };

/** /monitor/overview 单个元素的形状(只列卡片用到的字段) */
export type MonitorNode = {
  id: number;
  online?: boolean;
  cpu?: number | null;
  mem?: number | null;
  rxRate?: number | null;
  txRate?: number | null;
  /** 瞬时速度(最近一次上报窗口);拿不到就退回 rxRate/txRate */
  rxNow?: number | null;
  txNow?: number | null;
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
  /** 三网线路类型:cn2/ctg/163、9929/cug/4837、cmin2/cmi/9808、via_ct/via_cu/via_cm(借道)、red、err;null = 没测过 */
  lineCt?: string | null;
  lineCu?: string | null;
  lineCm?: string | null;
  /** 借道时被借那家的档次(cmi/cmin2/9808…),没借道 = null */
  lineCtVia?: string | null;
  lineCuVia?: string | null;
  lineCmVia?: string | null;
  /** 上次检测时间(毫秒) */
  lineChecked?: number | null;
  /** 节点端是否支持 LineDetect(1.4.1+);false = 显示「需升级节点端」 */
  lineSupported?: boolean;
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

/**
 * 一格指标(两列布局里占半宽):label + 百分比 / 细条 / 一行小字。
 * 三行结构固定,没数据时用占位条 + 「—」,和高低对齐的另一格一样高。
 * 宽度只有半张卡,所以全部 whitespace-nowrap,小字也压到 10px。
 */
function MetricRow({ label, pct, detail }: { label: string; pct: number | null; detail?: string | null }) {
  const v = pct == null ? null : Math.max(0, Math.min(100, pct));
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
        <span className="text-[11px] text-default-500">{label}</span>
        <span className="text-[11px] font-mono tabular-nums">
          {v == null ? "—" : `${v.toFixed(1)}%`}
        </span>
      </div>
      {v == null ? (
        // 没数据(M.1.3.0 / 没上报):留一条灰条占高度,两个格子才对齐
        <div className="mt-1 h-1.5 w-full rounded-full bg-default-100" />
      ) : (
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-default-200">
          <div className="h-full rounded-full" style={{ width: `${v}%`, backgroundColor: barColor(v) }} />
        </div>
      )}
      <div className="mt-0.5 truncate whitespace-nowrap text-[10px] tabular-nums text-default-400" title={detail || undefined}>
        {detail || "—"}
      </div>
    </div>
  );
}

/** 一排历史采样点:转发机卡片 10 个 4px/2px,监控页 16 个 5px/4px —— 都靠右、不换行 */
function HistoryDots({
  points,
  color,
  count,
  size,
  gap,
}: {
  points: ProbePoint[];
  color: (p: ProbePoint) => string;
  count: number;
  size: number;
  gap: number;
}) {
  const shown = points.slice(-count);
  return (
    // justify-start:圆点紧跟在延迟数字后面(原来是 justify-end,被推到最右边、看起来像丢包的)
    <div className="flex shrink-0 items-center justify-start" style={{ gap }}>
      {shown.map((p, i) => (
        <span
          key={i}
          className="shrink-0 rounded-full"
          style={{ width: size, height: size, backgroundColor: color(p) }}
        />
      ))}
    </div>
  );
}

type StatsMode = "card" | "monitor" | "status";

/**
 * 显示开关的 key 前缀:
 *   card    → card_*(转发机页自己一套)
 *   monitor → show_*(监控页 / 状态页)
 * 两套互不影响:监控页关掉 CPU,转发机卡片照样显示。
 */
const prefixOf = (mode: StatsMode) => (mode === "card" ? "card_" : "show_");

/** 圆点颜色:有数据就按延迟档位上色(快=绿),只有没数据才灰 */
const dotColor = (avg: number | null, region?: string | null): string => {
  if (avg == null || !isFinite(avg)) return NEUTRAL_DOT;
  return delayColor(avg, region);
};

/**
 * 三网线路类型一行:电信 / 联通 / 移动 三个标签并排,字号 10px,三列等宽铺满卡片、内容居中、绝不换行。
 * - 节点端 < 1.4.1 → 「线路:需升级节点端」
 * - 三列都还没有值 → 「线路:未测」
 * - 单个运营商测失败(err) / 还没值 → 那个显示「?」,其它照常
 * - 借道写明借的是哪条线:via_cm + cmi → 「借道移动 CMI」,颜色用被借那条线的档次色
 * hover 显示「电信 CN2 (AS4809) · 联通 借道移动 CMI (AS58453) · 移动 CMI (AS58453) · 2026-12-02 10:30 检测」
 */
function LineRow({ m }: { m: MonitorNode }) {
  if (m.lineSupported === false) {
    return <div className="whitespace-nowrap text-[10px] leading-none text-default-400">线路:需升级节点端</div>;
  }
  const ct = m.lineCt || null;
  const cu = m.lineCu || null;
  const cm = m.lineCm || null;
  if (!ct && !cu && !cm) {
    return <div className="whitespace-nowrap text-[10px] leading-none text-default-400">线路:未测</div>;
  }

  const items: { label: string; v: string | null; via: string | null }[] = [
    { label: "电信", v: ct, via: m.lineCtVia || null },
    { label: "联通", v: cu, via: m.lineCuVia || null },
    { label: "移动", v: cm, via: m.lineCmVia || null },
  ];
  const at = fmtCheckedAt(m.lineChecked);
  const hover = items
    .map((it) => {
      if (!it.v) return `${it.label} ?`;
      if (it.v === "err") return `${it.label} 测失败`;
      const as = lineAs(it.v, it.via);
      return `${it.label} ${lineText(it.v, it.via)}${as ? ` (${as})` : ""}`;
    })
    .join(" · ") + (at ? ` · ${at} 检测` : "");

  return (
    <div
      className="grid w-full grid-cols-3 gap-2 whitespace-nowrap text-[10px] leading-none"
      title={hover}
    >
      {items.map((it) => (
        <span key={it.label} className="min-w-0 text-center whitespace-nowrap">
          <span className="text-default-500">{it.label} </span>
          <span className="font-medium" style={{ color: lineColor(it.v, it.via) }}>
            {it.v === "err" ? "?" : lineText(it.v, it.via)}
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * 监控数据区:指标条 + 网速/累计两格 + 三网一行。
 * m 为 null = 没拉到监控数据 → 整个区域不渲染(卡片上没有这一块,也不会报错)。
 * mode=card    转发机卡片:三网每行 圆点+运营商+延迟+【10 个历史小圆点】+丢包
 * mode=monitor 监控页:同样一行,历史圆点 16 个(5px)
 * mode=status  公开状态页:和 card 一样 10 个圆点,但读 show_* 开关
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

  const p = prefixOf(mode);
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
  const resetShort = `${String(new Date().getMonth() + 1).padStart(2, "0")}/${String(m.resetDay || 1).padStart(2, "0")}`;

  const showCpu = isShown(settings, p + "cpu");
  const showMem = isShown(settings, p + "mem");
  const showDisk = isShown(settings, p + "disk");
  const showTraffic = isShown(settings, p + "traffic");
  const showSpeed = isShown(settings, p + "speed");
  const showTotal = isShown(settings, p + "total");
  const showDelay = isShown(settings, p + "probe_delay");
  const showLoss = isShown(settings, p + "probe_loss");
  const showLoad = isShown(settings, p + "load");
  // 三网线路类型:转发机页 card_line / 监控页 show_line,默认开。
  // 公开状态页(mode=status)不显示 —— 这行只给车主自己看。
  const showLine = mode !== "status" && isShown(settings, p + "line");

  // 两列布局,小字必须短:CPU「N核 · 1 5 15 分钟负载」(空格分隔,省宽度),内存/硬盘「已用/总量G」,流量带重置日
  const cpuDetail = cores != null
    ? `${cores}核${showLoad && l1 != null ? ` · ${l1.toFixed(2)} ${(l5 ?? 0).toFixed(2)} ${(l15 ?? 0).toFixed(2)}` : ""}`
    : null;
  const memDetail = memUsed != null && memTotal ? `${fmtGNum(memUsed)}/${fmtG(memTotal)}` : null;
  const diskDetail = diskUsed != null && diskTotal ? `${fmtGNum(diskUsed)}/${fmtG(diskTotal)}` : null;
  const trafficDetail = quota > 0
    ? `${fmtGNum(used)}/${quotaGb}G · ${resetShort}`
    : `不限 · ${fmtG(used)} · ${resetShort}`;

  const anyMetric = showCpu || showMem || showDisk || showTraffic;
  const anyBlock = showSpeed || showTotal;
  const anyProbe = showDelay || showLoss;
  const probes = m.probes || [];
  const hist = m.probeHistory || {};
  // 两页统一:15 个 4px 的点(2px 间距)。
  // 卡片固定 22rem = 352px,内宽约 328px。三网行现在是「上海电信 145ms ●… 0% ●…」:
  //   固定部分约 135px(圆点 6 + 地区名 40 + 延迟 45 + 百分比 22 + 各段间距)
  //   两串圆点 15 × 6px = 90px,合计 180px
  //   整行约 315px,离 328px 还剩十几 px,既填满又不溢出。
  // 【别调回 16 个或 5px】16 个 + 四字地区就顶到 330px 以上,卡片会被撑出横向滚动条。
  // 圆点列是**定宽**的:15 个 4px 点 + 14 个 2px 间距 = 88px,永远是 88px。
  // 这一行的每一列(运营商/延迟/延迟点/丢包/丢包点)都写死了宽度,
  // 数字从 35ms 变成 145ms、丢包从 0% 变成 12%,都只在各自格子里右对齐地变,
  // 其它列一格不动 —— 不会抖、不会左右跑、也不会把卡片撑出横向滚动条。
  const dotCount = 14;
  const dotSize = 4;
  const dotGap = 2;
  /** 一串圆点的实际宽度:14*4 + 13*2 = 82 */
  const dotWidth = dotCount * dotSize + (dotCount - 1) * dotGap;

  return (
    <div className="space-y-2.5">
      {anyMetric && (
        // 两列一行:CPU | 内存,硬盘 | 流量。每格定宽一半,永远不换行,比竖排四行省一半高度
        <div className="grid grid-cols-2 items-start gap-x-3 gap-y-2">
          {showCpu && <MetricRow label="CPU" pct={cpu} detail={cpuDetail} />}
          {showMem && <MetricRow label="内存" pct={mem} detail={memDetail} />}
          {showDisk && <MetricRow label="硬盘" pct={diskPct} detail={diskDetail} />}
          {showTraffic && <MetricRow label="流量" pct={trafficPct} detail={trafficDetail} />}
        </div>
      )}

      {anyBlock && (
        // 竖排标签(用户指定的样子):
        //   网 ↑          累 ↑
        //   速 ↓          积 ↓
        // 两组居中、中间留空;↑/↓ 的数字各自定宽,739 B/s 变成 1.2 MB/s 时整行不会跟着抖。
        <div className="flex items-center justify-center gap-5 text-[11px] leading-tight tabular-nums">
          {showSpeed && (
            <div className="grid grid-cols-[auto_5.4rem] items-center gap-x-1 gap-y-0.5">
              <span className="text-[10px] text-default-500">网</span>
              <span className="text-left font-mono text-primary">↑ {fmtBytes(num(m.rxNow) ?? m.rxRate)}/s</span>
              <span className="text-[10px] text-default-500">速</span>
              <span className="text-left font-mono text-secondary">↓ {fmtBytes(num(m.txNow) ?? m.txRate)}/s</span>
            </div>
          )}
          {showTotal && (
            <div className="grid grid-cols-[auto_5.4rem] items-center gap-x-1 gap-y-0.5">
              <span className="text-[10px] text-default-500">累</span>
              <span className="text-left font-mono text-primary">↑ {fmtBytes(m.cycleTx)}</span>
              <span className="text-[10px] text-default-500">积</span>
              <span className="text-left font-mono text-secondary">↓ {fmtBytes(m.cycleRx)}</span>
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
              {probes.map((pb) => {
                const pts: ProbePoint[] = (hist[String(pb.targetId)] || []).length > 0
                  ? hist[String(pb.targetId)]
                  : [{ avg: pb.avg, loss: pb.loss ?? 0 }];
                const dLv = delayLevel(pb.avg, region);
                const lLv = lossLevel(pb.loss);
                return (
                  <div
                    key={pb.targetId}
                    // 固定列宽(6 + 40 + 48 + 82 + 8 + 28 + 82 = 294,加 6 个 4px 间距 = 318)。
                    // 卡片内宽约 328,两边各留几 px。列宽全写死:
                    // 延迟从 35ms 变 145ms、丢包从 0% 变 12%,都只在各自格子里右对齐地变,
                    // 圆点列宽度恒等,整行不会抖、不会左右跑、也不会撑出横向滚动条。
                    className="grid items-center whitespace-nowrap"
                    style={{
                      gridTemplateColumns: [
                        "0.375rem",                       // 状态点
                        "2.5rem",                         // 运营商(4 字,再多就省略号)
                        showDelay ? "3rem" : "",          // 延迟:3 位数 + ms 也放得下
                        showDelay ? `${dotWidth}px` : "", // 延迟圆点串(定宽)
                        showDelay && showLoss ? "0.5rem" : "", // 两组之间的空档
                        showLoss ? "1.75rem" : "",        // 丢包百分比
                        showLoss ? `${dotWidth}px` : "",  // 丢包圆点串(定宽)
                      ].filter(Boolean).join(" "),
                      columnGap: "0.25rem",
                    }}
                    title={[
                      pb.name,
                      pb.avg == null ? "不通" : `${Math.round(pb.avg)} ms`,
                      `丢包 ${Math.round(pb.loss || 0)}%`,
                      mode === "monitor" ? "每 5 分钟一个点" : "最近 10 次采样(约 50 分钟)",
                    ].join(" · ")}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor(pb.avg, region) }}
                    />
                    <span className="truncate text-[10px] text-default-500" title={pb.name}>{pb.name}</span>
                    {showDelay ? (
                      <span
                        className="text-right font-mono text-[13px] tabular-nums"
                        style={{ color: levelColor(dLv) }}
                      >
                        {pb.avg == null ? "不通" : `${Math.round(pb.avg)}ms`}
                      </span>
                    ) : null}
                    {showDelay && (
                      <HistoryDots
                        points={pts}
                        color={(pt) => dotColor(pt.avg, region)}
                        count={dotCount}
                        size={dotSize}
                        gap={dotGap}
                      />
                    )}
                    {showDelay && showLoss ? <span aria-hidden className="block h-1" /> : null}
                    {showLoss ? (
                      <span
                        className="text-right font-mono text-[13px] tabular-nums"
                        style={{ color: levelColor(lLv) }}
                      >
                        {`${Math.round(pb.loss || 0)}%`}
                      </span>
                    ) : null}
                    {showLoss && (
                      <HistoryDots
                        points={pts}
                        color={(pt) => levelColor(lossLevel(pt.loss))}
                        count={dotCount}
                        size={dotSize}
                        gap={dotGap}
                      />
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}

      {/* 三网线路类型:卡片最底部一行,10px,绝不换行 */}
      {showLine && <LineRow m={m} />}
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
      <RegionFlag code={regionCode(region)} title={`地区:${regionLabel(region)}`} />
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
 * 公开状态页不传 ip(隐私),这时只画系统图标和运行时长。
 */
export function NodeSubLine({
  ip,
  extra = 0,
  ipv6,
  os,
  uptime,
  settings,
  mode = "card",
  title,
}: {
  ip?: string | null;
  extra?: number;
  ipv6?: string | null;
  os?: string | null;
  uptime?: number | null;
  settings: Settings;
  mode?: StatsMode;
  title?: string;
}) {
  const addr = ip
    ? `${ip}${extra > 0 ? ` +${extra}` : ""}${ipv6 ? ` · ${ipv6}` : ""}`
    : "";
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[10px] text-default-500"
      title={title || addr || undefined}
    >
      {addr ? <span className="min-w-0 truncate font-mono">{addr}</span> : null}
      {os ? (
        <>
          {addr ? <span className="shrink-0 text-default-300">·</span> : null}
          <span className="shrink-0" title={os}><OsIcon os={os} className="h-3.5 w-3.5" /></span>
        </>
      ) : null}
      {isShown(settings, prefixOf(mode) + "uptime") && uptime != null ? (
        <>
          {(addr || os) ? <span className="shrink-0 text-default-300">·</span> : null}
          <span className="shrink-0">运行 {fmtUptime(uptime)}</span>
        </>
      ) : null}
    </div>
  );
}

