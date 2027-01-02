import { macroSeriesById } from "./catalog.ts";
import type {
  MacroAnomalySignal,
  MacroSignal,
  MacroSignalCategory,
  MacroSignalSummary,
  MacroSnapshotSummary,
  MacroStressShockSpec,
  MacroValuationPack,
  MacroValuationScenarioBridgeItem,
  MacroYieldCurveAnalysis,
} from "./contract.ts";

const titles: Record<MacroSignalCategory, [string, string]> = {
  yield_curve: ["美债期限利差", "Treasury spreads"],
  credit_stress: ["信用利差与 NFCI", "Credit spreads and NFCI"],
  real_rates: ["10 年期美债收益率", "10Y Treasury yields"],
  liquidity: ["美元净流动性与 SOFR-IORB", "USD net liquidity and SOFR-IORB"],
  inflation: ["核心 PCE 与通胀预期", "Core PCE and inflation expectations"],
  growth_labor: ["实际 GDP 与就业指标", "Real GDP and labor indicators"],
  volatility_positioning: ["VIX 与 VIX/VIX3M", "VIX and VIX/VIX3M"],
};

// Build display fields from observations, including when reading older snapshots.
// Never replay cached interpretations or infer a fresh transition from a saved alert.
export function curveFacts(curve: Omit<MacroYieldCurveAnalysis, "headlineZh" | "headlineEn">): MacroYieldCurveAnalysis {
  const { curveDynamics } = curve;
  let { status, isInverted, justInverted, justUninverted, inversionDepthBps, inversionDurationDays } = curve;
  const spreads = (curve.spreads ?? []).map(s => {
    const negative = s.spreadBps != null && s.spreadBps < 0;
    return { ...s, isInverted: negative, consecutiveInvertedDays: negative ? s.consecutiveInvertedDays : 0 };
  });
  const measured = spreads.filter(s => s.pair !== "2Y-3M" && s.spreadBps != null);
  const inverted = measured.filter(s => s.isInverted);
  // A legacy snapshot may have used the configured warning threshold as zero.
  if (measured.length && isInverted !== Boolean(inverted.length)) {
    isInverted = inverted.length > 0;
    justInverted = justUninverted = false;
    inversionDepthBps = isInverted ? Math.min(...inverted.map(s => s.spreadBps!)) : null;
    inversionDurationDays = 0;
    status = isInverted ? "inverted_partial" : measured.some(s => s.spreadBps! <= 20) ? "flat" : "normal";
  }
  const pairs = inverted.map(s => `${s.pair} ${s.spreadBps}bps`).join(" · ");
  const cleared = status === "bull_steepening_uninvert";
  return {
    status, isInverted, justInverted, justUninverted, inversionDepthBps, inversionDurationDays, curveDynamics, spreads,
    headlineZh: pairs ? `美债收益率曲线倒挂（${pairs}）` : cleared ? "美债收益率曲线解除倒挂" : "美债期限利差",
    headlineEn: pairs ? `Treasury curve inversion (${pairs})` : cleared ? "Treasury curve un-inversion" : "Treasury spreads",
  };
}

type Reading = Omit<MacroSignal, "titleZh" | "titleEn" | "summaryZh" | "summaryEn">;

