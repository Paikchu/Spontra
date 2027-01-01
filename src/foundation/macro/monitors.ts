import { curveFacts, savedSignals, signalFacts, signalSummary } from "./observations.ts";
import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import type {
  MacroHarnessConfig,
  MacroPillar,
  MacroSeriesRow,
  MacroSignal,
  MacroSignalCategory,
  MacroSignalSeverity,
  MacroSignalTransition,
  MacroSnapshotSummary,
  MacroValuationPack,
  MacroYieldCurveAnalysis,
  MacroYieldCurveDynamics,
  MacroYieldCurveSpreadPoint,
  MacroYieldCurveStatus,
} from "./contract.ts";
import type { ProviderPoint } from "./providers/types.ts";
import { fiveDayDelta, lookbackDelta, positiveRatio, round, rowVal, toUtcDayMs } from "./series-math.ts";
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
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v}bps`;
}

function formatPct(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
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

export function analyzeYieldCurve(ctx: MacroMonitorContext): MacroYieldCurveAnalysis | null {
  const { byId, pointsBySeriesId, harness, previousSummary } = ctx;
  const deepThreshold = harness.anomalyTrigger.curveDeepInversionBpsThreshold;

  const spreadSpecs: Array<{
    pair: MacroYieldCurveSpreadPoint["pair"];
    seriesId: string;
  }> = [
    { pair: "10Y-2Y", seriesId: "macro_us_curve_10y_2y" },
    { pair: "10Y-3M", seriesId: "macro_us_curve_10y_3m" },
    { pair: "30Y-2Y", seriesId: "macro_us_curve_30y_2y" },
    { pair: "2Y-3M", seriesId: "macro_us_curve_2y_3m" },
  ];

  const spreads: MacroYieldCurveSpreadPoint[] = spreadSpecs.map((spec) => {
    const row = byId.get(spec.seriesId);
    const pts = pointsBySeriesId.get(spec.seriesId);
    const spreadBps = rowVal(byId, spec.seriesId);
    const prevSpreadBps = row && typeof row.prevValue === "number" && Number.isFinite(row.prevValue) ? row.prevValue : null;
    const delta5dBps = fiveDayDelta(pts);
    // An early-warning threshold may be positive. Only a negative spread is inverted.
    const isInverted = spreadBps !== null && spreadBps < 0;
    const consecutiveInvertedDays = pts?.length
      ? countConsecutiveBelow(pts, 0)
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
    ? Math.min(...invertedKey.map((s) => s.spreadBps!))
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
  const uninvertAge2y = recentUninversionAge(pointsBySeriesId.get("macro_us_curve_10y_2y"), 0);
  const uninvertAge3m = recentUninversionAge(pointsBySeriesId.get("macro_us_curve_10y_3m"), 0);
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

  return curveFacts({
    status, isInverted, justInverted, justUninverted, inversionDepthBps,
    inversionDurationDays, curveDynamics, spreads,
  });
}

const yieldCurveMonitor: MacroSignalMonitor = {
  monitorKey: "yield_curve_inversion",
  category: "yield_curve",
  pillar: "rates",
  evaluate(ctx) {
    const analysis = ctx.yieldCurveAnalysis ? curveFacts(ctx.yieldCurveAnalysis) : analyzeYieldCurve(ctx);
    if (!analysis) return null;

    const s10y2y = analysis.spreads.find((s) => s.pair === "10Y-2Y");
    const s10y3m = analysis.spreads.find((s) => s.pair === "10Y-3M");
    const s30y2y = analysis.spreads.find((s) => s.pair === "30Y-2Y");
    const s2y3m = analysis.spreads.find((s) => s.pair === "2Y-3M");
    const limits = ctx.harness.anomalyTrigger;
    const hit2y = s10y2y?.spreadBps != null && s10y2y.spreadBps < limits.curve10y2yInversionBpsThreshold;
    const hit3m = s10y3m?.spreadBps != null && s10y3m.spreadBps < limits.curve10y3mInversionBpsThreshold;
    let severity: MacroSignalSeverity = "normal";
    let transitionOverride: MacroSignalTransition | null = null;

    if (hit2y || hit3m || s30y2y?.isInverted) {
      severity = analysis.status === "deeply_inverted" || (hit2y && hit3m) ? "critical" : "alert";
      if (analysis.justInverted) transitionOverride = "new";
    } else if (analysis.status === "bull_steepening_uninvert") {
      severity = "alert";
      if (analysis.justUninverted) transitionOverride = "uninverted";
    } else if (analysis.status === "flat" || analysis.isInverted) {
      severity = "watch";
    }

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

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics,
      relatedSeriesIds: [
        "macro_us_curve_10y_2y",
        "macro_us_curve_10y_3m",
        "macro_us_curve_30y_2y",
        "macro_us_curve_2y_3m",
        "macro_us_ust_2y",
        "macro_us_ust_10y",
      ],
    }, analysis);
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
    if ((hy !== null && hy >= 520) || (dHy5d !== null && dHy5d >= ctx.harness.anomalyTrigger.hyOas5dChangeBpsThreshold) || (nfci !== null && nfci >= 0.3)) {
      severity = "critical";
    } else if ((hy !== null && hy >= 430) || (dHy5d !== null && dHy5d >= 40) || (nfci !== null && nfci >= 0.0)) {
      severity = "alert";
    } else if ((hy !== null && hy >= 370) || (dHy5d !== null && dHy5d >= 20)) {
      severity = "watch";
    }

    const signalId = "sig_credit_spread_stress";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics: [
        { labelZh: "HY 利差", labelEn: "HY OAS", value: formatBps(hy), seriesId: "macro_us_hy_oas" },
        { labelZh: "HY 5 日变动", labelEn: "HY 5d change", value: formatBps(dHy5d), seriesId: "macro_us_hy_oas" },
        { labelZh: "IG 利差", labelEn: "IG OAS", value: formatBps(ig), seriesId: "macro_us_ig_oas" },
        { labelZh: "NFCI 指数", labelEn: "NFCI", value: nfci !== null ? nfci.toFixed(2) : "—", seriesId: "macro_us_nfci" },
      ],
      relatedSeriesIds: ["macro_us_hy_oas", "macro_us_bbb_oas", "macro_us_ig_oas", "macro_us_nfci"],
    });
  },
};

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
    if ((real10y !== null && real10y >= realAlert + 0.35) || (nominalShockBps !== null && Math.abs(nominalShockBps) >= rateJumpBps + 15)) {
      severity = "critical";
    } else if (highReal || nominalShockBps !== null) {
      severity = "alert";
    } else if (real10y !== null && real10y >= realAlert - 0.25) {
      severity = "watch";
    }

    const signalId = "sig_real_rate_pressure";
    const prior = ctx.previousSummary?.signals?.find((s) => s.signalId === signalId);
    const priorShock = prior?.nominal10yShock;
    const newShock = nominal10yShock && priorShock !== undefined && priorShock !== nominal10yShock;
    const transition = computeTransition(signalId, severity, ctx.previousSummary, newShock ? "new" : null);

    return signalFacts({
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
      rateThresholds: {
        ...(nominal10yShock ? { nominalBps: rateJumpBps } : {}),
        ...(highReal ? { realPct: realAlert } : severity === "watch" ? { realPct: realAlert - 0.25 } : {}),
      },
      metrics: [
        { labelZh: "10Y 实际利率", labelEn: "10Y Real", value: formatPct(real10y), seriesId: "macro_us_tips_10y_real" },
        { labelZh: "10Y 名义", labelEn: "10Y UST", value: formatPct(ust10y), seriesId: "macro_us_ust_10y" },
        { labelZh: "10Y 5D 变动", labelEn: "10Y 5D", value: formatBps(d10y5dBps), seriesId: "macro_us_ust_10y" },
      ],
      relatedSeriesIds: ["macro_us_tips_10y_real", "macro_us_ust_10y"],
    });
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
    if ((sofrIorb !== null && sofrIorb >= sofrThresh) || (netLiqDelta4w !== null && netLiqDelta4w <= -liqThresh * 1.35)) {
      severity = "critical";
    } else if ((sofrIorb !== null && sofrIorb >= Math.max(5, sofrThresh * 0.6)) || (netLiqDelta4w !== null && netLiqDelta4w <= -liqThresh)) {
      severity = "alert";
    } else if (netLiqDelta4w !== null && netLiqDelta4w <= -50) {
      severity = "watch";
    }

    const signalId = "sig_usd_liquidity";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics: [
        { labelZh: "净流动性", labelEn: "Net Liq", value: netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "—", seriesId: "macro_liq_net_liquidity" },
        { labelZh: "4W 变动", labelEn: "4W Delta", value: netLiqDelta4w !== null ? `${netLiqDelta4w >= 0 ? "+" : ""}${netLiqDelta4w.toFixed(0)}B` : "—", seriesId: "macro_liq_net_liquidity" },
        { labelZh: "SOFR-IORB", labelEn: "SOFR-IORB", value: formatBps(sofrIorb), seriesId: "macro_liq_sofr_iorb_spread" },
      ],
      relatedSeriesIds: ["macro_liq_net_liquidity", "macro_liq_sofr_iorb_spread", "macro_liq_tga_rrp_drain"],
    });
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
    if ((corePce !== null && corePce >= pceAlert + 0.4) || (be10y !== null && be10y >= 2.75)) {
      severity = "critical";
    } else if ((corePce !== null && corePce >= pceAlert) || (be10y !== null && be10y >= 2.55)) {
      severity = "alert";
    } else if ((corePce !== null && corePce >= 2.7) || (be10y !== null && be10y >= 2.4)) {
      severity = "watch";
    }

    const signalId = "sig_inflation_regime";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics: [
        { labelZh: "核心 PCE", labelEn: "Core PCE", value: formatPct(corePce), seriesId: "macro_us_core_pce_yoy" },
        { labelZh: "10Y 盈亏平衡", labelEn: "10Y BE", value: formatPct(be10y), seriesId: "macro_us_breakeven_10y" },
        { labelZh: "5Y5Y 预期", labelEn: "5Y5Y Fwd", value: formatPct(fwd5y5y), seriesId: "macro_us_inflation_5y5y" },
      ],
      relatedSeriesIds: ["macro_us_core_pce_yoy", "macro_us_breakeven_10y", "macro_us_inflation_5y5y"],
    });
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
    if (sahm === null && unrate === null && gdp === null && claims === null) return null;

    const sahmThresh = ctx.harness.anomalyTrigger.sahmRuleThresholdPp;
    let severity: MacroSignalSeverity = "normal";
    if ((sahm !== null && sahm >= sahmThresh) || (gdp !== null && gdp < 0.5) || (unrate !== null && unrate >= 4.8)) {
      severity = "critical";
    } else if ((sahm !== null && sahm >= sahmThresh * 0.7) || (gdp !== null && gdp < 1.2) || (claims !== null && claims >= 260)) {
      severity = "alert";
    } else if (unrate !== null && unrate >= 4.3) {
      severity = "watch";
    }

    const signalId = "sig_labor_growth";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics: [
        { labelZh: "实际 GDP", labelEn: "Real GDP", value: formatPct(gdp, 1), seriesId: "macro_us_real_gdp_qoq" },
        { labelZh: "失业率", labelEn: "UNRATE", value: formatPct(unrate, 1), seriesId: "macro_us_unemployment_rate" },
        { labelZh: "初请失业金人数", labelEn: "Initial claims", value: claims !== null ? `${claims}K` : "—", seriesId: "macro_us_initial_claims" },
        { labelZh: "萨姆指标", labelEn: "Sahm Rule", value: sahm !== null ? `${sahm.toFixed(2)}pp` : "—", seriesId: "macro_us_sahm_indicator" },
      ],
      relatedSeriesIds: ["macro_us_real_gdp_qoq", "macro_us_unemployment_rate", "macro_us_sahm_indicator", "macro_us_initial_claims"],
    });
  },
};

const volatilityPositioningMonitor: MacroSignalMonitor = {
  monitorKey: "volatility_positioning",
  category: "volatility_positioning",
  pillar: "positioning",
  evaluate(ctx) {
    const vix = rowVal(ctx.byId, "macro_us_vix_proxy");
    const vixRatio = positiveRatio(rowVal(ctx.byId, "macro_pos_vix_term_ratio"));
    const ma200 = rowVal(ctx.byId, "macro_pos_spy_ma200_dist");
    if (vix === null && vixRatio === null) return null;

    const vixThresh = ctx.harness.anomalyTrigger.vixThreshold;
    const ratioThresh = ctx.harness.anomalyTrigger.vixTermRatioThreshold;

    let severity: MacroSignalSeverity = "normal";
    if ((vix !== null && vix >= vixThresh) || (vixRatio !== null && vixRatio >= round(ratioThresh + 0.04, 12))) {
      severity = "critical";
    } else if ((vixRatio !== null && vixRatio >= ratioThresh) || (vix !== null && vix >= 22)) {
      severity = "alert";
    } else if (vixRatio !== null && vixRatio >= 0.96) {
      severity = "watch";
    }

    const signalId = "sig_vol_positioning";
    const transition = computeTransition(signalId, severity, ctx.previousSummary);

    return signalFacts({
      signalId,
      monitorKey: this.monitorKey,
      category: this.category,
      pillar: this.pillar,
      severity,
      active: severity !== "normal",
      transition,
      asOf: ctx.asOf,
      metrics: [
        { labelZh: "VIX", labelEn: "VIX", value: vix !== null ? String(vix) : "—", seriesId: "macro_us_vix_proxy" },
        { labelZh: "VIX/VIX3M", labelEn: "VIX/VIX3M", value: vixRatio !== null ? String(vixRatio) : "—", seriesId: "macro_pos_vix_term_ratio" },
        { labelZh: "SPY/200DMA", labelEn: "SPY/200DMA", value: ma200 !== null ? `${ma200 >= 0 ? "+" : ""}${ma200.toFixed(1)}%` : "—", seriesId: "macro_pos_spy_ma200_dist" },
      ],
      relatedSeriesIds: ["macro_us_vix_proxy", "macro_pos_vix_term_ratio", "macro_pos_spy_ma200_dist"],
    });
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
  const yieldCurveAnalysis = ctx.yieldCurveAnalysis ? curveFacts(ctx.yieldCurveAnalysis) : analyzeYieldCurve(ctx);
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

export { signalSummary as toMacroSignalSummary };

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
  const storedCurve = input.summary?.yieldCurveAnalysis
    ?? input.valuationPack?.discountAnchors.yieldCurveAnalysis
    ?? null;
  const existingCurve = storedCurve ? curveFacts(storedCurve) : null;
  const existingSignals = savedSignals(input.summary, existingCurve);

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
