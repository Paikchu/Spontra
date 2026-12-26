import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import type {
  MacroHarnessConfig,
  MacroPillar,
  MacroSeriesRow,
  MacroSignal,
  MacroSignalCategory,
  MacroSignalSeverity,
  MacroSignalSummary,
  MacroSignalTransition,
  MacroSnapshotSummary,
  MacroValuationPack,
  MacroYieldCurveAnalysis,
  MacroYieldCurveDynamics,
  MacroYieldCurveSpreadPoint,
  MacroYieldCurveStatus,
} from "./contract.ts";
import type { ProviderPoint } from "./providers/types.ts";
import { defaultMacroHarnessConfig } from "./store.ts";

export type MacroMonitorContext = {
  asOf: string;
  rows: MacroSeriesRow[];
  byId: Map<string, MacroSeriesRow>;
  pointsBySeriesId: Map<string, ProviderPoint[]>;
  harness: MacroHarnessConfig;
  previousSummary?: MacroSnapshotSummary | null;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
};

export type MacroSignalMonitor = {
  monitorKey: string;
  category: MacroSignalCategory;
  pillar: MacroPillar;
  evaluate(ctx: MacroMonitorContext): MacroSignal | null;
};

const SEVERITY_RANK: Record<MacroSignalSeverity, number> = {
  normal: 0,
  watch: 1,
  alert: 2,
  critical: 3,
};

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function rowVal(byId: Map<string, MacroSeriesRow>, seriesId: string): number | null {
  const row = byId.get(seriesId);
  return row && typeof row.latestValue === "number" && Number.isFinite(row.latestValue) ? row.latestValue : null;
}

function toUtcDayMs(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

function daysBetween(olderIso: string, newerIso: string): number {
  return Math.round((toUtcDayMs(newerIso) - toUtcDayMs(olderIso)) / 86_400_000);
}

function lookbackDelta(points: ProviderPoint[] | undefined, minDays: number, maxDays: number): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    const candidate = points[i]!;
    const gap = daysBetween(candidate.date, latest.date);
    if (gap < minDays) continue;
    if (gap <= maxDays) return round(latest.value - candidate.value, 4);
    return null;
  }
  return null;
}

function fiveDayDelta(points: ProviderPoint[] | undefined): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  const targetMs = toUtcDayMs(latest.date) - 5 * 86_400_000;
  let ref = points[Math.max(0, points.length - 6)]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    if (toUtcDayMs(points[i]!.date) <= targetMs) {
      ref = points[i]!;
      break;
    }
  }
  return round(latest.value - ref.value, 4);
}

function countConsecutiveBelow(points: ProviderPoint[] | undefined, threshold: number): number {
  if (!points || !points.length) return 0;
  let count = 0;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (points[i]!.value < threshold) count += 1;
    else break;
  }
  return count;
}

function recentUninversionAge(points: ProviderPoint[] | undefined, threshold: number): number | null {
  if (!points || points.length < 6) return null;
  const latest = points[points.length - 1]!;
  if (latest.value < threshold) return null;
  const window = points.slice(-30, -1);
  let invertedCount = 0;
  let lastInvertedIdx = -1;
  for (let i = 0; i < window.length; i += 1) {
    if (window[i]!.value < threshold) {
      invertedCount += 1;
      lastInvertedIdx = i;
    }
  }
  if (invertedCount < 5 || lastInvertedIdx < 0) return null;
  const obsSinceLastInverted = window.length - lastInvertedIdx;
  return obsSinceLastInverted <= 10 ? obsSinceLastInverted : null;
}

function minInTrailingDays(points: ProviderPoint[] | undefined, days: number): number | null {
  if (!points || !points.length) return null;
  const latest = points[points.length - 1]!;
  const cutoffMs = toUtcDayMs(latest.date) - days * 86_400_000;
  const values = points
    .filter((pt) => toUtcDayMs(pt.date) >= cutoffMs)
    .map((pt) => pt.value);
  if (!values.length) return null;
  return round(Math.min(...values), 2);
}

function formatBps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "--";
  const rounded = Math.round(v);
  return `${rounded > 0 ? "+" : ""}${rounded}bps`;
}

function formatPct(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "--";
  return `${v.toFixed(digits)}%`;
}

function computeTransition(
  signalId: string,
  severity: MacroSignalSeverity,
  previousSummary?: MacroSnapshotSummary | null,
  override?: MacroSignalTransition | null,
): MacroSignalTransition {
  if (override) return override;
  const prev = previousSummary?.signals?.find((s) => s.signalId === signalId);
  if (!prev) return severity === "normal" ? "steady" : "new";
  const prevRank = SEVERITY_RANK[prev.severity];
  const nextRank = SEVERITY_RANK[severity];
  if (prevRank === 0 && nextRank > 0) return "new";
  if (nextRank > prevRank) return "escalated";
  if (nextRank < prevRank) return "eased";
  return nextRank > 0 ? "persisting" : "steady";
}

function detectCurveDynamics(pointsBySeriesId: Map<string, ProviderPoint[]>): MacroYieldCurveDynamics {
  const pts2y = pointsBySeriesId.get("macro_us_ust_2y");
  const pts10y = pointsBySeriesId.get("macro_us_ust_10y");
  const d2y = lookbackDelta(pts2y, 5, 14) ?? fiveDayDelta(pts2y);
  const d10y = lookbackDelta(pts10y, 5, 14) ?? fiveDayDelta(pts10y);
  if (d2y === null || d10y === null) return "stable";

  const slopeMove = d10y - d2y;
  if (slopeMove <= -0.04) {
    if (d2y >= 0.04) return "bear_flattening";
    if (d10y <= -0.04) return "bull_flattening";
    return d2y > 0 && Math.abs(d2y) >= Math.abs(d10y) ? "bear_flattening" : "bull_flattening";
  }
  if (slopeMove >= 0.04) {
    if (d2y <= -0.04) return "bull_steepening";
    if (d10y >= 0.04) return "bear_steepening";
    return d2y < 0 && Math.abs(d2y) >= Math.abs(d10y) ? "bull_steepening" : "bear_steepening";
  }
  if (Math.abs(d10y) >= 0.06 && Math.abs(d2y) >= 0.06 && Math.sign(d10y) === Math.sign(d2y)) {
    return "parallel_shift";
  }
  return "stable";
}

const CURVE_DYNAMICS_ZH: Record<MacroYieldCurveDynamics, string> = {
  bear_flattening: "熊平（短端利率上行快于长端，政策紧缩定价主导）",
  bull_flattening: "牛平（长端利率下行快于短端，增长放缓与避险定价主导）",
  bear_steepening: "熊陡（长端利率上行快于短端，通胀或期限溢价重估）",
  bull_steepening: "牛陡（短端利率快速回落，市场抢跑降息与衰退对冲）",
  parallel_shift: "平行移动",
  stable: "结构相对稳定",
};

const CURVE_DYNAMICS_EN: Record<MacroYieldCurveDynamics, string> = {
  bear_flattening: "bear flattening (front end rising faster on policy tightening)",
  bull_flattening: "bull flattening (long end falling faster on growth slowdown)",
  bear_steepening: "bear steepening (long end selling off on inflation/term premium)",
  bull_steepening: "bull steepening (front end rallying on imminent rate-cut pricing)",
  parallel_shift: "parallel shift",
  stable: "structurally steady",
};

