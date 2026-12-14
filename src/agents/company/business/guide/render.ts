import { z } from "zod";
import { sha256 } from "../../../../lib/sha256.ts";
import {
  MOMENTUM_SIGNALS,
  OUTLOOK_SIGNALS,
  type BusinessMapCandidate,
  type BusinessMapDirectory,
  type BusinessMapDocument,
  type GuideSourceCategory,
} from "../publication/contract.ts";
import {
  BUSINESS_ARCHETYPES,
  LENS_IDS,
  LIFECYCLE_STAGES,
  SECTION_KINDS,
} from "./lenses.ts";

const text = z.string().trim().min(1);
const statement = z.object({ text, sourceIds: z.array(text).min(1) });
const section = z.object({
  anchor: z.string().regex(/^[a-z][a-z0-9-]*$/),
  title: text,
  lensId: z.enum(LENS_IDS).optional(),
  emphasis: z.enum(["primary", "standard", "supporting"]).optional(),
  kind: z.enum(SECTION_KINDS),
  lead: statement,
  peerIds: z.array(text).max(6).optional(),
  items: z.array(statement.extend({
    label: text,
    tag: z.string().trim().min(1).max(60).optional(),
    metric: z.string().trim().min(1).max(80).optional(),
    bucket: z.enum(["external", "internal", "gap"]).optional(),
  })),
});

const KPI_TONE_ALIASES: Record<string, "up" | "down" | "neutral"> = {
  positive: "up",
  bullish: "up",
  good: "up",
  negative: "down",
  warning: "down",
  cautious: "down",
  bearish: "down",
  risk: "down",
  mixed: "neutral",
  flat: "neutral",
  info: "neutral",
};

function normalizeKpiTone(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const v = raw.trim().toLowerCase();
  return KPI_TONE_ALIASES[v] ?? v;
}

export const guideDraft = z.object({
  businessProfile: z.object({
    archetypes: z.array(z.enum(BUSINESS_ARCHETYPES)).min(1).max(2),
    lifecycle: z.enum(LIFECYCLE_STAGES),
    profileLabel: text.max(80),
  }).optional(),
  investmentRole: text.max(60),
  momentumSignal: z.enum(MOMENTUM_SIGNALS),
  momentumLabel: text.max(48),
  outlookSignal: z.enum(OUTLOOK_SIGNALS),
  outlookLabel: text.max(60),
  outlookHeadline: text.max(240),
  summary: statement,
  causalChain: z.array(z.object({
    stage: text.max(60),
    text: text.max(500),
    sourceIds: z.array(text).min(1),
  })).min(2).max(6).optional(),
  customKpis: z.array(z.object({
    label: text.max(64),
    value: text.max(80),
    tone: z.preprocess(normalizeKpiTone, z.enum(["up", "down", "neutral"])).optional(),
    sourceIds: z.array(text).min(1),
  })).max(4).optional(),
  sections: z.array(section).min(1),
});

export type GuideDraft = z.infer<typeof guideDraft>;
export type GuideSource = BusinessMapDocument["sources"][number];
export type RevenuePoint = {
  periodEnd: string;
  amount: number;
  yoyPct?: number | null;
  operatingIncome?: number | null;
  opMarginPct?: number | null;
  sourceIds?: string[];
};
export type GuidePeerBenchmark = {
  id: string;
  ticker: string;
  segmentName: string;
  periodEnd: string;
  currency: string;
  revenue: number;
  yoyGrowthPct: number | null;
  companyOpMarginPct: number | null;
  companyCapexToRevPct: number | null;
  tier: "direct" | "partial" | "peer";
  sector: string;
  sourceId: string;
};
export type GuideBusiness = {
  businessId: string;
  title: string;
  revenue: number | null;
  revenueSharePct: number | null;
  yoyGrowthPct: number | null;
  qoqGrowthPct: number | null;
  yoyAccelPts?: number | null;
  operatingIncome?: number | null;
  operatingIncomeYoyPct?: number | null;
  operatingMarginPct?: number | null;
  operatingMarginYoyPts?: number | null;
  operatingIncomeSharePct?: number | null;
  incrementalEbitContributionPct?: number | null;
  margin100bpsAnnualEbitImpact?: number | null;
  peerBenchmarks?: GuidePeerBenchmark[];
  history: RevenuePoint[];
};
export type DrawnBusiness = { entry: BusinessMapDirectory["businesses"][number]; document: BusinessMapDocument };