export function signalFacts(signal: Reading, curve?: MacroYieldCurveAnalysis | null, ratio?: number | null): MacroSignal {
  const { signalId, monitorKey, category, pillar, severity, active, transition, asOf, relatedSeriesIds,
    nominal10yChangeBps: move, nominal10yShock, rateThresholds } = signal;
  let metrics = signal.metrics ?? [];
  let [titleZh, titleEn] = titles[category] ?? ["宏观指标", "Macro indicators"];
  let thresholds: Pick<MacroSignal, "rateThresholds" | "invalidationConditionZh" | "invalidationConditionEn"> = {};
  if (category === "yield_curve" && curve) {
    if (!curve.inversionDurationDays) metrics = metrics.filter(m => m.labelZh !== "连续倒挂");
    titleZh = curve.headlineZh;
    titleEn = curve.headlineEn;
  } else if (category === "real_rates") {
    const real = metrics.find(m => m.seriesId === "macro_us_tips_10y_real")?.value;
    const { nominalBps, realPct } = rateThresholds ?? {};
    const conditionsZh: string[] = [], conditionsEn: string[] = [];
    if (nominal10yShock && move != null) {
      const down = move < 0;
      titleZh = `10 年期美债名义收益率 5 日${down ? "下跌" : "上涨"} ${Math.abs(move)} 个基点`;
      titleEn = `10Y Treasury nominal yield ${down ? "fell" : "rose"} ${Math.abs(move)} bp in 5 days`;
      if (nominalBps != null) {
        conditionsZh.push(`5 日${down ? "跌幅" : "涨幅"} < ${nominalBps}bps`);
        conditionsEn.push(`5d ${down ? "decline" : "increase"} < ${nominalBps}bps`);
      }
    }
    if (realPct != null) {
      titleZh = (nominal10yShock ? titleZh + " · " : "10 年期美债") + "实际利率 " + (real ?? "—");
      titleEn = (nominal10yShock ? titleEn + " · " : "10Y Treasury ") + "real yield " + (real ?? "—");
      conditionsZh.push(`实际利率 < ${realPct.toFixed(2)}%`);
      conditionsEn.push(`Real yield < ${realPct.toFixed(2)}%`);
    }
    if (conditionsZh.length) thresholds = {
      rateThresholds, invalidationConditionZh: conditionsZh.join(" · "), invalidationConditionEn: conditionsEn.join(" · "),
    };
  } else if (category === "volatility_positioning") {
    const ratioId = "macro_pos_vix_term_ratio";
    const vix = metrics.find(m => m.seriesId === "macro_us_vix_proxy")?.value;
    // The old metric rounded to two decimals. Prefer the same snapshot's full-precision ratio.
    const value = ratio === undefined ? Number(metrics.find(m => m.seriesId === ratioId)?.value) : ratio;
    const observed = value != null && Number.isFinite(value) && value > 0;
    const inverted = observed && value > 1;
    const quote = observed ? String(value) : "—";
    metrics = metrics.map(m => m.seriesId === ratioId ? { ...m, value: quote } : m);
    const values = `VIX ${vix ?? "—"} · VIX/VIX3M ${quote}`;
    titleZh = values + (inverted ? " · 期限倒挂" : "");
    titleEn = values + (inverted ? " · Backwardation" : "");
  }

  return {
    signalId, monitorKey, category, pillar, severity, active, transition, asOf, metrics, relatedSeriesIds,
    ...(move !== undefined ? { nominal10yChangeBps: move } : {}),
    ...(nominal10yShock !== undefined ? { nominal10yShock } : {}),
    ...thresholds, titleZh, titleEn,
    summaryZh: metrics.map(m => `${m.labelZh} ${m.value}`).join(" · "),
    summaryEn: metrics.map(m => `${m.labelEn} ${m.value}`).join(" · "),
  };
}

export function signalSummary(signal: MacroSignal): MacroSignalSummary {
  const { signalId, monitorKey, category, pillar, severity, transition, titleZh, titleEn, summaryZh, summaryEn,
    nominal10yChangeBps, nominal10yShock, rateThresholds, metrics } = signal;
  return {
    signalId, monitorKey, category, pillar, severity, transition, titleZh, titleEn, summaryZh, summaryEn,
    ...(metrics?.length ? { metrics } : {}),
    ...(rateThresholds ? { rateThresholds } : {}),
    ...(nominal10yChangeBps !== undefined ? { nominal10yChangeBps } : {}),
    ...(nominal10yShock !== undefined ? { nominal10yShock } : {}),
  };
}

function savedRatio(summary?: MacroSnapshotSummary | null) {
  if (summary?.liquiditySummary?.vixTermRatio !== undefined) return summary.liquiditySummary.vixTermRatio;
  return summary?.highlights?.find(h => h.seriesId === "macro_pos_vix_term_ratio")?.latestValue;
}

export function savedSignals(summary?: MacroSnapshotSummary | null, curve?: MacroYieldCurveAnalysis | null) {
  const ratio = savedRatio(summary);
  return summary?.signals?.map(s => signalFacts(s, curve, ratio)) ?? [];
}

type PillarScores = MacroSnapshotSummary["pillarScores"];
type Observation = Pick<MacroSnapshotSummary["highlights"][number], "seriesId" | "latestValue">;