export function analyzeYieldCurve(ctx: MacroMonitorContext): MacroYieldCurveAnalysis | null {
  const { byId, pointsBySeriesId, harness, previousSummary } = ctx;
  const t10y2y = harness.anomalyTrigger.curve10y2yInversionBpsThreshold;
  const t10y3m = harness.anomalyTrigger.curve10y3mInversionBpsThreshold;
  const deepThreshold = harness.anomalyTrigger.curveDeepInversionBpsThreshold;

  const spreadSpecs: Array<{
    pair: MacroYieldCurveSpreadPoint["pair"];
    seriesId: string;
    threshold: number;
  }> = [
    { pair: "10Y-2Y", seriesId: "macro_us_curve_10y_2y", threshold: t10y2y },
    { pair: "10Y-3M", seriesId: "macro_us_curve_10y_3m", threshold: t10y3m },
    { pair: "30Y-2Y", seriesId: "macro_us_curve_30y_2y", threshold: 0 },
    { pair: "2Y-3M", seriesId: "macro_us_curve_2y_3m", threshold: 0 },
  ];

  const spreads: MacroYieldCurveSpreadPoint[] = spreadSpecs.map((spec) => {
    const row = byId.get(spec.seriesId);
    const pts = pointsBySeriesId.get(spec.seriesId);
    const spreadBps = rowVal(byId, spec.seriesId);
    const prevSpreadBps = row && typeof row.prevValue === "number" && Number.isFinite(row.prevValue) ? row.prevValue : null;
    const delta5dBps = fiveDayDelta(pts);
    const isInverted = spreadBps !== null && spreadBps < spec.threshold;
    const consecutiveInvertedDays = pts?.length
      ? countConsecutiveBelow(pts, spec.threshold)
      : isInverted
        ? 1
        : 0;
    const min90dBps = minInTrailingDays(pts, 90);
    return {
      pair: spec.pair,
      seriesId: spec.seriesId,
      spreadBps,
      prevSpreadBps,
      delta5dBps,
      isInverted,
      consecutiveInvertedDays,
      min90dBps,
    };
  });

  const s10y2y = spreads[0]!;
  const s10y3m = spreads[1]!;
  const s30y2y = spreads[2]!;

  if (s10y2y.spreadBps === null && s10y3m.spreadBps === null && s30y2y.spreadBps === null) {
    return null;
  }

  const keySpreads = [s10y2y, s10y3m, s30y2y].filter((s) => s.spreadBps !== null);
  const invertedKey = keySpreads.filter((s) => s.isInverted);
  const isInverted = invertedKey.length > 0;
  const coreBothInverted = s10y2y.isInverted && s10y3m.isInverted;
  const inversionDepthBps = invertedKey.length
    ? round(Math.min(...invertedKey.map((s) => s.spreadBps!)), 1)
    : null;
  const inversionDurationDays = Math.max(
    s10y2y.consecutiveInvertedDays,
    s10y3m.consecutiveInvertedDays,
    s30y2y.consecutiveInvertedDays,
  );
  const curveDynamics = detectCurveDynamics(pointsBySeriesId);

  const prevAnalysis = previousSummary?.yieldCurveAnalysis ?? null;
  const prevWasInverted = prevAnalysis?.isInverted === true;
  const justInverted = isInverted && (
    prevAnalysis !== null
      ? !prevWasInverted
      : (inversionDurationDays > 0 && inversionDurationDays <= 5)
  );
  const uninvertAge2y = recentUninversionAge(pointsBySeriesId.get("macro_us_curve_10y_2y"), t10y2y);
  const uninvertAge3m = recentUninversionAge(pointsBySeriesId.get("macro_us_curve_10y_3m"), t10y3m);
  const uninvertAges = [uninvertAge2y, uninvertAge3m].filter((v): v is number => v !== null);
  const minUninvertAge = uninvertAges.length ? Math.min(...uninvertAges) : null;
  const inUninversionWindow = !isInverted && (prevWasInverted || minUninvertAge !== null);
  const justUninverted = !isInverted && (
    prevWasInverted
    || (prevAnalysis === null && minUninvertAge !== null && minUninvertAge <= 3)
  );

  let status: MacroYieldCurveStatus = "normal";
  if (isInverted) {
    if (inversionDepthBps !== null && inversionDepthBps <= deepThreshold) {
      status = "deeply_inverted";
    } else if (coreBothInverted) {
      status = "inverted_broad";
    } else {
      status = "inverted_partial";
    }
  } else if (inUninversionWindow) {
    status = "bull_steepening_uninvert";
  } else if (
    (s10y2y.spreadBps !== null && s10y2y.spreadBps <= 20)
    || (s10y3m.spreadBps !== null && s10y3m.spreadBps <= 20)
  ) {
    status = "flat";
  }

  const ust2y = rowVal(byId, "macro_us_ust_2y");
  const ust10y = rowVal(byId, "macro_us_ust_10y");
  const invertedNames = invertedKey.map((s) => `${s.pair} (${formatBps(s.spreadBps)})`).join("、");
  const invertedNamesEn = invertedKey.map((s) => `${s.pair} (${formatBps(s.spreadBps)})`).join(", ");
  const durationNoteZh = inversionDurationDays > 1 ? `，已连续倒挂 ${inversionDurationDays} 个交易日` : "";
  const durationNoteEn = inversionDurationDays > 1 ? ` (${inversionDurationDays} consecutive trading days)` : "";

  let headlineZh: string;
  let headlineEn: string;
  let whatItMeansZh: string;
  let whatItMeansEn: string;
  let portfolioImpactZh: string;
  let portfolioImpactEn: string;
  let valuationImpactZh: string;
  let valuationImpactEn: string;

  if (isInverted) {
    const severityPrefixZh = status === "deeply_inverted"
      ? "美债收益率曲线深度倒挂"
      : status === "inverted_broad"
        ? "美债收益率曲线全面倒挂"
        : "美债收益率曲线出现局部倒挂";
    const severityPrefixEn = status === "deeply_inverted"
      ? "US Treasury Curve Deeply Inverted"
      : status === "inverted_broad"
        ? "Broad US Treasury Curve Inversion"
        : "Partial US Treasury Curve Inversion";

    headlineZh = `${severityPrefixZh}：${invertedNames}${durationNoteZh}`;
    headlineEn = `${severityPrefixEn}: ${invertedNamesEn}${durationNoteEn}`;

    whatItMeansZh = `当前短端美债收益率高于长端（2Y ${formatPct(ust2y)} vs 10Y ${formatPct(ust10y)}，曲线呈${CURVE_DYNAMICS_ZH[curveDynamics]}）。这说明政策利率处于限制性区间，而债券市场正在定价未来 6–18 个月的经济增长放缓、信用派生受阻（银行借短贷长息差被压缩）以及后续被动降息周期；历史上倒挂本身是衰退领先预警，而后续“倒挂解除（牛陡）”往往更接近盈利下修与风险资产波动放大窗口。`;
    whatItMeansEn = `Front-end Treasury yields exceed long-end yields (2Y ${formatPct(ust2y)} vs 10Y ${formatPct(ust10y)}, showing ${CURVE_DYNAMICS_EN[curveDynamics]}). This signals restrictive monetary policy colliding with expectations of slower 6–18M growth, compressed bank net-interest margins and credit creation, and an eventual defensive rate-cut cycle; historically, inversion is the lead warning while subsequent bull-steepening disinversion often marks the sharpest earnings/equity volatility window.`;

    portfolioImpactZh = `建议仓位转向“降杠杆 + 提质量 + 增现金/短债缓冲”：1）短端无风险收益（3M/2Y）高于长端，提高现金与短久期国债比例既降低回撤又具备可观票息机会成本优势；2）收紧保证金杠杆与看涨期权名义敞口，避免后期信用利差走阔引发非线性去杠杆；3）削减高 Beta、强周期及依赖外部再融资的集中仓位，向高自由现金流、净现金资产负债表和必需/防御资产倾斜。`;
    portfolioImpactEn = `Tilt positioning toward lower leverage, higher quality, and a larger cash/short-bill buffer: (1) front-end T-bills offer attractive risk-free carry while lowering drawdown risk; (2) cap margin debt and option notional leverage ahead of potential credit-spread widening; (3) trim concentrated high-beta, cyclical, and refinancing-dependent positions in favor of net-cash, strong-FCF quality compounders.`;

    valuationImpactZh = `倒挂通过三条路径重定价公司估值：1）折现率与风险溢价（WACC / ERP）：尽管 10Y 无风险锚可能因避险下行，但倒挂期隐含 ERP 与信用利差面临中枢抬升（+50–160bps 压力），高杠杆或弱信用企业的边际债务成本与再融资墙风险上升；2）盈利与永续增速上限：需求降温压制强周期公司的远期营收与利润率预期，DCF 永续增长率需严守长期名义增速上限；3）分化加剧：净现金、低再融资压力、现金流兑现度高的优质龙头抗压更强，而高估值长久期无利润标的与高负债公司估值压缩风险最大。`;
    valuationImpactEn = `Inversion reprices equities via three valuation channels: (1) WACC & ERP: even if 10Y risk-free eases on flight-to-safety, recession risk widens implied ERP (+50–160bps under stress) and raises marginal refinancing costs for leveraged issuers; (2) Growth & margins: late-cycle demand cooling caps forward revenue/margin trajectories and tightens terminal growth ceilings; (3) Dispersion: net-cash FCF compounders hold multiples better than leveraged or unprofitable long-duration names.`;
  } else if (status === "bull_steepening_uninvert") {
    headlineZh = `美债收益率曲线解除倒挂（10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)}）`;
    headlineEn = `Treasury Curve Un-Inverting (10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)})`;

    whatItMeansZh = `收益率曲线结束前期倒挂重回正斜率，当前形态为${CURVE_DYNAMICS_ZH[curveDynamics]}。在历史周期中，由短端快速下行推动的“牛陡解倒挂”并非风险消除信号，反而常对应降息落地前夕的经济动能转弱与失业率拐点，需结合萨姆规则与高收益信用利差密切验证是“软着陆”还是“衰退确认”。`;
    whatItMeansEn = `The curve has crossed back above zero after prior inversion (${CURVE_DYNAMICS_EN[curveDynamics]}). Historically, bull-steepening disinversion is not an all-clear—it frequently coincides with labor cooling and the onset of defensive easing, requiring cross-checks against Sahm Rule labor metrics and HY OAS spreads.`;

    portfolioImpactZh = `解倒挂窗口期股市波动率通常抬升，切忌盲目加杠杆追高：保持充足现金/防御垫，关注期权保护成本，控制单一高 Beta 成长敞口，并观察信用利差是否同步走阔以决定防御深度。`;
    portfolioImpactEn = `Disinversion windows historically bring elevated equity volatility: avoid adding leverage prematurely, maintain cash/defensive cushions, monitor option hedge sizing, and watch HY spreads for confirmation of recession vs. soft landing.`;

    valuationImpactZh = `短端下行与曲线陡峭化会改善银行息差和部分久期资产折现压力，但如果伴随盈利下修与 ERP 扩张，高估值股票仍将面临“分子端下修大于分母端缓和”的估值挤压。`;
    valuationImpactEn = `Lower front-end rates ease refinancing pressure, but if disinversion accompanies earnings downgrades and wider ERP, numerator compression can outweigh lower risk-free rates on high-multiple equities.`;
  } else if (status === "flat") {
    headlineZh = `美债收益率曲线趋平接近倒挂临界（10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)}）`;
    headlineEn = `Treasury Curve Flattening Near Inversion Threshold (10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)})`;

    whatItMeansZh = `当前期限利差收窄至 0–20bps 临界带（${CURVE_DYNAMICS_ZH[curveDynamics]}），反映市场对货币政策偏紧与中长期增长放缓的博弈加剧，距离触发倒挂预警仅一步之遥。`;
    whatItMeansEn = `Key curve slopes sit inside the 0–20bps flat threshold (${CURVE_DYNAMICS_EN[curveDynamics]}), reflecting tension between tight front-end policy and moderating long-term growth expectations.`;

    portfolioImpactZh = `建议提前检查组合杠杆、保证金安全垫与高 Beta 单票集中度，保留适度现金弹性，避免在曲线进一步转负时被动降仓。`;
    portfolioImpactEn = `Proactively audit leverage, margin buffer, and high-beta single-name concentration while preserving cash flexibility in case the curve tips into inversion.`;

    valuationImpactZh = `平坦曲线下无风险利率锚波动敏感度提高，应关注高负债公司近 12 个月到期债务再融资成本，并在 DCF 模型中检验 ERP 走阔 50–100bps 下的安全边际。`;
    valuationImpactEn = `Under a flat curve, monitor near-term debt refinancing walls and test DCF fair value sensitivity to +50–100bps ERP widening.`;
  } else {
    headlineZh = `美债收益率曲线保持正常正斜率（10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)}）`;
    headlineEn = `Treasury Curve Positively Sloped (10Y-2Y ${formatBps(s10y2y.spreadBps)} · 10Y-3M ${formatBps(s10y3m.spreadBps)})`;

    whatItMeansZh = `长端收益率高于短端（2Y ${formatPct(ust2y)} vs 10Y ${formatPct(ust10y)}，${CURVE_DYNAMICS_ZH[curveDynamics]}），银行期限转换与信贷扩张环境未出现倒挂压制，政策限制性程度相对可控。`;
    whatItMeansEn = `Long-end yields sit above front-end yields (2Y ${formatPct(ust2y)} vs 10Y ${formatPct(ust10y)}, ${CURVE_DYNAMICS_EN[curveDynamics]}), indicating an uninverted term structure supportive of normal credit intermediation.`;

    portfolioImpactZh = `利率曲线未发出倒挂防御警报，仓位可按既定风险预算与估值性价比均衡配置，同时继续跟踪实际利率与信用利差边际变化。`;
    portfolioImpactEn = `No yield-curve inversion warning is active; maintain normal risk budgets weighted by valuation margin of safety while tracking real yields and credit spreads.`;

    valuationImpactZh = `正常正斜率下 10Y 美债可稳定作为无风险利率锚，公司估值主导因素回归基本面盈利增速、ROIC 与隐含 ERP 水平。`;
    valuationImpactEn = `An upward-sloping curve allows the 10Y yield to anchor WACC cleanly, leaving company valuation driven primarily by earnings durability, ROIC, and ERP.`;
  }

  return {
    status,
    isInverted,
    justInverted,
    justUninverted,
    inversionDepthBps,
    inversionDurationDays,
    curveDynamics,
    spreads,
    headlineZh,
    headlineEn,
    whatItMeansZh,
    whatItMeansEn,
    portfolioImpactZh,
    portfolioImpactEn,
    valuationImpactZh,
    valuationImpactEn,
  };
}