const SOURCE_CATEGORY_LABELS: Record<GuideSourceCategory, string> = {
  sec: "SEC 文件",
  transcript: "业绩电话会",
  research: "外部研究",
  product: "官方资料",
};

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const formatMoneyCn = (amount: number, currency: string) => {
  if (Math.abs(amount) >= 1e8) {
    return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(amount / 1e8)} 亿 ${escape(currency)}`;
  }
  return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(amount / 1e6)} 百万 ${escape(currency)}`;
};

const formatDeltaPct = (pct: number) => `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
const formatDeltaPts = (pts: number) => `${pts > 0 ? "+" : ""}${pts.toFixed(1)}pp`;

export const guideCSS = `
:root{color-scheme:light dark;--guide-canvas:#f3f5f2;--guide-ink:#13231f;--guide-secondary:#55685f;--guide-rule:color-mix(in srgb,#0b1f1a 11%,transparent);--guide-track:#e9efea;--guide-bar:#096b5f;--guide-raised:#e9efea;--guide-accent:#006f91;--guide-up:#096b5f;--guide-down:#a33d34;--guide-shift:#91501b}
@media(prefers-color-scheme:dark){:root{--guide-canvas:#000000;--guide-ink:#ffffff;--guide-secondary:#a1a1a6;--guide-rule:color-mix(in srgb,#ffffff 12%,transparent);--guide-track:#141414;--guide-bar:#79d9cd;--guide-raised:#262629;--guide-accent:#29c7ff;--guide-up:#79d9cd;--guide-down:#f08e83;--guide-shift:#e8b777}}
.business-guide{font:inherit;color:var(--guide-ink);line-height:1.65;overflow-wrap:anywhere}
.business-guide>h1{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}
.business-guide h2{font-size:1.1em;font-weight:650;margin:0 0 .5em;line-height:1.35}
.business-guide p{margin:.42em 0}
.business-guide a{color:inherit;text-decoration:underline;text-underline-offset:.16em}
.business-guide sup{font-size:.72em;margin-inline-start:.2em;color:var(--guide-secondary)}
.business-guide sup a{text-decoration:none;color:var(--guide-accent)}
.business-guide .verdict-band{padding-top:4px}
.business-guide .badges{display:flex;flex-wrap:wrap;align-items:center;gap:.45em;margin-bottom:.65em}
.business-guide .badge{display:inline-flex;align-items:center;gap:.38em;font-size:.78em;font-weight:600;line-height:1.2;padding:.28em .7em;border-radius:999px;background:var(--guide-raised);color:var(--guide-ink)}
.business-guide .badge-dot{width:.48em;height:.48em;border-radius:999px;background:currentColor;flex-shrink:0}
.business-guide .badge.tone-positive,.business-guide .badge.mom-accelerating{color:var(--guide-up);background:color-mix(in srgb,var(--guide-up) 14%,transparent)}
.business-guide .badge.tone-mixed,.business-guide .badge.mom-investing{color:var(--guide-shift);background:color-mix(in srgb,var(--guide-shift) 14%,transparent)}
.business-guide .badge.tone-cautious,.business-guide .badge.mom-decelerating{color:var(--guide-down);background:color-mix(in srgb,var(--guide-down) 14%,transparent)}
.business-guide .badge.mom-steady{color:var(--guide-accent);background:color-mix(in srgb,var(--guide-accent) 14%,transparent)}
.business-guide .badge.profile-tag{color:var(--guide-secondary);background:color-mix(in srgb,var(--guide-secondary) 11%,transparent)}
.business-guide .lead-thesis{font-size:1.02em;line-height:1.65;margin:.3em 0 .9em}
.business-guide .causal-chain{margin:.85em 0 .25em;padding:.65em .8em;border-radius:12px;background:color-mix(in srgb,var(--guide-raised) 52%,transparent);border:1px solid var(--guide-rule)}
.business-guide .causal-chain-head{font-size:.74em;font-weight:650;color:var(--guide-secondary);margin-bottom:.42em;letter-spacing:.02em}
.business-guide .causal-chain-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.44em}
.business-guide .causal-step{position:relative;padding-left:1.05em;font-size:.9em;line-height:1.5}
.business-guide .causal-step::before{content:"";position:absolute;left:.18em;top:.48em;width:.42em;height:.42em;border-radius:999px;background:var(--guide-accent)}
.business-guide .causal-step:not(:last-child)::after{content:"";position:absolute;left:.36em;top:1.05em;bottom:-.55em;width:1.5px;background:var(--guide-rule)}
.business-guide .causal-stage{font-weight:650;font-size:.82em;color:var(--guide-accent);margin-right:.42em}
.business-guide .causal-steps{list-style:none;margin:.8em 0 0;padding:0;counter-reset:cstep;display:flex;flex-direction:column;gap:.65em}
.business-guide .causal-steps li{counter-increment:cstep;position:relative;padding-left:1.55em}
.business-guide .causal-steps li::before{content:counter(cstep);position:absolute;left:0;top:.14em;width:1.18em;height:1.18em;border-radius:999px;background:color-mix(in srgb,var(--guide-accent) 16%,transparent);color:var(--guide-accent);font-size:.74em;font-weight:700;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
.business-guide .causal-steps li:not(:last-child)::after{content:"";position:absolute;left:.56em;top:1.45em;bottom:-.65em;width:1.5px;background:var(--guide-rule)}
.business-guide .driver-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:.55em;margin-top:.8em}
.business-guide .driver-card{border:1px solid var(--guide-rule);border-radius:12px;padding:.68em .82em;background:color-mix(in srgb,var(--guide-raised) 44%,transparent);min-width:0}
.business-guide .driver-card-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.35em .6em;margin-bottom:.25em}
.business-guide .driver-card p{margin:0}
.business-guide .metric-pill{font-size:.76em;font-weight:650;color:var(--guide-accent);background:color-mix(in srgb,var(--guide-accent) 13%,transparent);padding:.1em .5em;border-radius:999px;font-variant-numeric:tabular-nums;max-width:100%}
.business-guide .risk-groups{display:flex;flex-direction:column;gap:.7em;margin-top:.8em}
.business-guide .risk-group{border:1px solid var(--guide-rule);border-left:3px solid var(--guide-accent);border-radius:10px;padding:.6em .8em;background:color-mix(in srgb,var(--guide-raised) 36%,transparent)}
.business-guide .risk-group.risk-bucket-external{border-left-color:var(--guide-down)}
.business-guide .risk-group.risk-bucket-internal{border-left-color:var(--guide-shift)}
.business-guide .risk-group.risk-bucket-gap{border-left-color:var(--guide-accent)}
.business-guide .risk-group-head{font-size:.8em;font-weight:700;margin-bottom:.3em;color:var(--guide-secondary)}
.business-guide .risk-group.risk-bucket-external .risk-group-head{color:var(--guide-down)}
.business-guide .risk-group.risk-bucket-internal .risk-group-head{color:var(--guide-shift)}
.business-guide .risk-group.risk-bucket-gap .risk-group-head{color:var(--guide-accent)}
.business-guide .risk-group .item:first-of-type{margin-top:.25em}
.business-guide .kpi-strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75em 1em;padding:.75em 0;border-top:1px solid var(--guide-rule);border-bottom:1px solid var(--guide-rule);font-variant-numeric:tabular-nums}
.business-guide .kpi-cell{display:flex;flex-direction:column;gap:.16em;min-width:0}
.business-guide .kpi-label{font-size:.74em;color:var(--guide-secondary)}
.business-guide .kpi-val{font-size:.96em;font-weight:650}
.business-guide .kpi-up,.business-guide .delta-up{color:var(--guide-up)}
.business-guide .kpi-down,.business-guide .delta-down{color:var(--guide-down)}
.business-guide section,.business-guide footer{border-top:1px solid var(--guide-rule);margin:1.35em 0 0;padding:1.05em 0 0;scroll-margin-top:.8em}
.business-guide .verdict-band+section{border-top:0;margin-top:.8em;padding-top:.4em}
.business-guide .item{margin-top:.85em}
.business-guide .item-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.45em;margin-bottom:.15em}
.business-guide .route{font-weight:650}
.business-guide .tag{font-size:.72em;font-weight:600;color:var(--guide-secondary);background:var(--guide-raised);padding:.12em .5em;border-radius:999px}
.business-guide .watch-list{list-style:none;margin:.75em 0 0;padding:0;counter-reset:watch}
.business-guide .watch-list li{counter-increment:watch;padding:.55em 0;border-top:1px solid var(--guide-rule)}
.business-guide .watch-list li:first-child{border-top:0;padding-top:.1em}
.business-guide .watch-title{display:flex;gap:.45em;align-items:baseline;font-weight:650}
.business-guide .watch-title::before{content:counter(watch) ".";color:var(--guide-accent);font-variant-numeric:tabular-nums}
.business-guide .peer-bench{margin-top:.95em;border:1px solid var(--guide-rule);border-radius:12px;overflow:hidden;font-variant-numeric:tabular-nums}
.business-guide .peer-head{display:flex;justify-content:space-between;align-items:center;gap:.5em;padding:.52em .8em;background:color-mix(in srgb,var(--guide-raised) 70%,transparent);font-size:.76em;font-weight:600;color:var(--guide-secondary)}
.business-guide .peer-row{padding:.6em .8em;border-top:1px solid var(--guide-rule);display:flex;flex-direction:column;gap:.24em}
.business-guide .peer-row.is-self{background:color-mix(in srgb,var(--guide-accent) 7%,transparent)}
.business-guide .peer-top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.35em .6em}
.business-guide .peer-name{font-weight:650;font-size:.9em}
.business-guide .peer-period{font-size:.75em;color:var(--guide-secondary)}
.business-guide .peer-nums{display:flex;flex-wrap:wrap;gap:.28em .75em;font-size:.8em;color:var(--guide-secondary)}
.business-guide .peer-nums strong{color:var(--guide-ink);font-weight:600}
.business-guide .options{display:flex;flex-wrap:wrap;align-items:flex-start;gap:.45em;margin-top:.85em}
.business-guide .options input{position:absolute;width:1px;height:1px;opacity:0}
.business-guide .options label{font-size:.88em;font-weight:500;border:1px solid var(--guide-rule);border-radius:999px;padding:.34em .85em;cursor:pointer;min-height:36px;display:inline-flex;align-items:center}
.business-guide .options input:checked+label{background:var(--guide-raised);border-color:var(--guide-accent);color:var(--guide-ink);font-weight:650}
.business-guide .options input:focus-visible+label{outline:2px solid var(--guide-accent);outline-offset:2px}
.business-guide .options article{display:none;order:2;width:100%;padding:.5em 0 .1em}
.business-guide .options input:checked+label+article{display:block}
.business-guide .dive-group{display:flex;flex-direction:column;gap:.5em;margin-top:.8em}
.business-guide details.dive-item{border:1px solid var(--guide-rule);border-radius:12px;background:color-mix(in srgb,var(--guide-raised) 55%,transparent);padding:.1em .85em}
.business-guide details.dive-item>summary{list-style:none;display:flex;align-items:center;gap:.55em;cursor:pointer;font-weight:600;padding:.72em 0;min-height:44px}
.business-guide details.dive-item>summary::-webkit-details-marker{display:none}
.business-guide details.dive-item>summary::before{content:"";width:.42em;height:.42em;border-right:1.75px solid var(--guide-secondary);border-bottom:1.75px solid var(--guide-secondary);transform:rotate(-45deg);flex-shrink:0}
.business-guide details.dive-item[open]>summary::before{transform:rotate(45deg);border-color:var(--guide-accent)}
@media(prefers-reduced-motion:no-preference){.business-guide details.dive-item>summary::before{transition:transform .2s ease}}
.business-guide details.dive-item::details-content{interpolate-size:allow-keywords;overflow:clip;contain:layout}
.business-guide details.dive-item:not([open])::details-content{block-size:0}
@media(prefers-reduced-motion:no-preference){.business-guide details.dive-item::details-content{transition:block-size .24s ease,content-visibility .24s ease allow-discrete,display .24s ease allow-discrete}}
.business-guide .dive-body{padding:0 0 .75em;border-top:1px solid var(--guide-rule)}
.business-guide .dive-body p{margin:.55em 0 0}
.business-guide .series{margin-top:.85em;font-variant-numeric:tabular-nums}
.business-guide .series-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:.3em .6em;font-size:.86em}
.business-guide .series-meta{display:flex;flex-wrap:wrap;align-items:baseline;gap:.45em}
.business-guide .opm-pill{font-size:.76em;color:var(--guide-secondary);background:var(--guide-raised);padding:.05em .42em;border-radius:999px}
.business-guide .delta-up,.business-guide .delta-down{font-size:.82em;font-weight:600}
.business-guide meter{appearance:none;-webkit-appearance:none;width:100%;height:5px;display:block;margin:.22em 0 .82em;border-radius:3px;overflow:hidden;background:var(--guide-track);accent-color:var(--guide-bar)}
.business-guide meter::-webkit-meter-bar{height:5px;border:0;border-radius:3px;background:var(--guide-track)}
.business-guide meter::-webkit-meter-optimum-value{background:var(--guide-bar);border-radius:3px}
.business-guide footer{font-size:.82em;color:var(--guide-secondary)}
.business-guide footer h2{font-size:1em;color:var(--guide-ink)}
.business-guide footer ol{margin:.5em 0 0;padding-left:1.35em}
.business-guide footer li{margin-bottom:.75em}
.business-guide footer small{display:block;color:var(--guide-secondary);opacity:.9;margin-top:.15em}
.business-guide .src-cat{display:inline-block;font-size:.86em;font-weight:600;margin-right:.4em;color:var(--guide-ink)}
`.trim();

export async function renderBusiness(
  ticker: string,
  currency: string,
  facts: GuideBusiness,
  draft: GuideDraft,
  evidence: GuideSource[],
): Promise<DrawnBusiness> {
  const used = new Map<string, GuideSource>();
  const cited = (claim: z.infer<typeof statement>) => escape(claim.text) + claim.sourceIds.map(id => {
    const source = evidence.find(s => s.id === id);
    if (!source) throw new Error("Unknown evidence: " + id);
    const { title, url, date, locator, category } = source;
    used.set(id, { id, title, url, date, locator, ...(category ? { category } : {}) });
    return `<sup><a aria-label="${escape(source.title)}" href="${escape(source.url)}">[${[...used.keys()].indexOf(id) + 1}]</a></sup>`;
  }).join("");

  const intro = cited(draft.summary);
  const kpis: Array<{ label: string; value: string; tone?: string }> = [];
  if (facts.revenue !== null) {
    kpis.push({ label: "最新季度营收", value: formatMoneyCn(facts.revenue, currency) });
  }
  const growthParts: string[] = [];
  if (facts.yoyGrowthPct != null) growthParts.push(`${formatDeltaPct(facts.yoyGrowthPct)} 同比`);
  if (facts.qoqGrowthPct != null) growthParts.push(`${formatDeltaPct(facts.qoqGrowthPct)} 环比`);
  if (growthParts.length) {
    const primaryDelta = facts.yoyGrowthPct ?? facts.qoqGrowthPct ?? 0;
    kpis.push({
      label: "增长动量",
      value: growthParts.join(" · "),
      tone: primaryDelta > 0 ? "kpi-up" : primaryDelta < 0 ? "kpi-down" : "",
    });
  }
  if (facts.operatingIncome != null) {
    kpis.push({
      label: "分部营业利润",
      value: formatMoneyCn(facts.operatingIncome, currency),
      tone: facts.operatingIncome > 0 ? "kpi-up" : facts.operatingIncome < 0 ? "kpi-down" : "",
    });
  }
  if (facts.operatingMarginPct != null) {
    const marginDelta = facts.operatingMarginYoyPts != null ? ` (${formatDeltaPts(facts.operatingMarginYoyPts)})` : "";
    kpis.push({
      label: "营业利润率",
      value: `${facts.operatingMarginPct.toFixed(1)}%${marginDelta}`,
      tone: (facts.operatingMarginYoyPts ?? 0) > 0 ? "kpi-up" : (facts.operatingMarginYoyPts ?? 0) < 0 ? "kpi-down" : "",
    });
  }
  const shareParts: string[] = [];
  if (facts.revenueSharePct != null) shareParts.push(`营收 ${facts.revenueSharePct.toFixed(1)}%`);
  if (facts.operatingIncomeSharePct != null) shareParts.push(`EBIT ${facts.operatingIncomeSharePct.toFixed(1)}%`);
  if (shareParts.length) {
    kpis.push({ label: "集团权重", value: shareParts.join(" · ") });
  }
  if (facts.margin100bpsAnnualEbitImpact != null && (facts.revenueSharePct ?? 0) >= 5 && (draft.customKpis?.length ?? 0) < 4) {
    kpis.push({
      label: "±100bps 利润弹性",
      value: `年化 ±${formatMoneyCn(facts.margin100bpsAnnualEbitImpact, currency)}`,
    });
  }
  for (const ck of draft.customKpis ?? []) {
    if (kpis.length >= 8) break;
    const tone = ck.tone === "up" ? "kpi-up" : ck.tone === "down" ? "kpi-down" : "";
    kpis.push({
      label: ck.label,
      value: cited({ text: ck.value, sourceIds: ck.sourceIds }),
      tone,
    });
  }

  const kpiStrip = kpis.length
    ? `<div class="kpi-strip">${kpis.slice(0, 8).map(k => `<div class="kpi-cell"><span class="kpi-label">${escape(k.label)}</span><span class="kpi-val${k.tone ? " " + k.tone : ""}">${k.value}</span></div>`).join("")}</div>`
    : "";

  const profileBadge = draft.businessProfile?.profileLabel
    ? `<span class="badge profile-tag">${escape(draft.businessProfile.profileLabel)}</span>`
    : "";
  const causalHtml = draft.causalChain?.length
    ? `<div class="causal-chain"><div class="causal-chain-head">核心商业因果链</div><ol class="causal-chain-list">${draft.causalChain.map(step => `<li class="causal-step"><span class="causal-stage">${escape(step.stage)}</span>${cited({ text: step.text, sourceIds: step.sourceIds })}</li>`).join("")}</ol></div>`
    : "";

  const verdictBand = `<div class="verdict-band"><div class="badges"><span class="badge role">${escape(draft.investmentRole)}</span><span class="badge mom-${draft.momentumSignal}">${escape(draft.momentumLabel)}</span><span class="badge signal tone-${draft.outlookSignal}"><span class="badge-dot" aria-hidden="true"></span>${escape(draft.outlookLabel)}</span>${profileBadge}</div><p class="lead-thesis">${intro}</p>${kpiStrip}${causalHtml}</div>`;

  const anchors = new Set<string>(["sources"]);
  const sections = draft.sections.map(s => {
    if (anchors.has(s.anchor) || anchors.has(`heading-${s.anchor}`)) throw new Error("Duplicate guide anchor: " + s.anchor);
    anchors.add(s.anchor);
    anchors.add(`heading-${s.anchor}`);
    if (s.kind === "comparison" && s.items.length < 2) throw new Error("Comparison needs two alternatives");
    if (["steps", "payment", "deep-dive", "watch-list", "what-changed", "causal-steps", "driver-cards", "risk-matrix"].includes(s.kind) && !s.items.length) throw new Error("Missing guide items");
    if (s.kind === "revenue" && (!facts.history.length || facts.history.some(p => p.amount < 0))) throw new Error("No comparable revenue series");

    const lead = cited(s.lead);
    let body = "";
    let peerBenchHtml = "";

    if (s.kind === "comparison") {
      const options = s.items.map((item, i) => {
        const id = `option-${s.anchor}-${i}`;
        anchors.add(id);
        return `<input id="${id}" name="compare-${s.anchor}" type="radio"${i === 0 ? " checked" : ""}/><label for="${id}">${escape(item.label)}</label><article>${cited(item)}</article>`;
      }).join("");
      body = `<div class="options">${options}</div>`;

      const availablePeers = facts.peerBenchmarks ?? [];
      const selectedPeers = s.peerIds?.length
        ? s.peerIds.map(id => availablePeers.find(p => p.id === id)).filter((p): p is GuidePeerBenchmark => !!p)
        : availablePeers.filter(p => p.tier === "direct" || p.tier === "partial").slice(0, 3);
      if (selectedPeers.length > 0) {
        const selfNums: string[] = [];
        if (facts.revenue !== null) selfNums.push(`营收 <strong>${formatMoneyCn(facts.revenue, currency)}</strong>`);
        if (facts.yoyGrowthPct != null) selfNums.push(`同比 <strong>${formatDeltaPct(facts.yoyGrowthPct)}</strong>`);
        if (facts.operatingMarginPct != null) selfNums.push(`分部OPM <strong>${facts.operatingMarginPct.toFixed(1)}%</strong>`);
        const latestPeriodEnd = facts.history.at(-1)?.periodEnd ?? "";
        const selfRow = `<div class="peer-row is-self"><div class="peer-top"><span class="peer-name">${escape(ticker)} · ${escape(facts.title)}</span><span class="peer-period">${escape(latestPeriodEnd)} · 当前标的</span></div><div class="peer-nums">${selfNums.map(n => `<span>${n}</span>`).join("")}</div></div>`;
        const peerRows = selectedPeers.map(p => {
          const hasSource = evidence.some(e => e.id === p.sourceId);
          const cite = hasSource ? cited({ text: "", sourceIds: [p.sourceId] }) : "";
          const nums: string[] = [`营收 <strong>${formatMoneyCn(p.revenue, p.currency)}</strong>`];
          if (p.yoyGrowthPct != null) nums.push(`同比 <strong>${formatDeltaPct(p.yoyGrowthPct)}</strong>`);
          if (p.companyOpMarginPct != null) nums.push(`公司OPM <strong>${p.companyOpMarginPct.toFixed(1)}%</strong>`);
          const badge = p.tier === "direct" ? "直连同业" : p.tier === "partial" ? "相邻云/算力" : "同业对照";
          return `<div class="peer-row"><div class="peer-top"><span class="peer-name">${escape(p.ticker)} · ${escape(p.segmentName)}${cite}</span><span class="peer-period">${escape(p.periodEnd)} · <span class="tag">${badge}</span></span></div><div class="peer-nums">${nums.map(n => `<span>${n}</span>`).join("")}</div></div>`;
        }).join("");
        peerBenchHtml = `<div class="peer-bench"><div class="peer-head"><span>同业归档硬数据对照</span><span>D1 SEC / 行情同口径</span></div>${selfRow}${peerRows}</div>`;
      }
    } else if (s.kind === "deep-dive") {
      const items = s.items.map(item =>
        `<details class="dive-item"><summary><span>${escape(item.label)}</span></summary><div class="dive-body"><p>${cited(item)}</p></div></details>`,
      ).join("");
      body = `<div class="dive-group">${items}</div>`;
    } else if (s.kind === "watch-list") {
      const items = s.items.map(item =>
        `<li><div class="watch-title"><span>${escape(item.label)}</span></div><p>${cited(item)}</p></li>`,
      ).join("");
      body = `<ol class="watch-list">${items}</ol>`;
    } else if (s.kind === "causal-steps") {
      const items = s.items.map(item => {
        const tag = item.tag ? `<span class="tag">${escape(item.tag)}</span>` : "";
        const metric = item.metric ? `<span class="metric-pill">${escape(item.metric)}</span>` : "";
        return `<li><div class="item-head"><strong class="route">${escape(item.label)}</strong>${tag}${metric}</div><p>${cited(item)}</p></li>`;
      }).join("");
      body = `<ol class="causal-steps">${items}</ol>`;
    } else if (s.kind === "driver-cards") {
      const cards = s.items.map(item => {
        const tag = item.tag ? `<span class="tag">${escape(item.tag)}</span>` : "";
        const metric = item.metric ? `<span class="metric-pill">${escape(item.metric)}</span>` : "";
        return `<div class="driver-card"><div class="driver-card-head"><div class="item-head"><strong class="route">${escape(item.label)}</strong>${tag}</div>${metric}</div><p>${cited(item)}</p></div>`;
      }).join("");
      body = `<div class="driver-grid">${cards}</div>`;
    } else if (s.kind === "risk-matrix" && s.items.some(i => i.bucket)) {
      const buckets: Array<{ key: "external" | "internal" | "gap"; title: string }> = [
        { key: "external", title: "外部不可控约束" },
        { key: "internal", title: "内部可改善杠杆" },
        { key: "gap", title: "披露盲区与待核验" },
      ];
      const groups: string[] = [];
      for (const b of buckets) {
        const matched = s.items.filter(i => i.bucket === b.key);
        if (!matched.length) continue;
        const rows = matched.map(item => {
          const tag = item.tag ? `<span class="tag">${escape(item.tag)}</span>` : "";
          const metric = item.metric ? `<span class="metric-pill">${escape(item.metric)}</span>` : "";
          return `<div class="item"><div class="item-head"><strong class="route">${escape(item.label)}</strong>${tag}${metric}</div><p>${cited(item)}</p></div>`;
        }).join("");
        groups.push(`<div class="risk-group risk-bucket-${b.key}"><div class="risk-group-head">${b.title}</div>${rows}</div>`);
      }
      const unbucketed = s.items.filter(i => !i.bucket);
      if (unbucketed.length) {
        const rows = unbucketed.map(item => {
          const tag = item.tag ? `<span class="tag">${escape(item.tag)}</span>` : "";
          return `<div class="item"><div class="item-head"><strong class="route">${escape(item.label)}</strong>${tag}</div><p>${cited(item)}</p></div>`;
        }).join("");
        groups.push(`<div class="risk-group">${rows}</div>`);
      }
      body = `<div class="risk-groups">${groups.join("")}</div>`;
    } else if (s.items.length) {
      const items = s.items.map((item, i) => {
        const label = escape(item.label);
        const content = cited(item);
        if (s.kind === "steps") return `<div class="item"><strong>${i + 1}. ${label}</strong><p>${content}</p></div>`;
        const tag = item.tag ? `<span class="tag">${escape(item.tag)}</span>` : "";
        const metric = item.metric ? `<span class="metric-pill">${escape(item.metric)}</span>` : "";
        return `<div class="item"><div class="item-head"><strong class="route">${label}</strong>${tag}${metric}</div><p>${content}</p></div>`;
      }).join("");
      body = `<div class="items">${items}</div>`;
    }

    const max = Math.max(1, ...facts.history.map(p => p.amount));
    const bars = s.kind === "revenue"
      ? `<div class="series">${facts.history.map(p => {
          const delta = p.yoyPct != null
            ? `<span class="${p.yoyPct >= 0 ? "delta-up" : "delta-down"}">${formatDeltaPct(p.yoyPct)} 同比</span>`
            : "";
          const opm = p.opMarginPct != null
            ? `<span class="opm-pill">OPM ${p.opMarginPct.toFixed(1)}%</span>`
            : "";
          return `<div class="series-row"><span>${escape(p.periodEnd)}${p.sourceIds ? cited({ text: "", sourceIds: p.sourceIds }) : ""}</span><span class="series-meta">${opm}${delta}<span>${formatMoneyCn(p.amount, currency)}</span></span></div><meter min="0" max="${max}" value="${p.amount}" aria-label="${escape(p.periodEnd)}"></meter>`;
        }).join("")}</div>`
      : "";

    return `<section id="${s.anchor}" aria-labelledby="heading-${s.anchor}"><h2 id="heading-${s.anchor}">${escape(s.title)}</h2><p>${lead}</p>${peerBenchHtml}${body}${bars}</section>`;
  }).join("");

  const sources = [...used.values()];
  const footer = sources.map(s => {
    const cat = s.category ? `<span class="src-cat">${SOURCE_CATEGORY_LABELS[s.category]}</span>` : "";
    return `<li>${cat}<a href="${escape(s.url)}">${escape(s.title)}</a><small>${escape(s.date)} · ${escape(s.locator)}</small></li>`;
  }).join("");

  const html = `<article lang="zh-CN" class="business-guide"><h1>${escape(facts.title)}</h1>${verdictBand}${sections}<footer id="sources"><h2>参考来源</h2><ol>${footer}</ol></footer></article>`;
  const documentId = await sha256(JSON.stringify([ticker, html, guideCSS, sources]));
  return {
    entry: {
      businessId: facts.businessId,
      title: facts.title,
      summary: draft.summary.text,
      revenue: facts.revenue,
      revenueSharePct: facts.revenueSharePct,
      yoyGrowthPct: facts.yoyGrowthPct,
      qoqGrowthPct: facts.qoqGrowthPct,
      investmentRole: draft.investmentRole,
      outlookSignal: draft.outlookSignal,
      outlookLabel: draft.outlookLabel,
      outlookHeadline: draft.outlookHeadline,
      operatingIncome: facts.operatingIncome ?? null,
      operatingMarginPct: facts.operatingMarginPct ?? null,
      operatingMarginYoyPts: facts.operatingMarginYoyPts ?? null,
      operatingIncomeSharePct: facts.operatingIncomeSharePct ?? null,
      margin100bpsAnnualEbitImpact: facts.margin100bpsAnnualEbitImpact ?? null,
      momentumSignal: draft.momentumSignal,
      momentumLabel: draft.momentumLabel,
      documentId,
      bookmarks: draft.sections.length > 1 ? draft.sections.map(s => ({ anchor: s.anchor, title: s.title })) : [],
    },
    document: { schemaVersion: "business-map-document.v1", ticker, documentId, html, css: guideCSS, sources },
  };
}

export async function assembleGuide(
  ticker: string,
  periodEnd: string,
  currency: string,
  totalRevenue: number | null,
  totalOperatingIncome: number | null,
  overview: string,
  drawn: DrawnBusiness[],
  companyOutlook?: BusinessMapDirectory["companyOutlook"],
): Promise<BusinessMapCandidate> {
  const businesses = drawn.map(d => d.entry).sort((a, b) => (b.revenue ?? -Infinity) - (a.revenue ?? -Infinity));
  const body = {
    ticker,
    periodEnd,
    overview,
    currency,
    totalRevenue,
    ...(totalOperatingIncome !== null ? { totalOperatingIncome } : {}),
    defaultBusinessId: businesses[0]!.businessId,
    businesses,
    ...(companyOutlook ? { companyOutlook } : {}),
  };
  return {
    directory: { schemaVersion: "business-map-directory.v1", publicationVersion: await sha256(JSON.stringify(body)), ...body },
    documents: drawn.map(d => d.document),
  };
}