export function pillarFacts(
  scores: { [K in keyof PillarScores]: Pick<PillarScores[K], "score"> },
  observations: Observation[],
  curve?: MacroYieldCurveAnalysis | null,
): PillarScores {
  const byId = new Map(observations.map(o => [o.seriesId, o.latestValue]));
  const value = (id: string, unit = "") => {
    const n = byId.get(id);
    if (id === "macro_pos_vix_term_ratio" && (n == null || n <= 0)) return "—";
    return n != null && Number.isFinite(n) ? n + unit : "—";
  };
  const gdp = value("macro_us_real_gdp_qoq", "%"), unemployment = value("macro_us_unemployment_rate", "%");
  const pce = value("macro_us_core_pce_yoy", "%"), inflation = value("macro_us_breakeven_10y", "%");
  const nominal = value("macro_us_ust_10y", "%"), real = value("macro_us_tips_10y_real", "%");
  const credit = value("macro_us_hy_oas", "bps"), nfci = value("macro_us_nfci");
  const usd = value("macro_fx_broad_usd"), effr = value("macro_policy_effr", "%");
  const liquidity = value("macro_liq_net_liquidity", "B USD"), spread = value("macro_liq_sofr_iorb_spread", "bps");
  const ratio = value("macro_pos_vix_term_ratio"), repo = value("macro_pos_ofr_sponsored_repo", "B USD");
  const slopes = `10Y-2Y ${value("macro_us_curve_10y_2y", "bps")} · 10Y-3M ${value("macro_us_curve_10y_3m", "bps")}`;
  const inverted = curve?.spreads.some(s => s.pair !== "2Y-3M" && s.spreadBps != null && s.spreadBps < 0);
  const headlines: Record<keyof PillarScores, [string, string]> = {
    growth: [`实际 GDP ${gdp} · 失业率 ${unemployment}`, `Real GDP ${gdp} · Unemployment ${unemployment}`],
    inflation: [`核心 PCE ${pce} · 10Y 盈亏平衡 ${inflation}`, `Core PCE ${pce} · 10Y BE ${inflation}`],
    rates: [`10Y 美债 ${nominal} · ${slopes}${inverted ? " · 倒挂" : ""}`, `10Y UST ${nominal} · ${slopes}${inverted ? " · Inverted" : ""}`],
    credit: [`高收益利差 ${credit} · NFCI ${nfci}`, `HY OAS ${credit} · NFCI ${nfci}`],
    fx_commodities: [`美元指数代理 ${usd}`, `USD proxy ${usd}`],
    policy: [`EFFR ${effr} · 10Y 实际利率 ${real}`, `EFFR ${effr} · 10Y Real ${real}`],
    liquidity: [`净流动性 ${liquidity} · SOFR-IORB ${spread}`, `Net liquidity ${liquidity} · SOFR-IORB ${spread}`],
    positioning: [`VIX/VIX3M ${ratio} · FICC 回购 ${repo}`, `VIX/VIX3M ${ratio} · FICC Repo ${repo}`],
  };
  const result = {} as PillarScores;
  for (const key of Object.keys(headlines) as (keyof PillarScores)[]) {
    if (!scores?.[key]) continue;
    const [headlineZh, headlineEn] = headlines[key];
    result[key] = { score: scores[key].score, headlineZh, headlineEn };
  }
  return result;
}

export function anomalyFacts(a: Omit<MacroAnomalySignal, "reason">): MacroAnomalySignal {
  const { seriesId, value, threshold, deltaAbs, zScore3y } = a;
  let label = ({
    macro_us_curve_10y_2y: "10Y-2Y (bps)",
    macro_us_curve_10y_3m: "10Y-3M (bps)",
    macro_liq_sofr_iorb_spread: "SOFR-IORB (bps)",
    macro_us_sahm_indicator: "Sahm (pp)",
    macro_pos_vix_term_ratio: "VIX/VIX3M",
    macro_us_vix_proxy: "VIX",
  } as Record<string, string>)[seriesId] ?? seriesId;
  let reading = value;
  if (a.severity === "watch" && zScore3y !== null) {
    label = "3Y z-score";
    reading = zScore3y;
  } else if (deltaAbs != null && ["macro_us_ust_10y", "macro_us_hy_oas", "macro_liq_net_liquidity"].includes(seriesId)) {
    label = seriesId === "macro_liq_net_liquidity" ? "Net liquidity 4w Δ (USD Bn)" :
      seriesId === "macro_us_ust_10y" ? "UST 10Y 5d Δ (bps)" : "HY OAS 5d Δ (bps)";
    reading = deltaAbs;
  }
  return { ...a, reason: `${label} ${reading} · threshold ${threshold}` };
}