const yieldCurveMonitor: MacroSignalMonitor = {
  monitorKey: "yield_curve_inversion",
  category: "yield_curve",
  pillar: "rates",
  evaluate(ctx) {
    const analysis = ctx.yieldCurveAnalysis ?? analyzeYieldCurve(ctx);
    if (!analysis) return null;

    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    let transitionOverride: MacroSignalTransition | null = null;

    if (analysis.status === "deeply_inverted" || analysis.status === "inverted_broad") {
      severity = "critical";
      portfolioStance = "defensive";
      if (analysis.justInverted) transitionOverride = "new";
    } else if (analysis.status === "inverted_partial") {
      severity = "alert";
      portfolioStance = "defensive";
      if (analysis.justInverted) transitionOverride = "new";
    } else if (analysis.status === "bull_steepening_uninvert") {
      severity = "alert";
      portfolioStance = "cautious";
      if (analysis.justUninverted) transitionOverride = "uninverted";
    } else if (analysis.status === "flat") {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const s10y2y = analysis.spreads.find((s) => s.pair === "10Y-2Y");
    const s10y3m = analysis.spreads.find((s) => s.pair === "10Y-3M");
    const s30y2y = analysis.spreads.find((s) => s.pair === "30Y-2Y");
    const s2y3m = analysis.spreads.find((s) => s.pair === "2Y-3M");
    const ust10y = rowVal(ctx.byId, "macro_us_ust_10y");
    const ust2y = rowVal(ctx.byId, "macro_us_ust_2y");

    const metrics: MacroSignal["metrics"] = [
      { labelZh: "10Y-2Y 利差", labelEn: "10Y-2Y Slope", value: formatBps(s10y2y?.spreadBps ?? null), seriesId: "macro_us_curve_10y_2y" },
      { labelZh: "10Y-3M 利差", labelEn: "10Y-3M Slope", value: formatBps(s10y3m?.spreadBps ?? null), seriesId: "macro_us_curve_10y_3m" },
      ...(s30y2y?.spreadBps !== null && s30y2y?.spreadBps !== undefined
        ? [{ labelZh: "30Y-2Y 利差", labelEn: "30Y-2Y Slope", value: formatBps(s30y2y.spreadBps), seriesId: "macro_us_curve_30y_2y" }]
        : []),
      ...(s2y3m?.spreadBps !== null && s2y3m?.spreadBps !== undefined
        ? [{ labelZh: "2Y-3M 短端", labelEn: "2Y-3M Front", value: formatBps(s2y3m.spreadBps), seriesId: "macro_us_curve_2y_3m" }]
        : []),
      ...(analysis.isInverted && analysis.inversionDurationDays > 0
        ? [{ labelZh: "连续倒挂", labelEn: "Inverted Streak", value: `${analysis.inversionDurationDays} 交易日`, seriesId: "macro_us_curve_10y_2y" }]
        : [{ labelZh: "2Y / 10Y", labelEn: "2Y / 10Y", value: `${formatPct(ust2y)} / ${formatPct(ust10y)}`, seriesId: "macro_us_ust_10y" }]),
    ];

    const signalId = "sig_yield_curve_inversion";
    const transition = computeTransition(signalId, severity, ctx.previousSummary, transitionOverride);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: analysis.headlineZh,
      titleEn: analysis.headlineEn,
      summaryZh: analysis.isInverted
        ? `10Y-2Y ${formatBps(s10y2y?.spreadBps ?? null)}，10Y-3M ${formatBps(s10y3m?.spreadBps ?? null)}，形态为${CURVE_DYNAMICS_ZH[analysis.curveDynamics]}。`
        : `10Y-2Y ${formatBps(s10y2y?.spreadBps ?? null)}，10Y-3M ${formatBps(s10y3m?.spreadBps ?? null)}，曲线${analysis.status === "flat" ? "趋平" : analysis.status === "bull_steepening_uninvert" ? "刚解除倒挂" : "正常正斜率"}。`,
      summaryEn: `10Y-2Y ${formatBps(s10y2y?.spreadBps ?? null)}, 10Y-3M ${formatBps(s10y3m?.spreadBps ?? null)} (${CURVE_DYNAMICS_EN[analysis.curveDynamics]}).`,
      whatItMeansZh: analysis.whatItMeansZh,
      whatItMeansEn: analysis.whatItMeansEn,
      portfolioImpactZh: analysis.portfolioImpactZh,
      portfolioImpactEn: analysis.portfolioImpactEn,
      valuationImpactZh: analysis.valuationImpactZh,
      valuationImpactEn: analysis.valuationImpactEn,
      invalidationConditionZh: analysis.isInverted
        ? "10Y-2Y 与 10Y-3M 连续 10 个交易日恢复至 +20bps 以上且 HY 信用利差维持 < 400bps。"
        : "10Y-2Y 或 10Y-3M 跌破 0bps 并持续超过 3 个交易日。",
      invalidationConditionEn: analysis.isInverted
        ? "Both 10Y-2Y and 10Y-3M hold above +20bps for 10 trading days with HY OAS below 400bps."
        : "Either 10Y-2Y or 10Y-3M closes below 0bps for 3+ consecutive trading days.",
      metrics,
      relatedSeriesIds: [
        "macro_us_curve_10y_2y",
        "macro_us_curve_10y_3m",
        "macro_us_curve_30y_2y",
        "macro_us_curve_2y_3m",
        "macro_us_ust_2y",
        "macro_us_ust_10y",
      ],
      valuationChannels: ["risk_free", "erp", "cost_of_debt", "terminal_growth", "earnings_cyclicality"],
      portfolioStance,
    };
  },
};

const creditStressMonitor: MacroSignalMonitor = {
  monitorKey: "credit_spread_stress",
  category: "credit_stress",
  pillar: "credit",
  evaluate(ctx) {
    const hy = rowVal(ctx.byId, "macro_us_hy_oas");
    const ig = rowVal(ctx.byId, "macro_us_ig_oas");
    const nfci = rowVal(ctx.byId, "macro_us_nfci");
    const dHy5d = fiveDayDelta(ctx.pointsBySeriesId.get("macro_us_hy_oas"));
    if (hy === null && ig === null && nfci === null) return null;

    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((hy !== null && hy >= 520) || (dHy5d !== null && dHy5d >= ctx.harness.anomalyTrigger.hyOas5dChangeBpsThreshold) || (nfci !== null && nfci >= 0.3)) {
      severity = "critical";
      portfolioStance = "defensive";
    } else if ((hy !== null && hy >= 430) || (dHy5d !== null && dHy5d >= 40) || (nfci !== null && nfci >= 0.0)) {
      severity = "alert";
      portfolioStance = "defensive";
    } else if ((hy !== null && hy >= 370) || (dHy5d !== null && dHy5d >= 20)) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_credit_spread_stress";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: severity === "normal"
        ? `信用利差保持平稳（HY OAS ${formatBps(hy)}）`
        : `信用利差走阔预警（HY OAS ${formatBps(hy)}${dHy5d !== null ? ` · 5D ${formatBps(dHy5d)}` : ""}）`,
      titleEn: severity === "normal"
        ? `Credit Spreads Contained (HY OAS ${formatBps(hy)})`
        : `Credit Spread Widening Stress (HY OAS ${formatBps(hy)})`,
      summaryZh: `高收益利差 ${formatBps(hy)}，投资级利差 ${formatBps(ig)}，芝加哥联储 NFCI ${nfci !== null ? nfci.toFixed(2) : "--"}。`,
      summaryEn: `HY OAS ${formatBps(hy)}, IG OAS ${formatBps(ig)}, Chicago Fed NFCI ${nfci !== null ? nfci.toFixed(2) : "--"}.`,
      whatItMeansZh: severity === "normal"
        ? "企业债风险定价与金融条件指数处于宽松/正常区间，信用市场尚未定价系统性违约风险。"
        : "高收益与投资级信用利差走阔说明债市正在重新定价企业违约风险与融资可得性收紧，通常领先或同步于股市风险溢价扩张。",
      whatItMeansEn: severity === "normal"
        ? "Corporate credit spreads and financial conditions remain benign with limited default stress priced."
        : "Widening credit spreads signal tighter corporate funding access and rising default risk premia, which typically spill over into equity risk premia.",
      portfolioImpactZh: severity === "normal"
        ? "信用维度暂无额外防御要求，可维持正常风险敞口。"
        : "优先降低高杠杆/弱资产负债表标的与信用敏感行业仓位，审视保证金使用率并提高现金安全垫。",
      portfolioImpactEn: severity === "normal"
        ? "Credit markets do not currently impose incremental defensive constraints."
        : "Trim leveraged or refinancing-sensitive holdings, review margin utilization, and hold higher cash buffers.",
      valuationImpactZh: severity === "normal"
        ? "债务成本锚与隐含 ERP 维持稳定区间，对 WACC 无额外冲击。"
        : "信用利差走阔直接抬升有效债务成本锚与模型隐含 ERP，推高 WACC 并显著压制高净负债/EBITDA 公司的股权残余价值。",
      valuationImpactEn: severity === "normal"
        ? "Debt cost anchors and implied ERP remain steady with minimal WACC pressure."
        : "Wider OAS lifts both effective cost-of-debt anchors and implied ERP, pushing WACC higher and compressing leveraged equity value.",
      invalidationConditionZh: "HY OAS 回落至 360bps 以下且 5 日变动转负、NFCI 保持负值。",
      invalidationConditionEn: "HY OAS tightens below 360bps with negative 5d change and negative NFCI.",
      metrics: [
        { labelZh: "HY 利差", labelEn: "HY OAS", value: formatBps(hy), seriesId: "macro_us_hy_oas" },
        { labelZh: "IG 利差", labelEn: "IG OAS", value: formatBps(ig), seriesId: "macro_us_ig_oas" },
        { labelZh: "NFCI 指数", labelEn: "NFCI", value: nfci !== null ? nfci.toFixed(2) : "--", seriesId: "macro_us_nfci" },
      ],
      relatedSeriesIds: ["macro_us_hy_oas", "macro_us_bbb_oas", "macro_us_ig_oas", "macro_us_nfci"],
      valuationChannels: ["erp", "cost_of_debt"],
      portfolioStance,
    };
  },
};

function describeRateSignal(
  nominalShockBps: number | null,
  real10y: number | null,
  severity: MacroSignalSeverity,
  { realRate10yThresholdPct: realAlert, ust10y5dChangeBpsThreshold: moveAlert }: MacroHarnessConfig["anomalyTrigger"],
) {
  if (nominalShockBps !== null) {
    const down = nominalShockBps < 0;
    const size = Math.abs(nominalShockBps);
    const highReal = real10y !== null && real10y >= realAlert;
    const realNoteZh = highReal ? "实际利率处于高位，远期现金流仍面临折现压力。" : "";
    const realNoteEn = highReal ? " The real yield is elevated, keeping pressure on distant cash flows." : "";
    return {
      titleZh: `10 年期美债名义收益率 5 日${down ? "下跌" : "上涨"} ${size} 个基点${highReal ? `，实际利率高达 ${formatPct(real10y)}` : ""}`,
      titleEn: `10Y Treasury nominal yield ${down ? "fell" : "rose"} ${size} bp in five days${highReal ? `, real yield elevated at ${formatPct(real10y)}` : ""}`,
      whatItMeansZh: (down
        ? "名义收益率下行可能反映降息预期，也可能是资金买入美债避险。单凭这次回落，无法判断股市风险是否降低。"
        : "名义收益率上行提高了企业融资和股票估值所参考的基准利率。") + realNoteZh,
      whatItMeansEn: (down
        ? "Lower yields may reflect expectations of rate cuts or a flight to safety. The decline alone does not establish that equity risk has fallen."
        : "Rising nominal yields lift the benchmark used for corporate borrowing and equity valuation.") + realNoteEn,
      portfolioImpactZh: down
        ? "检查信用利差是否走阔、盈利预期是否下调。依赖再融资或需求周期的持仓可能仍承压。"
        : "重点检查依赖远期利润的持仓，以及近期有大额债务到期、需要再融资的公司。",
      portfolioImpactEn: down
        ? "Check for wider credit spreads and earnings cuts. Refinancing-sensitive and cyclical holdings may still face pressure."
        : "Review holdings that rely on distant profits or need to refinance substantial debt soon.",
      valuationImpactZh: down
        ? "其他条件不变时，无风险利率下降会提高未来现金流的现值。风险溢价上升或盈利下调可能抵消这一利好。"
        : "其他条件不变时，无风险利率上升会降低未来现金流的现值。现金流越靠后，估值越敏感。",
      valuationImpactEn: down
        ? "All else equal, lower risk-free rates raise the present value of future cash flows. Higher risk premiums or weaker earnings can offset that benefit."
        : "All else equal, higher risk-free rates reduce the present value of future cash flows. More distant cash flows are more sensitive.",
      invalidationConditionZh: `10 年期美债名义收益率 5 日${down ? "跌幅" : "涨幅"}小于 ${moveAlert} 个基点。${highReal ? `实际利率低于 ${formatPct(realAlert)} 时，高位预警才解除。` : ""}`,
      invalidationConditionEn: `The five-day ${down ? "drop" : "rise"} in the nominal 10Y yield narrows to less than ${moveAlert} bp.${highReal ? ` The real yield alert clears separately below ${formatPct(realAlert)}.` : ""}`,
    };
  }

  if (severity !== "normal") {
    const watch = severity === "watch";
    const clearBelow = formatPct(watch ? realAlert - 0.25 : realAlert);
    return {
      titleZh: `10 年期美债实际利率${watch ? "接近预警线" : "处于高位"}（${formatPct(real10y)}）`,
      titleEn: `10Y real yield ${watch ? "near the alert threshold" : "elevated"} at ${formatPct(real10y)}`,
      whatItMeansZh: `实际利率${watch ? "接近" : "已达到或超过"} ${formatPct(realAlert)} 的预警线。投资者持有股票时放弃的实际无风险回报较高。`,
      whatItMeansEn: `The real yield is ${watch ? "near" : "at or above"} the ${formatPct(realAlert)} threshold, increasing the opportunity cost of holding equities.`,
      portfolioImpactZh: "检查哪些持仓的估值主要依赖多年后才能实现的利润。",
      portfolioImpactEn: "Check which holdings rely heavily on profits expected many years from now.",
      valuationImpactZh: "若实际折现率维持高位，越晚收到的现金流，现值受到的影响越大。",
      valuationImpactEn: "Elevated real discount rates weigh more heavily on cash flows further in the future.",
      invalidationConditionZh: `10 年期美债实际利率低于 ${clearBelow}。`,
      invalidationConditionEn: `The 10Y real yield falls below ${clearBelow}.`,
    };
  }

  return {
    titleZh: "10 年期美债利率未触发预警",
    titleEn: "No 10Y Treasury yield alert",
    whatItMeansZh: "现有数据未触及实际利率或名义收益率变动的预警线。",
    whatItMeansEn: "Available readings do not trigger a real yield or nominal yield change alert.",
    portfolioImpactZh: "可继续跟踪持仓对利率变动的敏感度。",
    portfolioImpactEn: "Continue monitoring the portfolio’s sensitivity to rates.",
    valuationImpactZh: "可对照最新国债收益率检查估值中的无风险利率假设。",
    valuationImpactEn: "Compare the valuation’s risk-free rate assumption with the latest Treasury yield.",
    invalidationConditionZh: `实际利率达到 ${formatPct(realAlert)}，或名义收益率 5 日变动绝对值达到 ${moveAlert} 个基点。`,
    invalidationConditionEn: `The real yield reaches ${formatPct(realAlert)} or the nominal yield moves at least ${moveAlert} bp in either direction over five days.`,
  };
}