export function summaryFacts(summary: MacroSnapshotSummary): MacroSnapshotSummary {
  const curve = summary.yieldCurveAnalysis ? curveFacts(summary.yieldCurveAnalysis) : null;
  return {
    ...summary,
    yieldCurveAnalysis: curve,
    signals: savedSignals(summary, curve),
    pillarScores: pillarFacts(summary.pillarScores, summary.highlights ?? [], curve),
    anomalies: (summary.anomalies ?? []).map(anomalyFacts),
    highlights: (summary.highlights ?? []).map((h) => {
      const def = macroSeriesById(h.seriesId);
      return def ? { ...h, titleEn: def.titleEn, titleZh: def.titleZh } : h;
    }),
  };
}

const scenarioLabels = {
  upside: ["上行情景", "Upside scenario"],
  base: ["基准情景", "Base scenario"],
  downside: ["下行情景", "Downside scenario"],
} as const;

type Scenario = Omit<MacroValuationScenarioBridgeItem, "labelEn" | "labelZh" | "summaryEn" | "summaryZh">;
const bps = (value: number) => `${value > 0 ? "+" : ""}${value}bps`;
export function scenarioFacts(s: Scenario): MacroValuationScenarioBridgeItem {
  const [labelZh, labelEn] = scenarioLabels[s.id];
  const shifts = `Rf ${bps(s.rfDeltaBps)} · ERP ${bps(s.erpDeltaBps)} · WACC ${bps(s.waccShiftBps)}`;
  return {
    ...s, labelZh, labelEn,
    summaryZh: `${shifts} · 增长率 ${bps(s.growthDeltaBps)}`,
    summaryEn: `${shifts} · Growth ${bps(s.growthDeltaBps)}`,
  };
}

export function shockFacts(s: Omit<MacroStressShockSpec, "labelZh" | "labelEn">): MacroStressShockSpec {
  const label = `Rf ${bps(s.rfDeltaBps)} · ERP ${bps(s.erpDeltaBps)} · HY OAS ${bps(s.hyOasDeltaBps)}`;
  return { ...s, labelZh: `${label} · 增长率 ${bps(s.growthDeltaBps)}`, labelEn: `${label} · Growth ${bps(s.growthDeltaBps)}` };
}

// The compact pack can arrive without a full summary in a queued event.
// Reconstruct old titles from available measurements only, preserving signal identities.
export function packFacts(pack: MacroValuationPack, summary?: MacroSnapshotSummary | null): MacroValuationPack {
  const { discountAnchors, growthAnchors, scenarioBridge } = pack;
  const curve = discountAnchors.yieldCurveAnalysis ? curveFacts(discountAnchors.yieldCurveAnalysis) : null;
  const result = {
    ...pack, discountAnchors: { ...discountAnchors, yieldCurveAnalysis: curve }, growthAnchors: { ...growthAnchors },
    stressShocks: (pack.stressShocks ?? []).map(shockFacts),
    activeSignals: pack.activeSignals?.map(s => {
      const full = summary?.signals?.find(row => row.signalId === s.signalId);
      if (full) return signalSummary(signalFacts(full, curve, savedRatio(summary)));
      return signalSummary(signalFacts({
        ...s, active: true, asOf: pack.asOf, metrics: s.metrics ?? [], relatedSeriesIds: [],
      }, curve, savedRatio(summary)));
    }),
  };
  if ("waccSpreadSignal" in result.discountAnchors) delete result.discountAnchors.waccSpreadSignal;
  if ("corporateProfitShareRegime" in result.growthAnchors) delete result.growthAnchors.corporateProfitShareRegime;
  if (scenarioBridge?.upside && scenarioBridge.base && scenarioBridge.downside) {
    result.scenarioBridge = {
      upside: scenarioFacts(scenarioBridge.upside), base: scenarioFacts(scenarioBridge.base), downside: scenarioFacts(scenarioBridge.downside),
    };
  }
  return result;
}