const realRateMonitor: MacroSignalMonitor = {
  monitorKey: "real_rate_pressure",
  category: "real_rates",
  pillar: "rates",
  evaluate(ctx) {
    const real10y = rowVal(ctx.byId, "macro_us_tips_10y_real");
    const ust10y = rowVal(ctx.byId, "macro_us_ust_10y");
    const d10y5d = fiveDayDelta(ctx.pointsBySeriesId.get("macro_us_ust_10y"));
    const d10y5dBps = d10y5d !== null ? round(d10y5d * 100, 1) : null;
    if (real10y === null && ust10y === null) return null;

    const realAlert = ctx.harness.anomalyTrigger.realRate10yThresholdPct;
    const rateJumpBps = ctx.harness.anomalyTrigger.ust10y5dChangeBpsThreshold;

    const nominalShockBps = d10y5dBps !== null && Math.abs(d10y5dBps) >= rateJumpBps ? d10y5dBps : null;
    const nominal10yShock = nominalShockBps === null ? null : nominalShockBps < 0 ? "down" : "up";
    const highReal = real10y !== null && real10y >= realAlert;
    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((real10y !== null && real10y >= realAlert + 0.35) || (nominalShockBps !== null && Math.abs(nominalShockBps) >= rateJumpBps + 15)) {
      severity = "critical";
      portfolioStance = nominal10yShock === "down" && !highReal ? "cautious" : "defensive";
    } else if (highReal || nominalShockBps !== null) {
      severity = "alert";
      portfolioStance = "cautious";
    } else if (real10y !== null && real10y >= realAlert - 0.25) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_real_rate_pressure";
    const prior = ctx.previousSummary?.signals?.find((s) => s.signalId === signalId);
    const priorShock = prior?.nominal10yShock;
    const newShock = nominal10yShock && priorShock !== undefined && priorShock !== nominal10yShock;
    const transition = computeTransition(signalId, severity, ctx.previousSummary, newShock ? "new" : null);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      nominal10yChangeBps: d10y5dBps,
      nominal10yShock,
      ...describeRateSignal(nominalShockBps, real10y, severity, ctx.harness.anomalyTrigger),
      summaryZh: `10Y 名义美债 ${formatPct(ust10y)}，10Y 实际利率 ${formatPct(real10y)}，5 日名义变动 ${formatBps(d10y5dBps)}。`,
      summaryEn: `10Y UST ${formatPct(ust10y)}, 10Y TIPS ${formatPct(real10y)}, 5d nominal shift ${formatBps(d10y5dBps)}.`,
      metrics: [
        { labelZh: "10Y 实际利率", labelEn: "10Y Real", value: formatPct(real10y), seriesId: "macro_us_tips_10y_real" },
        { labelZh: "10Y 名义", labelEn: "10Y UST", value: formatPct(ust10y), seriesId: "macro_us_ust_10y" },
        { labelZh: "10Y 5D 变动", labelEn: "10Y 5D", value: formatBps(d10y5dBps), seriesId: "macro_us_ust_10y" },
      ],
      relatedSeriesIds: ["macro_us_tips_10y_real", "macro_us_ust_10y"],
      valuationChannels: ["risk_free", "multiple_duration"],
      portfolioStance,
    };
  },
};

const liquidityPlumbingMonitor: MacroSignalMonitor = {
  monitorKey: "usd_liquidity_plumbing",
  category: "liquidity",
  pillar: "liquidity",
  evaluate(ctx) {
    const netLiq = rowVal(ctx.byId, "macro_liq_net_liquidity");
    const netLiqDelta4w = lookbackDelta(ctx.pointsBySeriesId.get("macro_liq_net_liquidity"), 28, 45);
    const sofrIorb = rowVal(ctx.byId, "macro_liq_sofr_iorb_spread");
    const drain = rowVal(ctx.byId, "macro_liq_tga_rrp_drain");
    if (netLiq === null && sofrIorb === null && drain === null) return null;

    const liqThresh = ctx.harness.anomalyTrigger.netLiquidity4wChangeBnThreshold;
    const sofrThresh = ctx.harness.anomalyTrigger.sofrIorbSpreadBpsThreshold;

    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((sofrIorb !== null && sofrIorb >= sofrThresh) || (netLiqDelta4w !== null && netLiqDelta4w <= -liqThresh * 1.35)) {
      severity = "critical";
      portfolioStance = "defensive";
    } else if ((sofrIorb !== null && sofrIorb >= Math.max(5, sofrThresh * 0.6)) || (netLiqDelta4w !== null && netLiqDelta4w <= -liqThresh)) {
      severity = "alert";
      portfolioStance = "cautious";
    } else if (netLiqDelta4w !== null && netLiqDelta4w <= -50) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_usd_liquidity";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: severity === "normal"
        ? `美元净流动性管道平稳（净流动性 ${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"}）`
        : `美元流动性收紧 / 融资利差承压（4W ${netLiqDelta4w !== null ? `${netLiqDelta4w >= 0 ? "+" : ""}${netLiqDelta4w.toFixed(0)}B` : "--"} · SOFR-IORB ${formatBps(sofrIorb)}）`,
      titleEn: severity === "normal"
        ? `USD Liquidity Plumbing Steady (${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"})`
        : `USD Liquidity Drain / Funding Stress`,
      summaryZh: `美联储净流动性 ${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"}（4W ${netLiqDelta4w !== null ? `${netLiqDelta4w >= 0 ? "+" : ""}${netLiqDelta4w.toFixed(0)}B` : "--"}），SOFR-IORB ${formatBps(sofrIorb)}。`,
      summaryEn: `Fed Net Liquidity ${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"} (4W ${netLiqDelta4w !== null ? `${netLiqDelta4w >= 0 ? "+" : ""}${netLiqDelta4w.toFixed(0)}B` : "--"}), SOFR-IORB ${formatBps(sofrIorb)}.`,
      whatItMeansZh: severity === "normal"
        ? "银行体系准备金与隔夜融资管道充裕，TGA 抽水与逆回购变动未引发货币市场摩擦。"
        : "美联储净流动性收缩或 SOFR 明显高于 IORB 说明银行间准备金边际趋紧、一级交易商资产负债表承压，风险资产易出现流动性折价与被动去杠杆。",
      whatItMeansEn: severity === "normal"
        ? "Bank reserves and overnight repo plumbing remain ample without dealer balance-sheet stress."
        : "Net liquidity drain or elevated SOFR-IORB signals tighter bank reserves and dealer funding friction, raising deleveraging risk.",
      portfolioImpactZh: severity === "normal"
        ? "融资环境未制约风险仓位，保持正常流动性储备即可。"
        : "减少融资融券杠杆与高波动期权卖方敞口，避免市场流动性抽离期保证金维持率急剧收窄。",
      portfolioImpactEn: severity === "normal"
        ? "Funding conditions are benign for normal risk budgets."
        : "Cut margin debt and short-option exposure to avoid liquidity-driven margin compression.",
      valuationImpactZh: severity === "normal"
        ? "流动性溢价中性，不压制估值倍数弹性。"
        : "美元流动性抽离直接抑制市场整体估值倍数扩张（Multiple Compression），高估值叙事驱动型公司承压显著高于现金流回购型公司。",
      valuationImpactEn: severity === "normal"
        ? "Liquidity premium is neutral for valuation multiples."
        : "Liquidity drain caps multiple expansion and disproportionately compresses narrative-driven growth valuations.",
      invalidationConditionZh: "净流动性 4 周变动回正且 SOFR-IORB 利差回落至 5bps 以内。",
      invalidationConditionEn: "4-week net liquidity turns positive and SOFR-IORB eases below 5bps.",
      metrics: [
        { labelZh: "净流动性", labelEn: "Net Liq", value: netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--", seriesId: "macro_liq_net_liquidity" },
        { labelZh: "4W 变动", labelEn: "4W Delta", value: netLiqDelta4w !== null ? `${netLiqDelta4w >= 0 ? "+" : ""}${netLiqDelta4w.toFixed(0)}B` : "--", seriesId: "macro_liq_net_liquidity" },
        { labelZh: "SOFR-IORB", labelEn: "SOFR-IORB", value: formatBps(sofrIorb), seriesId: "macro_liq_sofr_iorb_spread" },
      ],
      relatedSeriesIds: ["macro_liq_net_liquidity", "macro_liq_sofr_iorb_spread", "macro_liq_tga_rrp_drain"],
      valuationChannels: ["erp", "multiple_duration"],
      portfolioStance,
    };
  },
};

const inflationRegimeMonitor: MacroSignalMonitor = {
  monitorKey: "inflation_regime",
  category: "inflation",
  pillar: "inflation",
  evaluate(ctx) {
    const corePce = rowVal(ctx.byId, "macro_us_core_pce_yoy");
    const be10y = rowVal(ctx.byId, "macro_us_breakeven_10y");
    const fwd5y5y = rowVal(ctx.byId, "macro_us_inflation_5y5y");
    if (corePce === null && be10y === null) return null;

    const pceAlert = ctx.harness.anomalyTrigger.corePceAlertPct;
    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((corePce !== null && corePce >= pceAlert + 0.4) || (be10y !== null && be10y >= 2.75)) {
      severity = "critical";
      portfolioStance = "defensive";
    } else if ((corePce !== null && corePce >= pceAlert) || (be10y !== null && be10y >= 2.55)) {
      severity = "alert";
      portfolioStance = "cautious";
    } else if ((corePce !== null && corePce >= 2.7) || (be10y !== null && be10y >= 2.4)) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_inflation_regime";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: severity === "normal"
        ? `通胀预期受控（核心 PCE ${formatPct(corePce)}）`
        : `通胀粘性 / 再通胀预警（核心 PCE ${formatPct(corePce)} · 10Y BE ${formatPct(be10y)}）`,
      titleEn: severity === "normal"
        ? `Inflation Anchored (Core PCE ${formatPct(corePce)})`
        : `Sticky Inflation Pressure (Core PCE ${formatPct(corePce)})`,
      summaryZh: `核心 PCE ${formatPct(corePce)}，10Y 盈亏平衡 ${formatPct(be10y)}，5Y5Y 远期 ${formatPct(fwd5y5y)}。`,
      summaryEn: `Core PCE ${formatPct(corePce)}, 10Y Breakeven ${formatPct(be10y)}, 5Y5Y ${formatPct(fwd5y5y)}.`,
      whatItMeansZh: severity === "normal"
        ? "核心通胀与远期通胀预期处于美联储目标兼容区间，货币政策具备双向调节空间。"
        : "通胀粘性或二次抬头会锁定“Higher-for-Longer”高利率路径，限制美联储在经济放缓时的降息空间，加剧滞胀或倒挂持续时间。",
      whatItMeansEn: severity === "normal"
        ? "Core inflation and long-run breakevens remain anchored near policy comfort zones."
        : "Sticky inflation locks policy higher for longer, limiting defensive rate cuts and raising stagflation risk.",
      portfolioImpactZh: severity === "normal"
        ? "通胀端无额外仓位约束。"
        : "防范久期资产与成本敏感型消费/中游制造敞口，适度提高具备强定价权龙头与商品/能源对冲权重。",
      portfolioImpactEn: severity === "normal"
        ? "Inflation poses minimal incremental portfolio risk."
        : "Favor pricing-power leaders and real-asset hedges over cost-sensitive or long-duration equities.",
      valuationImpactZh: severity === "normal"
        ? "长期通胀预期稳定支撑合理的永续名义增速锚。"
        : "一方面限制无风险利率下行并抬升 WACC，另一方面压制缺乏提价权公司的毛利率与自由现金流转换率。",
      valuationImpactEn: severity === "normal"
        ? "Anchored breakevens keep terminal nominal growth assumptions disciplined."
        : "Sticky inflation keeps WACC elevated while squeezing operating margins for companies lacking pricing power.",
      invalidationConditionZh: "核心 PCE 同比回落至 2.6% 以下且 10Y 盈亏平衡稳定在 2.35% 附近。",
      invalidationConditionEn: "Core PCE cools below 2.6% with 10Y breakeven near 2.35%.",
      metrics: [
        { labelZh: "核心 PCE", labelEn: "Core PCE", value: formatPct(corePce), seriesId: "macro_us_core_pce_yoy" },
        { labelZh: "10Y 盈亏平衡", labelEn: "10Y BE", value: formatPct(be10y), seriesId: "macro_us_breakeven_10y" },
        { labelZh: "5Y5Y 预期", labelEn: "5Y5Y Fwd", value: formatPct(fwd5y5y), seriesId: "macro_us_inflation_5y5y" },
      ],
      relatedSeriesIds: ["macro_us_core_pce_yoy", "macro_us_breakeven_10y", "macro_us_inflation_5y5y"],
      valuationChannels: ["risk_free", "terminal_growth", "earnings_cyclicality"],
      portfolioStance,
    };
  },
};

const laborGrowthMonitor: MacroSignalMonitor = {
  monitorKey: "labor_growth_inflection",
  category: "growth_labor",
  pillar: "growth",
  evaluate(ctx) {
    const sahm = rowVal(ctx.byId, "macro_us_sahm_indicator");
    const unrate = rowVal(ctx.byId, "macro_us_unemployment_rate");
    const gdp = rowVal(ctx.byId, "macro_us_real_gdp_qoq");
    const claims = rowVal(ctx.byId, "macro_us_initial_claims");
    if (sahm === null && unrate === null && gdp === null) return null;

    const sahmThresh = ctx.harness.anomalyTrigger.sahmRuleThresholdPp;
    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((sahm !== null && sahm >= sahmThresh) || (gdp !== null && gdp < 0.5) || (unrate !== null && unrate >= 4.8)) {
      severity = "critical";
      portfolioStance = "defensive";
    } else if ((sahm !== null && sahm >= sahmThresh * 0.7) || (gdp !== null && gdp < 1.2) || (claims !== null && claims >= 260)) {
      severity = "alert";
      portfolioStance = "cautious";
    } else if (unrate !== null && unrate >= 4.3) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_labor_growth";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: severity === "normal"
        ? `增长与就业韧性良好（GDP ${formatPct(gdp, 1)} · 失业率 ${formatPct(unrate, 1)}）`
        : `就业转弱 / 衰退同步确认信号（萨姆指标 ${sahm !== null ? `${sahm.toFixed(2)}pp` : "--"} · 失业率 ${formatPct(unrate, 1)}）`,
      titleEn: severity === "normal"
        ? `Growth & Labor Resilient (GDP ${formatPct(gdp, 1)}, UNRATE ${formatPct(unrate, 1)})`
        : `Labor Cooling / Recession Inflection (Sahm ${sahm !== null ? `${sahm.toFixed(2)}pp` : "--"})`,
      summaryZh: `实际 GDP ${formatPct(gdp, 1)}，失业率 ${formatPct(unrate, 1)}，萨姆指标 ${sahm !== null ? `${sahm.toFixed(2)}pp` : "--"}。`,
      summaryEn: `Real GDP ${formatPct(gdp, 1)}, UNRATE ${formatPct(unrate, 1)}, Sahm ${sahm !== null ? `${sahm.toFixed(2)}pp` : "--"}.`,
      whatItMeansZh: severity === "normal"
        ? "实体增长与就业市场未出现非线性失速，经济基本面支持企业盈利维持韧性。"
        : "失业率相对过去 12 个月低点抬升（萨姆规则）或 GDP 失速是收益率倒挂之后最核心的同步衰退验证指标，说明紧缩滞后效应已传导至实体需求。",
      whatItMeansEn: severity === "normal"
        ? "Real output and labor demand remain resilient, underpinning corporate earnings."
        : "A rising Sahm Rule indicator or GDP stall confirms that tight policy has reached real demand—the classic coincident companion to yield-curve inversion.",
      portfolioImpactZh: severity === "normal"
        ? "基本面增长维度支持正常权益配置。"
        : "显著下调进攻性 Beta 与盈利周期敏感仓位，保留高流动性防御垫并避免在盈利下修初期盲目抄底周期股。",
      portfolioImpactEn: severity === "normal"
        ? "Growth backdrop supports normal equity allocation."
        : "Reduce cyclical beta, keep liquidity dry powder, and avoid catching falling cyclical earnings revisions.",
      valuationImpactZh: severity === "normal"
        ? "名义增长中枢稳定，企业利润率与远期收入假设风险可控。"
        : "直接冲击估值“分子端”——需下修显性预测期营收增速与营业利润率路径，并在情景权重中提高 Bear Case 占比。",
      valuationImpactEn: severity === "normal"
        ? "Steady macro growth supports baseline revenue and margin forecasts."
        : "Directly pressures valuation numerators—explicit revenue growth and operating margin paths require downward stress and higher bear-case weight.",
      invalidationConditionZh: "萨姆指标回落至 0.30pp 以下且实际 GDP 环比折年率维持 1.5% 以上。",
      invalidationConditionEn: "Sahm indicator falls below 0.30pp with real GDP above 1.5%.",
      metrics: [
        { labelZh: "实际 GDP", labelEn: "Real GDP", value: formatPct(gdp, 1), seriesId: "macro_us_real_gdp_qoq" },
        { labelZh: "失业率", labelEn: "UNRATE", value: formatPct(unrate, 1), seriesId: "macro_us_unemployment_rate" },
        { labelZh: "萨姆指标", labelEn: "Sahm Rule", value: sahm !== null ? `${sahm.toFixed(2)}pp` : "--", seriesId: "macro_us_sahm_indicator" },
      ],
      relatedSeriesIds: ["macro_us_real_gdp_qoq", "macro_us_unemployment_rate", "macro_us_sahm_indicator", "macro_us_initial_claims"],
      valuationChannels: ["terminal_growth", "earnings_cyclicality"],
      portfolioStance,
    };
  },
};

const volatilityPositioningMonitor: MacroSignalMonitor = {
  monitorKey: "volatility_positioning",
  category: "volatility_positioning",
  pillar: "positioning",
  evaluate(ctx) {
    const vix = rowVal(ctx.byId, "macro_us_vix_proxy");
    const vixRatio = rowVal(ctx.byId, "macro_pos_vix_term_ratio");
    const ma200 = rowVal(ctx.byId, "macro_pos_spy_ma200_dist");
    if (vix === null && vixRatio === null) return null;

    const vixThresh = ctx.harness.anomalyTrigger.vixThreshold;
    const ratioThresh = ctx.harness.anomalyTrigger.vixTermRatioThreshold;

    let severity: MacroSignalSeverity = "normal";
    let portfolioStance: MacroSignal["portfolioStance"] = "neutral";
    if ((vix !== null && vix >= vixThresh) || (vixRatio !== null && vixRatio >= ratioThresh + 0.04)) {
      severity = "critical";
      portfolioStance = "defensive";
    } else if ((vixRatio !== null && vixRatio >= ratioThresh) || (vix !== null && vix >= 22)) {
      severity = "alert";
      portfolioStance = "cautious";
    } else if (vixRatio !== null && vixRatio >= 0.96) {
      severity = "watch";
      portfolioStance = "cautious";
    }

    const signalId = "sig_vol_positioning";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return {
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      titleZh: severity === "normal"
        ? `波动率结构正常（VIX ${vix !== null ? vix.toFixed(1) : "--"}）`
        : `波动率期限倒挂 / 系统化去杠杆预警（VIX ${vix !== null ? vix.toFixed(1) : "--"} · VIX/VIX3M ${vixRatio !== null ? vixRatio.toFixed(2) : "--"}）`,
      titleEn: severity === "normal"
        ? `Volatility Term Structure Normal (VIX ${vix !== null ? vix.toFixed(1) : "--"})`
        : `Vol Backwardation / Systematic Deleveraging Risk`,
      summaryZh: `VIX ${vix !== null ? vix.toFixed(1) : "--"}，VIX/VIX3M ${vixRatio !== null ? vixRatio.toFixed(2) : "--"}，标普偏离 200D 均线 ${ma200 !== null ? `${ma200 >= 0 ? "+" : ""}${ma200.toFixed(1)}%` : "--"}。`,
      summaryEn: `VIX ${vix !== null ? vix.toFixed(1) : "--"}, VIX/VIX3M ${vixRatio !== null ? vixRatio.toFixed(2) : "--"}, SPY vs 200D MA ${ma200 !== null ? `${ma200 >= 0 ? "+" : ""}${ma200.toFixed(1)}%` : "--"}.`,
      whatItMeansZh: severity === "normal"
        ? "隐含波动率处于正向期限结构，CTA 与波动率控制基金暂无被迫机械减仓压力。"
        : "VIX 飙升且高于 VIX3M（期限倒挂）说明市场正在紧急抢购短期尾部保护，Vol-Control 与 CTA 策略容易触发机械化降仓并放大短期踩踏。",
      whatItMeansEn: severity === "normal"
        ? "Volatility remains in contango with minimal systematic selling pressure."
        : "VIX backwardation signals acute demand for near-term crash protection and raises mechanical CTA / vol-control deleveraging risk.",
      portfolioImpactZh: severity === "normal"
        ? "期权隐含波动率成本平稳，正常管理仓位即可。"
        : "严控期权卖方 Gamma/Vega 风险与融资仓位，分批操作避免在波动率峰值追涨杀跌。",
      portfolioImpactEn: severity === "normal"
        ? "Option implied volatility is calm for standard risk management."
        : "Cap short-option gamma/vega and margin exposure; stage any rebalancing rather than trading into volatility spikes.",
      valuationImpactZh: severity === "normal"
        ? "短期波动率对隐含 ERP 贡献中性。"
        : "高波动环境直接推升隐含 ERP，令股价相对基本面内在价值出现情绪化折价或剧烈宽幅震荡。",
      valuationImpactEn: severity === "normal"
        ? "Volatility adds no extra ERP premium."
        : "Elevated volatility lifts implied ERP and widens price-to-intrinsic-value dispersion.",
      invalidationConditionZh: "VIX 回落至 20 以下且 VIX/VIX3M 恢复至 0.95 以下正期限结构。",
      invalidationConditionEn: "VIX falls below 20 and VIX/VIX3M returns to contango below 0.95.",
      metrics: [
        { labelZh: "VIX", labelEn: "VIX", value: vix !== null ? vix.toFixed(1) : "--", seriesId: "macro_us_vix_proxy" },
        { labelZh: "VIX/VIX3M", labelEn: "VIX/VIX3M", value: vixRatio !== null ? vixRatio.toFixed(2) : "--", seriesId: "macro_pos_vix_term_ratio" },
        { labelZh: "SPY/200DMA", labelEn: "SPY/200DMA", value: ma200 !== null ? `${ma200 >= 0 ? "+" : ""}${ma200.toFixed(1)}%` : "--", seriesId: "macro_pos_spy_ma200_dist" },
      ],
      relatedSeriesIds: ["macro_us_vix_proxy", "macro_pos_vix_term_ratio", "macro_pos_spy_ma200_dist"],
      valuationChannels: ["erp", "multiple_duration"],
      portfolioStance,
    };
  },
};

export const MACRO_SIGNAL_MONITORS: readonly MacroSignalMonitor[] = [
  yieldCurveMonitor,
  creditStressMonitor,
  realRateMonitor,
  liquidityPlumbingMonitor,
  inflationRegimeMonitor,
  laborGrowthMonitor,
  volatilityPositioningMonitor,
];

export function evaluateMacroSignalMonitors(
  ctx: MacroMonitorContext,
  monitors: readonly MacroSignalMonitor[] = MACRO_SIGNAL_MONITORS,
): {
  yieldCurveAnalysis: MacroYieldCurveAnalysis | null;
  signals: MacroSignal[];
} {
  const yieldCurveAnalysis = ctx.yieldCurveAnalysis ?? analyzeYieldCurve(ctx);
  const enrichedCtx: MacroMonitorContext = { ...ctx, yieldCurveAnalysis };

  const signals: MacroSignal[] = [];
  for (const monitor of monitors) {
    const result = monitor.evaluate(enrichedCtx);
    if (result) signals.push(result);
  }

  signals.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (rankDiff !== 0) return rankDiff;
    if (a.category === "yield_curve" && b.category !== "yield_curve") return -1;
    if (b.category === "yield_curve" && a.category !== "yield_curve") return 1;
    return a.signalId.localeCompare(b.signalId);
  });

  return { yieldCurveAnalysis, signals };
}

export function toMacroSignalSummary(signal: MacroSignal): MacroSignalSummary {
  return {
    signalId: signal.signalId,
    monitorKey: signal.monitorKey,
    category: signal.category,
    pillar: signal.pillar,
    severity: signal.severity,
    transition: signal.transition,
    ...(signal.nominal10yChangeBps !== undefined ? { nominal10yChangeBps: signal.nominal10yChangeBps } : {}),
    ...(signal.nominal10yShock !== undefined ? { nominal10yShock: signal.nominal10yShock } : {}),
    titleZh: signal.titleZh,
    titleEn: signal.titleEn,
    summaryZh: signal.summaryZh,
    summaryEn: signal.summaryEn,
    whatItMeansZh: signal.whatItMeansZh,
    whatItMeansEn: signal.whatItMeansEn,
    portfolioImpactZh: signal.portfolioImpactZh,
    portfolioImpactEn: signal.portfolioImpactEn,
    valuationImpactZh: signal.valuationImpactZh,
    valuationImpactEn: signal.valuationImpactEn,
    valuationChannels: signal.valuationChannels,
    portfolioStance: signal.portfolioStance,
  };
}

export function selectNotableMacroSignals(signals: readonly MacroSignal[]): MacroSignal[] {
  const isFresh = (s: MacroSignal): boolean =>
    s.transition === "new" || s.transition === "escalated" || s.transition === "uninverted";
  return signals
    .filter(
      (s) =>
        (s.severity === "critical" || s.severity === "alert")
        && (isFresh(s) || s.severity === "critical"),
    )
    .sort((a, b) => {
      const freshDiff = Number(isFresh(b)) - Number(isFresh(a));
      if (freshDiff !== 0) return freshDiff;
      const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (rankDiff !== 0) return rankDiff;
      if (a.category === "yield_curve" && b.category !== "yield_curve") return -1;
      if (b.category === "yield_curve" && a.category !== "yield_curve") return 1;
      return a.signalId.localeCompare(b.signalId);
    });
}

export function hydrateMacroSignalsFromSnapshot(input: {
  asOf: string;
  summary?: MacroSnapshotSummary | null;
  valuationPack?: MacroValuationPack | null;
  rows?: MacroSeriesRow[] | null;
  pointsBySeriesId?: Map<string, ProviderPoint[]> | null;
  harness?: MacroHarnessConfig | null;
}): {
  yieldCurveAnalysis: MacroYieldCurveAnalysis | null;
  signals: MacroSignal[];
} {
  const existingCurve = input.summary?.yieldCurveAnalysis
    ?? input.valuationPack?.discountAnchors.yieldCurveAnalysis
    ?? null;
  const existingSignals = input.summary?.signals ?? [];

  if (existingCurve && existingSignals.length > 0) {
    return { yieldCurveAnalysis: existingCurve, signals: existingSignals };
  }

  const byId = new Map<string, MacroSeriesRow>();
  if (input.rows?.length) {
    for (const row of input.rows) byId.set(row.seriesId, row);
  } else {
    const defById = new Map(MACRO_SERIES_CATALOG.map((d) => [d.seriesId, d]));
    const putSynthetic = (seriesId: string, latestValue: number | null | undefined) => {
      if (typeof latestValue !== "number" || !Number.isFinite(latestValue) || byId.has(seriesId)) return;
      const def = defById.get(seriesId);
      if (!def) return;
      byId.set(seriesId, {
        seriesId: def.seriesId,
        pillar: def.pillar,
        tier: def.tier,
        titleEn: def.titleEn,
        titleZh: def.titleZh,
        unit: def.unit,
        frequency: def.frequency,
        sourceName: def.sourceName,
        sourceSeriesCode: def.sourceSeriesCode,
        sourceUrl: def.sourceUrl,
        isDerived: Boolean(def.isDerived),
        enabled: true,
        latestDate: input.asOf,
        latestValue,
        prevValue: null,
        deltaAbs: null,
        deltaPct: null,
        zScore3y: null,
        pctRank3y: null,
        status: "ok",
        lastError: null,
        updatedAt: input.asOf,
      });
    };

    for (const h of input.summary?.highlights ?? []) {
      putSynthetic(h.seriesId, h.latestValue);
    }

    const d = input.valuationPack?.discountAnchors;
    if (d) {
      putSynthetic("macro_us_curve_10y_2y", d.curveSlope10y2yBps);
      putSynthetic("macro_us_curve_10y_3m", d.curveSlope10y3mBps);
      putSynthetic("macro_us_curve_30y_2y", d.curveSlope30y2yBps);
      putSynthetic("macro_us_curve_2y_3m", d.curveSlope2y3mBps);
      putSynthetic("macro_us_ust_10y", d.riskFree10y !== null ? round(d.riskFree10y * 100, 3) : null);
      putSynthetic("macro_us_tips_10y_real", d.realRate10y !== null ? round(d.realRate10y * 100, 3) : null);
      putSynthetic("macro_us_breakeven_10y", d.breakeven10y !== null ? round(d.breakeven10y * 100, 3) : null);
      putSynthetic("macro_us_inflation_5y5y", d.inflation5y5y !== null ? round(d.inflation5y5y * 100, 3) : null);
      putSynthetic("macro_us_hy_oas", d.hyOasBps);
      putSynthetic("macro_us_ig_oas", d.igOasBps);
      putSynthetic("macro_us_bbb_oas", d.bbbOasBps);
      for (const pt of d.yieldCurve ?? []) {
        const tenorToSeries: Record<string, string> = {
          "3m": "macro_us_ust_3m",
          "6m": "macro_us_ust_6m",
          "1y": "macro_us_ust_1y",
          "2y": "macro_us_ust_2y",
          "5y": "macro_us_ust_5y",
          "10y": "macro_us_ust_10y",
          "20y": "macro_us_ust_20y",
          "30y": "macro_us_ust_30y",
        };
        const sid = tenorToSeries[pt.tenor];
        if (sid) putSynthetic(sid, pt.yieldPct);
      }

      const y3m = rowVal(byId, "macro_us_ust_3m");
      const y2y = rowVal(byId, "macro_us_ust_2y");
      const y10y = rowVal(byId, "macro_us_ust_10y");
      const y30y = rowVal(byId, "macro_us_ust_30y");
      if (y10y !== null && y2y !== null) putSynthetic("macro_us_curve_10y_2y", round((y10y - y2y) * 100, 2));
      if (y10y !== null && y3m !== null) putSynthetic("macro_us_curve_10y_3m", round((y10y - y3m) * 100, 2));
      if (y30y !== null && y2y !== null) putSynthetic("macro_us_curve_30y_2y", round((y30y - y2y) * 100, 2));
      if (y2y !== null && y3m !== null) putSynthetic("macro_us_curve_2y_3m", round((y2y - y3m) * 100, 2));
    }

    const liq = input.summary?.liquiditySummary;
    if (liq) {
      putSynthetic("macro_liq_net_liquidity", liq.netLiquidityUsdBn);
      putSynthetic("macro_liq_tga_rrp_drain", liq.tgaPlusRrpDrainUsdBn);
      putSynthetic("macro_liq_sofr_iorb_spread", liq.sofrIorbSpreadBps);
      putSynthetic("macro_pos_vix_term_ratio", liq.vixTermRatio);
    }
  }

  const rows = [...byId.values()];
  if (rows.length === 0) {
    return { yieldCurveAnalysis: existingCurve, signals: existingSignals };
  }

  const evaluated = evaluateMacroSignalMonitors({
    asOf: input.asOf,
    rows,
    byId,
    pointsBySeriesId: input.pointsBySeriesId ?? new Map(),
    harness: input.harness ?? defaultMacroHarnessConfig(),
    yieldCurveAnalysis: existingCurve,
  });

  return {
    yieldCurveAnalysis: existingCurve ?? evaluated.yieldCurveAnalysis,
    signals: existingSignals.length > 0 ? existingSignals : evaluated.signals,
  };
}
