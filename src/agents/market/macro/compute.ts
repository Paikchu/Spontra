import { sha256 } from "../../../lib/sha256.ts";
import {
  MACRO_CANONICAL_CLAIM_IDS,
  MACRO_PILLARS,
  type MacroAnomalySignal,
  type MacroHarnessConfig,
  type MacroLiquidityRegime,
  type MacroMaterialityDiff,
  type MacroRegime,
  type MacroSeriesRow,
  type MacroSignal,
  type MacroSnapshotSummary,
  type MacroStressShockSpec,
  type MacroValuationPack,
  type MacroYieldCurveAnalysis,
  type MacroYieldCurvePoint,
} from "./contract.ts";
import { evaluateMacroSignalMonitors, toMacroSignalSummary } from "./monitors.ts";
import type { ProviderPoint } from "./providers/types.ts";

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export type ComputedSeriesMetrics = {
  latestDate: string | null;
  latestValue: number | null;
  prevValue: number | null;
  deltaAbs: number | null;
  deltaPct: number | null;
  zScore3y: number | null;
  pctRank3y: number | null;
};

export function computeMacroPointMetrics(points: ProviderPoint[]): ComputedSeriesMetrics {
  if (!points.length) {
    return {
      latestDate: null,
      latestValue: null,
      prevValue: null,
      deltaAbs: null,
      deltaPct: null,
      zScore3y: null,
      pctRank3y: null,
    };
  }
  const latest = points[points.length - 1]!;
  const prev = points.length >= 2 ? points[points.length - 2]! : null;
  const deltaAbs = prev ? round(latest.value - prev.value, 6) : null;
  const deltaPct = prev && Math.abs(prev.value) > 1e-9
    ? round(((latest.value - prev.value) / Math.abs(prev.value)) * 100, 4)
    : null;

  const cutoffMs = Date.parse(latest.date) - 3 * 365 * 86_400_000;
  const window3y = points.filter(p => Date.parse(p.date) >= cutoffMs).map(p => p.value);
  const sample = window3y.length >= 6 ? window3y : points.map(p => p.value);

  let zScore3y: number | null = null;
  let pctRank3y: number | null = null;
  if (sample.length >= 3) {
    const mean = sample.reduce((acc, v) => acc + v, 0) / sample.length;
    const variance = sample.reduce((acc, v) => acc + (v - mean) ** 2, 0) / sample.length;
    const std = Math.sqrt(variance);
    zScore3y = std > 1e-9 ? round((latest.value - mean) / std, 3) : 0;
    const belowOrEqual = sample.filter(v => v <= latest.value).length;
    pctRank3y = round((belowOrEqual / sample.length) * 100, 1);
  }

  return {
    latestDate: latest.date,
    latestValue: latest.value,
    prevValue: prev?.value ?? null,
    deltaAbs,
    deltaPct,
    zScore3y,
    pctRank3y,
  };
}

function pointMapOf(points: ProviderPoint[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of points) m.set(p.date, p.value);
  return m;
}

function latestOnOrBefore(sortedPoints: ProviderPoint[], date: string): number | null {
  for (let i = sortedPoints.length - 1; i >= 0; i -= 1) {
    if (sortedPoints[i]!.date <= date) return sortedPoints[i]!.value;
  }
  return null;
}

function daysBetween(olderIso: string, newerIso: string): number {
  return Math.round((Date.parse(`${newerIso}T00:00:00Z`) - Date.parse(`${olderIso}T00:00:00Z`)) / 86_400_000);
}

function carryForwardLookup(sortedPoints: ProviderPoint[], targetDate: string, maxStaleDays: number): number | null {
  for (let i = sortedPoints.length - 1; i >= 0; i -= 1) {
    const pt = sortedPoints[i]!;
    if (pt.date <= targetDate) {
      return daysBetween(pt.date, targetDate) <= maxStaleDays ? pt.value : null;
    }
  }
  return null;
}

function lookbackDeltaDays(points: ProviderPoint[] | undefined, targetDays: number, maxAgeDays: number): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    const candidate = points[i]!;
    const gap = daysBetween(candidate.date, latest.date);
    if (gap < targetDays) continue;
    if (gap <= maxAgeDays) return round(latest.value - candidate.value, 4);
    return null;
  }
  return null;
}

export function synthesizeDerivedMacroSeries(pointsBySeriesId: Map<string, ProviderPoint[]>): Map<string, ProviderPoint[]> {
  const derived = new Map<string, ProviderPoint[]>();
  const ust30y = pointsBySeriesId.get("macro_us_ust_30y") ?? [];
  const ust10y = pointsBySeriesId.get("macro_us_ust_10y") ?? [];
  const ust2y = pointsBySeriesId.get("macro_us_ust_2y") ?? [];
  const ust3m = pointsBySeriesId.get("macro_us_ust_3m") ?? [];
  const hyOas = pointsBySeriesId.get("macro_us_hy_oas") ?? [];
  const real10y = pointsBySeriesId.get("macro_us_tips_10y_real") ?? [];
  const vix = pointsBySeriesId.get("macro_us_vix_proxy") ?? [];

  const map2y = pointMapOf(ust2y);
  const map3m = pointMapOf(ust3m);

  const slope10y2y: ProviderPoint[] = [];
  const slope10y3m: ProviderPoint[] = [];
  const slope30y2y: ProviderPoint[] = [];
  const slope2y3m: ProviderPoint[] = [];
  const impliedErpPts: ProviderPoint[] = [];

  for (const p10 of ust10y) {
    const v2 = map2y.get(p10.date);
    const s10y2y = typeof v2 === "number" ? round((p10.value - v2) * 100, 2) : null;
    if (s10y2y !== null) {
      slope10y2y.push({ date: p10.date, value: s10y2y });
    }
    const v3m = map3m.get(p10.date);
    const s10y3m = typeof v3m === "number" ? round((p10.value - v3m) * 100, 2) : null;
    if (s10y3m !== null) {
      slope10y3m.push({ date: p10.date, value: s10y3m });
    }
    const hy = latestOnOrBefore(hyOas, p10.date) ?? 360;
    const tips = latestOnOrBefore(real10y, p10.date) ?? 1.8;
    const vixVal = latestOnOrBefore(vix, p10.date) ?? 18;
    const erpPct = computeDeterministicErpPct({
      hyOasBps: hy,
      realRate10yPct: tips,
      vixLevel: vixVal,
      curveSlope10y2yBps: s10y2y,
      curveSlope10y3mBps: s10y3m,
    });
    impliedErpPts.push({ date: p10.date, value: erpPct });
  }

  for (const p30 of ust30y) {
    const v2 = map2y.get(p30.date);
    if (typeof v2 === "number") {
      slope30y2y.push({ date: p30.date, value: round((p30.value - v2) * 100, 2) });
    }
  }

  for (const p2 of ust2y) {
    const v3m = map3m.get(p2.date);
    if (typeof v3m === "number") {
      slope2y3m.push({ date: p2.date, value: round((p2.value - v3m) * 100, 2) });
    }
  }

  if (slope10y2y.length) derived.set("macro_us_curve_10y_2y", slope10y2y);
  if (slope10y3m.length) derived.set("macro_us_curve_10y_3m", slope10y3m);
  if (slope30y2y.length) derived.set("macro_us_curve_30y_2y", slope30y2y);
  if (slope2y3m.length) derived.set("macro_us_curve_2y_3m", slope2y3m);
  if (impliedErpPts.length) derived.set("macro_us_implied_erp", impliedErpPts);

  const unrate = pointsBySeriesId.get("macro_us_unemployment_rate") ?? [];
  if (unrate.length >= 4) {
    const avg3: Array<{ date: string; value: number }> = [];
    for (let i = 2; i < unrate.length; i += 1) {
      const m = (unrate[i]!.value + unrate[i - 1]!.value + unrate[i - 2]!.value) / 3;
      avg3.push({ date: unrate[i]!.date, value: m });
    }
    const sahmPts: ProviderPoint[] = [];
    for (let i = 0; i < avg3.length; i += 1) {
      const cur = avg3[i]!;
      const start = Math.max(0, i - 12);
      let minPrior = cur.value;
      for (let j = start; j <= i; j += 1) {
        if (avg3[j]!.value < minPrior) minPrior = avg3[j]!.value;
      }
      sahmPts.push({ date: cur.date, value: round(Math.max(0, cur.value - minPrior), 3) });
    }
    if (sahmPts.length) derived.set("macro_us_sahm_indicator", sahmPts);
  }

  const fedAssets = pointsBySeriesId.get("macro_policy_fed_assets") ?? [];
  const tga = pointsBySeriesId.get("macro_liq_tga_balance") ?? [];
  const rrp = pointsBySeriesId.get("macro_liq_on_rrp") ?? [];
  const sofr = pointsBySeriesId.get("macro_policy_sofr") ?? [];
  const iorb = pointsBySeriesId.get("macro_liq_iorb") ?? [];
  const stableMcap = pointsBySeriesId.get("macro_liq_stablecoin_mcap") ?? [];
  const copper = pointsBySeriesId.get("macro_cmd_copper") ?? [];
  const gold = pointsBySeriesId.get("macro_cmd_gold") ?? [];

  if (fedAssets.length && tga.length && rrp.length) {
    const netLiq: ProviderPoint[] = [];
    for (const pt of fedAssets) {
      const tgaVal = carryForwardLookup(tga, pt.date, 10);
      const rrpVal = carryForwardLookup(rrp, pt.date, 10);
      if (tgaVal !== null && rrpVal !== null) {
        netLiq.push({ date: pt.date, value: round(pt.value * 1000 - tgaVal - rrpVal, 3) });
      }
    }
    if (netLiq.length) derived.set("macro_liq_net_liquidity", netLiq);
  }

  if (tga.length && rrp.length) {
    const dates = [...new Set([...tga.map(p => p.date), ...rrp.map(p => p.date)])].sort();
    const drain: ProviderPoint[] = [];
    for (const date of dates) {
      const tgaVal = carryForwardLookup(tga, date, 7);
      const rrpVal = carryForwardLookup(rrp, date, 7);
      if (tgaVal !== null && rrpVal !== null) {
        drain.push({ date, value: round(tgaVal + rrpVal, 3) });
      }
    }
    if (drain.length) derived.set("macro_liq_tga_rrp_drain", drain);
  }

  if (sofr.length && iorb.length) {
    const spread: ProviderPoint[] = [];
    for (const pt of sofr) {
      const iorbVal = carryForwardLookup(iorb, pt.date, 7);
      if (iorbVal !== null) {
        spread.push({ date: pt.date, value: round((pt.value - iorbVal) * 100, 2) });
      }
    }
    if (spread.length) derived.set("macro_liq_sofr_iorb_spread", spread);
  }

  if (stableMcap.length >= 8) {
    const mint7d: ProviderPoint[] = [];
    for (let i = 1; i < stableMcap.length; i += 1) {
      const cur = stableMcap[i]!;
      let ref: ProviderPoint | null = null;
      for (let j = i - 1; j >= 0; j -= 1) {
        const gap = daysBetween(stableMcap[j]!.date, cur.date);
        if (gap >= 6 && gap <= 10) {
          ref = stableMcap[j]!;
          break;
        }
        if (gap > 10) break;
      }
      if (ref) {
        mint7d.push({ date: cur.date, value: round(cur.value - ref.value, 3) });
      }
    }
    if (mint7d.length) derived.set("macro_liq_stablecoin_mint_7d", mint7d);
  }

  if (copper.length && gold.length) {
    const goldMap = pointMapOf(gold);
    const cuAu: ProviderPoint[] = [];
    for (const pt of copper) {
      const g = goldMap.get(pt.date);
      if (typeof g === "number" && g > 0) {
        cuAu.push({ date: pt.date, value: round((pt.value / g) * 1000, 4) });
      }
    }
    if (cuAu.length) derived.set("macro_cmd_copper_gold_ratio", cuAu);
  }

  const ecbAssets = pointsBySeriesId.get("macro_liq_ecb_assets") ?? [];
  const bojAssets = pointsBySeriesId.get("macro_liq_boj_assets") ?? [];
  const eurusd = pointsBySeriesId.get("macro_fx_eurusd") ?? [];
  const usdjpy = pointsBySeriesId.get("macro_fx_usdjpy") ?? [];
  if (fedAssets.length && ecbAssets.length && bojAssets.length && eurusd.length && usdjpy.length) {
    const g3Usd: ProviderPoint[] = [];
    for (const pt of fedAssets) {
      const ecbT = carryForwardLookup(ecbAssets, pt.date, 21);
      const eurUsd = carryForwardLookup(eurusd, pt.date, 14);
      const bojT = carryForwardLookup(bojAssets, pt.date, 50);
      const usdJpy = carryForwardLookup(usdjpy, pt.date, 14);
      if (ecbT !== null && eurUsd !== null && bojT !== null && usdJpy !== null && usdJpy > 0) {
        g3Usd.push({ date: pt.date, value: round(pt.value + ecbT * eurUsd + bojT / usdJpy, 3) });
      }
    }
    if (g3Usd.length) derived.set("macro_liq_g3_cb_assets_usd", g3Usd);
  }

  const jp10y = pointsBySeriesId.get("macro_rates_jp_10y") ?? [];
  if (jp10y.length && ust10y.length) {
    const usJp: ProviderPoint[] = [];
    for (const pt of jp10y) {
      const usVal = carryForwardLookup(ust10y, pt.date, 35);
      if (usVal !== null) {
        usJp.push({ date: pt.date, value: round((usVal - pt.value) * 100, 1) });
      }
    }
    if (usJp.length) derived.set("macro_rates_us_jp_10y_spread", usJp);
  }

  const de10y = pointsBySeriesId.get("macro_rates_de_10y") ?? [];
  if (de10y.length && ust10y.length) {
    const usDe: ProviderPoint[] = [];
    for (const pt of de10y) {
      const usVal = carryForwardLookup(ust10y, pt.date, 35);
      if (usVal !== null) {
        usDe.push({ date: pt.date, value: round((usVal - pt.value) * 100, 1) });
      }
    }
    if (usDe.length) derived.set("macro_rates_us_de_10y_spread", usDe);
  }

  return derived;
}

export function computeDeterministicErpPct(params: {
  hyOasBps: number;
  realRate10yPct: number;
  vixLevel: number;
  curveSlope10y2yBps?: number | null;
  curveSlope10y3mBps?: number | null;
}): number {
  const baseErpPct = 4.6;
  const creditComponent = clamp(((params.hyOasBps - 380) / 100) * 0.28, -0.55, 2.2);
  const volComponent = clamp((params.vixLevel - 18) * 0.04, -0.25, 1.2);
  const realRateComponent = clamp((1.8 - params.realRate10yPct) * 0.15, -0.35, 0.35);

  const observedSlopes = [params.curveSlope10y2yBps, params.curveSlope10y3mBps]
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const minInversion = observedSlopes.length ? Math.min(...observedSlopes) : 0;
  const curveInversionComponent = minInversion < 0
    ? clamp((-minInversion / 100) * 0.45 + 0.12, 0.12, 0.45)
    : 0;

  return round(clamp(baseErpPct + creditComponent + volComponent + realRateComponent + curveInversionComponent, 3.6, 8.0), 3);
}

function rowVal(byId: Map<string, MacroSeriesRow>, seriesId: string): number | null {
  const row = byId.get(seriesId);
  return row && typeof row.latestValue === "number" && Number.isFinite(row.latestValue) ? row.latestValue : null;
}

function fiveDayDelta(points: ProviderPoint[] | undefined): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  const targetMs = Date.parse(latest.date) - 5 * 86_400_000;
  let ref = points[Math.max(0, points.length - 6)]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    if (Date.parse(points[i]!.date) <= targetMs) {
      ref = points[i]!;
      break;
    }
  }
  return round(latest.value - ref.value, 4);
}

export function evaluateMacroRegimeAndAnomalies(
  rows: MacroSeriesRow[],
  pointsBySeriesId: Map<string, ProviderPoint[]>,
  harness: MacroHarnessConfig,
  options?: {
    previousSummary?: MacroSnapshotSummary | null;
    asOf?: string;
  },
): {
  regime: MacroRegime;
  regimeConfidence: number;
  liquidityRegime: MacroLiquidityRegime;
  liquiditySummary: NonNullable<MacroSnapshotSummary["liquiditySummary"]>;
  pillarScores: MacroSnapshotSummary["pillarScores"];
  yieldCurveAnalysis: MacroYieldCurveAnalysis | null;
  signals: MacroSignal[];
  anomalies: MacroAnomalySignal[];
} {
  const byId = new Map(rows.map(r => [r.seriesId, r]));

  const resolvedAsOf = options?.asOf
    ?? rows.map(r => r.latestDate).filter((d): d is string => Boolean(d)).sort().at(-1)
    ?? new Date().toISOString().slice(0, 10);

  const { yieldCurveAnalysis, signals } = evaluateMacroSignalMonitors({
    asOf: resolvedAsOf,
    rows,
    byId,
    pointsBySeriesId,
    harness,
    previousSummary: options?.previousSummary ?? null,
  });

  const gdp = rowVal(byId, "macro_us_real_gdp_qoq") ?? 2.0;
  const unrate = rowVal(byId, "macro_us_unemployment_rate") ?? 4.1;
  const corePce = rowVal(byId, "macro_us_core_pce_yoy") ?? 2.6;
  const breakeven10y = rowVal(byId, "macro_us_breakeven_10y") ?? 2.3;
  const ust10y = rowVal(byId, "macro_us_ust_10y") ?? 4.25;
  const real10y = rowVal(byId, "macro_us_tips_10y_real") ?? 1.9;
  const slope10y2y = rowVal(byId, "macro_us_curve_10y_2y") ?? 15;
  const slope10y3m = rowVal(byId, "macro_us_curve_10y_3m");
  const hyOas = rowVal(byId, "macro_us_hy_oas") ?? 340;
  const nfci = rowVal(byId, "macro_us_nfci") ?? -0.35;
  const vix = rowVal(byId, "macro_us_vix_proxy") ?? 17;
  const dxy = rowVal(byId, "macro_fx_broad_usd") ?? 103;
  const effr = rowVal(byId, "macro_policy_effr") ?? 4.33;

  const netLiq = rowVal(byId, "macro_liq_net_liquidity");
  const netLiqDelta4w = lookbackDeltaDays(pointsBySeriesId.get("macro_liq_net_liquidity"), 28, 45);
  const drainTotal = rowVal(byId, "macro_liq_tga_rrp_drain");
  const drainDelta4w = lookbackDeltaDays(pointsBySeriesId.get("macro_liq_tga_rrp_drain"), 28, 45);
  const sofrIorbSpread = rowVal(byId, "macro_liq_sofr_iorb_spread");
  const stableMcap = rowVal(byId, "macro_liq_stablecoin_mcap");
  const stableMint7d = rowVal(byId, "macro_liq_stablecoin_mint_7d");
  const vixTermRatio = rowVal(byId, "macro_pos_vix_term_ratio");
  const sponsoredRepo = rowVal(byId, "macro_pos_ofr_sponsored_repo");
  const breadthRatio = rowVal(byId, "macro_pos_breadth_rsp_spy");
  const dHy5d = fiveDayDelta(pointsBySeriesId.get("macro_us_hy_oas"));

  const liquidityScore = clamp(
    Math.round(
      (netLiqDelta4w !== null ? netLiqDelta4w * 0.25 : 0)
      - (sofrIorbSpread !== null ? Math.max(0, sofrIorbSpread - 2) * 4 : 0)
      + (stableMint7d !== null ? clamp(stableMint7d * 3, -20, 20) : 0),
    ),
    -100,
    100,
  );
  const positioningScore = clamp(
    Math.round(
      (vixTermRatio !== null ? (1.0 - vixTermRatio) * 200 : 0)
      + (breadthRatio !== null ? (breadthRatio - 0.3) * 40 : 0)
      - Math.max(0, vix - 20) * 2,
    ),
    -100,
    100,
  );

  const curvePenalty = yieldCurveAnalysis?.status === "deeply_inverted"
    ? -42
    : yieldCurveAnalysis?.status === "inverted_broad"
      ? -34
      : yieldCurveAnalysis?.status === "inverted_partial" || yieldCurveAnalysis?.status === "bull_steepening_uninvert"
        ? -24
        : slope10y2y > 15 && (slope10y3m === null || slope10y3m > 15)
          ? 15
          : 0;

  const growthScore = clamp(Math.round((gdp - 1.8) * 28 - Math.max(0, unrate - 4.3) * 24), -100, 100);
  const inflationScore = clamp(Math.round((2.4 - corePce) * 35 + (2.35 - breakeven10y) * 25), -100, 100);
  const ratesScore = clamp(Math.round((2.0 - real10y) * 30 + curvePenalty), -100, 100);
  const creditScore = clamp(Math.round((380 - hyOas) * 0.25 - nfci * 45 - Math.max(0, vix - 20) * 2.5), -100, 100);
  const fxScore = clamp(Math.round((104 - dxy) * 4), -100, 100);
  const policyScore = clamp(Math.round((4.5 - effr) * 18 + (real10y > 2.1 ? -15 : 10)), -100, 100);

  const stanceOf = (score: number): "supportive" | "neutral" | "headwind" =>
    score >= 15 ? "supportive" : score <= -15 ? "headwind" : "neutral";

  const curveTagZh = yieldCurveAnalysis?.isInverted
    ? "（倒挂预警）"
    : yieldCurveAnalysis?.status === "bull_steepening_uninvert"
      ? "（牛陡解倒挂）"
      : "";
  const curveTagEn = yieldCurveAnalysis?.isInverted
    ? " (Inverted)"
    : yieldCurveAnalysis?.status === "bull_steepening_uninvert"
      ? " (Bull-Steepening Un-inversion)"
      : "";

  const pillarScores: MacroSnapshotSummary["pillarScores"] = {
    growth: {
      score: growthScore,
      stance: stanceOf(growthScore),
      headlineEn: `Real GDP ${gdp.toFixed(1)}%, Unemployment ${unrate.toFixed(1)}%`,
      headlineZh: `实际 GDP ${gdp.toFixed(1)}%，失业率 ${unrate.toFixed(1)}%`,
    },
    inflation: {
      score: inflationScore,
      stance: stanceOf(inflationScore),
      headlineEn: `Core PCE ${corePce.toFixed(2)}%, 10Y BE ${breakeven10y.toFixed(2)}%`,
      headlineZh: `核心 PCE ${corePce.toFixed(2)}%，10Y 盈亏平衡 ${breakeven10y.toFixed(2)}%`,
    },
    rates: {
      score: ratesScore,
      stance: stanceOf(ratesScore),
      headlineEn: `10Y UST ${ust10y.toFixed(2)}%, 10Y-2Y ${Math.round(slope10y2y)}bps${slope10y3m !== null ? `, 10Y-3M ${Math.round(slope10y3m)}bps` : ""}${curveTagEn}`,
      headlineZh: `10Y 美债 ${ust10y.toFixed(2)}%，10Y-2Y ${Math.round(slope10y2y)}bps${slope10y3m !== null ? `，10Y-3M ${Math.round(slope10y3m)}bps` : ""}${curveTagZh}`,
    },
    credit: {
      score: creditScore,
      stance: stanceOf(creditScore),
      headlineEn: `HY OAS ${Math.round(hyOas)}bps, NFCI ${nfci.toFixed(2)}`,
      headlineZh: `高收益利差 ${Math.round(hyOas)}bps，NFCI ${nfci.toFixed(2)}`,
    },
    fx_commodities: {
      score: fxScore,
      stance: stanceOf(fxScore),
      headlineEn: `USD proxy ${dxy.toFixed(1)}`,
      headlineZh: `美元指数代理 ${dxy.toFixed(1)}`,
    },
    policy: {
      score: policyScore,
      stance: stanceOf(policyScore),
      headlineEn: `EFFR ${effr.toFixed(2)}%, Real 10Y ${real10y.toFixed(2)}%`,
      headlineZh: `EFFR ${effr.toFixed(2)}%，10Y 实际利率 ${real10y.toFixed(2)}%`,
    },
    liquidity: {
      score: liquidityScore,
      stance: stanceOf(liquidityScore),
      headlineEn: `Net Liq ${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"}, SOFR-IORB ${sofrIorbSpread !== null ? `${sofrIorbSpread.toFixed(1)}bps` : "--"}`,
      headlineZh: `净流动性 ${netLiq !== null ? `$${(netLiq / 1000).toFixed(2)}T` : "--"}，SOFR-IORB ${sofrIorbSpread !== null ? `${sofrIorbSpread.toFixed(1)}bps` : "--"}`,
    },
    positioning: {
      score: positioningScore,
      stance: stanceOf(positioningScore),
      headlineEn: `VIX/VIX3M ${vixTermRatio !== null ? vixTermRatio.toFixed(2) : "--"}, FICC Repo ${sponsoredRepo !== null ? `$${Math.round(sponsoredRepo)}B` : "--"}`,
      headlineZh: `VIX/VIX3M ${vixTermRatio !== null ? vixTermRatio.toFixed(2) : "--"}，FICC 回购 ${sponsoredRepo !== null ? `$${Math.round(sponsoredRepo)}B` : "--"}`,
    },
  };

  let liquidityRegime: MacroLiquidityRegime = "neutral_mixed";
  const liquidityObserved = [netLiq, drainTotal, sofrIorbSpread, vixTermRatio].filter(v => v !== null).length;
  if (liquidityObserved === 0) {
    liquidityRegime = "unavailable";
  } else if (
    (sofrIorbSpread !== null && sofrIorbSpread >= 10)
    || (vixTermRatio !== null && vixTermRatio >= 1.05)
    || (dHy5d !== null && dHy5d >= 40)
  ) {
    liquidityRegime = "deleveraging_stress";
  } else if (
    (netLiqDelta4w !== null && netLiqDelta4w <= -50)
    || (drainDelta4w !== null && drainDelta4w >= 50)
    || (sofrIorbSpread !== null && sofrIorbSpread >= 5)
    || (vixTermRatio !== null && vixTermRatio >= 0.98)
  ) {
    liquidityRegime = "tightening_fragile";
  } else if (
    ((netLiqDelta4w !== null && netLiqDelta4w >= 50) || (drainDelta4w !== null && drainDelta4w <= -50))
    && vix < 20
  ) {
    liquidityRegime = "risk_on_easing";
  }

  const liquiditySummary: NonNullable<MacroSnapshotSummary["liquiditySummary"]> = {
    netLiquidityUsdBn: netLiq,
    netLiquidityDelta4wBn: netLiqDelta4w,
    tgaPlusRrpDrainUsdBn: drainTotal,
    sofrIorbSpreadBps: sofrIorbSpread,
    vixTermRatio,
    stablecoinMcapUsdBn: stableMcap,
    stablecoinMint7dUsdBn: stableMint7d,
  };

  let regime: MacroRegime = "neutral_transition";
  let regimeConfidence = 0.62;
  if (gdp >= 1.8 && corePce <= 2.9 && hyOas <= 400) {
    regime = "goldilocks";
    regimeConfidence = clamp(0.68 + (3.0 - corePce) * 0.12, 0.55, 0.88);
  } else if (gdp >= 2.2 && corePce > 2.9 && breakeven10y >= 2.4) {
    regime = "reflation";
    regimeConfidence = clamp(0.65 + (corePce - 2.8) * 0.1, 0.55, 0.86);
  } else if (gdp < 1.3 && (corePce >= 3.0 || breakeven10y >= 2.55)) {
    regime = "stagflation";
    regimeConfidence = clamp(0.64 + (corePce - 2.9) * 0.12, 0.55, 0.85);
  } else if (gdp < 1.0 || unrate >= 4.7 || hyOas >= 520) {
    regime = "recession_risk";
    regimeConfidence = clamp(0.66 + Math.max(0, hyOas - 480) / 400, 0.55, 0.9);
  }

  const anomalies: MacroAnomalySignal[] = [];
  if (harness.anomalyTrigger.enabled) {
    const d10y = fiveDayDelta(pointsBySeriesId.get("macro_us_ust_10y"));
    if (d10y !== null && Math.abs(d10y) * 100 >= harness.anomalyTrigger.ust10y5dChangeBpsThreshold) {
      anomalies.push({
        seriesId: "macro_us_ust_10y",
        pillar: "rates",
        reason: `10Y Treasury moved ${round(d10y * 100, 1)} bps over 5d`,
        severity: "trigger",
        value: ust10y,
        threshold: harness.anomalyTrigger.ust10y5dChangeBpsThreshold,
        deltaAbs: round(d10y * 100, 1),
        zScore3y: byId.get("macro_us_ust_10y")?.zScore3y ?? null,
      });
    }

    if (dHy5d !== null && Math.abs(dHy5d) >= harness.anomalyTrigger.hyOas5dChangeBpsThreshold) {
      anomalies.push({
        seriesId: "macro_us_hy_oas",
        pillar: "credit",
        reason: `HY OAS shifted ${round(dHy5d, 1)} bps over 5d`,
        severity: "trigger",
        value: hyOas,
        threshold: harness.anomalyTrigger.hyOas5dChangeBpsThreshold,
        deltaAbs: round(dHy5d, 1),
        zScore3y: byId.get("macro_us_hy_oas")?.zScore3y ?? null,
      });
    }

    if (vix >= harness.anomalyTrigger.vixThreshold) {
      anomalies.push({
        seriesId: "macro_us_vix_proxy",
        pillar: "credit",
        reason: `Implied equity volatility reached ${vix.toFixed(1)}`,
        severity: "trigger",
        value: vix,
        threshold: harness.anomalyTrigger.vixThreshold,
        deltaAbs: byId.get("macro_us_vix_proxy")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_us_vix_proxy")?.zScore3y ?? null,
      });
    }

    if (netLiq !== null && netLiqDelta4w !== null && Math.abs(netLiqDelta4w) >= harness.anomalyTrigger.netLiquidity4wChangeBnThreshold) {
      anomalies.push({
        seriesId: "macro_liq_net_liquidity",
        pillar: "liquidity",
        reason: `Fed Net Liquidity shifted ${round(netLiqDelta4w, 1)} USD Bn over 4w`,
        severity: "trigger",
        value: netLiq,
        threshold: harness.anomalyTrigger.netLiquidity4wChangeBnThreshold,
        deltaAbs: round(netLiqDelta4w, 1),
        zScore3y: byId.get("macro_liq_net_liquidity")?.zScore3y ?? null,
      });
    }

    if (sofrIorbSpread !== null && sofrIorbSpread >= harness.anomalyTrigger.sofrIorbSpreadBpsThreshold) {
      anomalies.push({
        seriesId: "macro_liq_sofr_iorb_spread",
        pillar: "liquidity",
        reason: `SOFR-IORB funding spread widened to ${sofrIorbSpread.toFixed(1)} bps`,
        severity: "trigger",
        value: sofrIorbSpread,
        threshold: harness.anomalyTrigger.sofrIorbSpreadBpsThreshold,
        deltaAbs: byId.get("macro_liq_sofr_iorb_spread")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_liq_sofr_iorb_spread")?.zScore3y ?? null,
      });
    }

    if (vixTermRatio !== null && vixTermRatio >= harness.anomalyTrigger.vixTermRatioThreshold) {
      anomalies.push({
        seriesId: "macro_pos_vix_term_ratio",
        pillar: "positioning",
        reason: `VIX/VIX3M term structure inverted to ${vixTermRatio.toFixed(3)}`,
        severity: "trigger",
        value: vixTermRatio,
        threshold: harness.anomalyTrigger.vixTermRatioThreshold,
        deltaAbs: byId.get("macro_pos_vix_term_ratio")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_pos_vix_term_ratio")?.zScore3y ?? null,
      });
    }

    const slope10y2yActual = rowVal(byId, "macro_us_curve_10y_2y");
    if (slope10y2yActual !== null && slope10y2yActual < harness.anomalyTrigger.curve10y2yInversionBpsThreshold) {
      anomalies.push({
        seriesId: "macro_us_curve_10y_2y",
        pillar: "rates",
        reason: `US Treasury 10Y-2Y curve inverted at ${round(slope10y2yActual, 1)} bps`,
        severity: "trigger",
        value: slope10y2yActual,
        threshold: harness.anomalyTrigger.curve10y2yInversionBpsThreshold,
        deltaAbs: byId.get("macro_us_curve_10y_2y")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_us_curve_10y_2y")?.zScore3y ?? null,
      });
    }

    if (slope10y3m !== null && slope10y3m < harness.anomalyTrigger.curve10y3mInversionBpsThreshold) {
      anomalies.push({
        seriesId: "macro_us_curve_10y_3m",
        pillar: "rates",
        reason: `US Treasury 10Y-3M curve inverted at ${round(slope10y3m, 1)} bps`,
        severity: "trigger",
        value: slope10y3m,
        threshold: harness.anomalyTrigger.curve10y3mInversionBpsThreshold,
        deltaAbs: byId.get("macro_us_curve_10y_3m")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_us_curve_10y_3m")?.zScore3y ?? null,
      });
    }

    if (yieldCurveAnalysis?.status === "bull_steepening_uninvert") {
      anomalies.push({
        seriesId: "macro_us_curve_10y_2y",
        pillar: "rates",
        reason: `Yield curve un-inverted via bull steepening (10Y-2Y ${round(slope10y2yActual ?? 0, 1)} bps)`,
        severity: "trigger",
        value: slope10y2yActual ?? 0,
        threshold: 0,
        deltaAbs: byId.get("macro_us_curve_10y_2y")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_us_curve_10y_2y")?.zScore3y ?? null,
      });
    }

    const sahmVal = rowVal(byId, "macro_us_sahm_indicator");
    if (sahmVal !== null && sahmVal >= harness.anomalyTrigger.sahmRuleThresholdPp) {
      anomalies.push({
        seriesId: "macro_us_sahm_indicator",
        pillar: "growth",
        reason: `Sahm Rule indicator reached ${sahmVal.toFixed(2)}pp (>= ${harness.anomalyTrigger.sahmRuleThresholdPp.toFixed(2)}pp)`,
        severity: "trigger",
        value: sahmVal,
        threshold: harness.anomalyTrigger.sahmRuleThresholdPp,
        deltaAbs: byId.get("macro_us_sahm_indicator")?.deltaAbs ?? null,
        zScore3y: byId.get("macro_us_sahm_indicator")?.zScore3y ?? null,
      });
    }

    for (const row of rows) {
      if (row.zScore3y !== null && Math.abs(row.zScore3y) >= harness.anomalyTrigger.zScoreThreshold) {
        if (anomalies.some(a => a.seriesId === row.seriesId)) continue;
        anomalies.push({
          seriesId: row.seriesId,
          pillar: row.pillar,
          reason: `3Y z-score extreme (${row.zScore3y.toFixed(2)}σ)`,
          severity: "watch",
          value: row.latestValue ?? 0,
          threshold: harness.anomalyTrigger.zScoreThreshold,
          deltaAbs: row.deltaAbs,
          zScore3y: row.zScore3y,
        });
      }
    }
  }

  return {
    regime,
    regimeConfidence: round(regimeConfidence, 2),
    liquidityRegime,
    liquiditySummary,
    pillarScores,
    yieldCurveAnalysis,
    signals,
    anomalies,
  };
}

export const YIELD_CURVE_INVERSION_RECESSION_SHOCK: MacroStressShockSpec = {
  id: "yield_curve_inversion_recession",
  labelEn: "Yield Curve Inversion Recession (-85bps Rf / +160bps ERP)",
  labelZh: "收益率倒挂衰退传导 (-85bps Rf / +160bps ERP)",
  rfDeltaBps: -85,
  erpDeltaBps: 160,
  hyOasDeltaBps: 260,
  growthDeltaBps: -90,
};

export async function buildMacroValuationPack(params: {
  snapshotId: string;
  asOf: string;
  ledgerHash: string;
  regime: MacroRegime;
  regimeConfidence: number;
  rows: MacroSeriesRow[];
  harness: MacroHarnessConfig;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  signals?: MacroSignal[];
  previousPack?: MacroValuationPack | null;
  sourceReportId?: string | null;
  sourceVersion?: string | null;
}): Promise<{ pack: MacroValuationPack; materialityDiff: MacroMaterialityDiff }> {
  const byId = new Map(params.rows.map(r => [r.seriesId, r]));

  const pctToDecimal = (v: number | null): number | null =>
    v !== null && Number.isFinite(v) ? round(v / 100, 5) : null;

  const ust3m = rowVal(byId, "macro_us_ust_3m");
  const ust6m = rowVal(byId, "macro_us_ust_6m");
  const ust1y = rowVal(byId, "macro_us_ust_1y");
  const ust2y = rowVal(byId, "macro_us_ust_2y");
  const ust5y = rowVal(byId, "macro_us_ust_5y");
  const ust10y = rowVal(byId, "macro_us_ust_10y");
  const ust20y = rowVal(byId, "macro_us_ust_20y");
  const ust30y = rowVal(byId, "macro_us_ust_30y");

  const yieldCurve: MacroYieldCurvePoint[] = [];
  for (const [tenor, label, yieldPct] of [
    ["3m", "3M", ust3m],
    ["6m", "6M", ust6m],
    ["1y", "1Y", ust1y],
    ["2y", "2Y", ust2y],
    ["5y", "5Y", ust5y],
    ["10y", "10Y", ust10y],
    ["20y", "20Y", ust20y],
    ["30y", "30Y", ust30y],
  ] as const) {
    if (typeof yieldPct === "number" && Number.isFinite(yieldPct)) {
      yieldCurve.push({
        tenor,
        label,
        yieldPct: round(yieldPct, 3),
        decimal: round(yieldPct / 100, 5),
      });
    }
  }

  const riskFree10y = pctToDecimal(ust10y);
  const realRate10y = pctToDecimal(rowVal(byId, "macro_us_tips_10y_real"));
  const breakeven10y = pctToDecimal(rowVal(byId, "macro_us_breakeven_10y"));
  const inflation5y5y = pctToDecimal(rowVal(byId, "macro_us_inflation_5y5y"));
  const curveSlope10y2yBps = rowVal(byId, "macro_us_curve_10y_2y");
  const curveSlope10y3mBps = rowVal(byId, "macro_us_curve_10y_3m");
  const curveSlope30y2yBps = rowVal(byId, "macro_us_curve_30y_2y");
  const curveSlope2y3mBps = rowVal(byId, "macro_us_curve_2y_3m");

  const igOasBps = rowVal(byId, "macro_us_ig_oas");
  const bbbOasBps = rowVal(byId, "macro_us_bbb_oas");
  const hyOasBps = rowVal(byId, "macro_us_hy_oas");
  const effrPct = rowVal(byId, "macro_policy_effr");
  const policyRateBps = effrPct !== null ? Math.round(effrPct * 100) : null;

  const derivedErpPct = rowVal(byId, "macro_us_implied_erp");
  const override = params.harness.valuationOverrides.researchedErp;
  let impliedErp = derivedErpPct !== null ? round(derivedErpPct / 100, 5) : 0.0465;
  let erpSource: MacroValuationPack["discountAnchors"]["erpSource"] =
    derivedErpPct !== null ? "deterministic_macro" : "fallback";

  if (override && Number.isFinite(override.value)) {
    const ageDays = (Date.now() - Date.parse(override.asOf)) / 86_400_000;
    if (!Number.isFinite(ageDays) || ageDays <= 35) {
      impliedErp = round(override.value, 5);
      erpSource = "researched_override";
    }
  }

  const creditSpreadBps = bbbOasBps ?? igOasBps;
  const effectiveCostOfDebtAnchor = riskFree10y !== null
    ? round(riskFree10y + (creditSpreadBps ?? 160) / 10_000, 5)
    : null;

  const hyRow = byId.get("macro_us_hy_oas");
  const hyDelta = hyRow?.deltaAbs ?? 0;
  const waccSpreadSignal: MacroValuationPack["discountAnchors"]["waccSpreadSignal"] =
    (hyOasBps !== null && hyOasBps >= 440) || hyDelta >= 25
      ? "widening"
      : (hyOasBps !== null && hyOasBps <= 320) || hyDelta <= -20
        ? "tightening"
        : "neutral";

  const potGdpPct = rowVal(byId, "macro_us_potential_real_gdp_yoy");
  const realGdpPct = rowVal(byId, "macro_us_real_gdp_qoq");
  const longRunRealGdp = round(
    potGdpPct !== null && realGdpPct !== null
      ? clamp((potGdpPct * 0.7 + clamp(realGdpPct, 0.5, 3.5) * 0.3) / 100, 0.01, 0.032)
      : potGdpPct !== null
        ? clamp(potGdpPct / 100, 0.01, 0.032)
        : 0.02,
    4,
  );
  const infBlendPct = inflation5y5y !== null && breakeven10y !== null
    ? inflation5y5y * 0.6 + breakeven10y * 0.4
    : (inflation5y5y ?? breakeven10y ?? 0.024);
  const longRunInflation = round(clamp(infBlendPct, 0.015, 0.038), 4);
  const longRunNominalGrowth = round(clamp(longRunRealGdp + longRunInflation, 0.028, 0.062), 4);
  const terminalGrowthCeiling = round(clamp(longRunNominalGrowth + 0.005, 0.035, 0.068), 4);

  const growthScore = byId.get("macro_us_real_gdp_qoq")?.zScore3y ?? 0;
  const corporateProfitShareRegime: MacroValuationPack["growthAnchors"]["corporateProfitShareRegime"] =
    params.regime === "goldilocks" || growthScore > 0.4
      ? "expanding"
      : params.regime === "stagflation" || params.regime === "recession_risk"
        ? "compressing"
        : "stable";

  const isCurveInverted = Boolean(params.yieldCurveAnalysis?.isInverted);
  const isUninverting = params.yieldCurveAnalysis?.status === "bull_steepening_uninvert";
  const downsideElevated = params.regime === "recession_risk" || params.regime === "stagflation" || isCurveInverted || isUninverting;
  const downsideProb = downsideElevated ? 0.3 : 0.25;
  const upsideProb = downsideElevated ? 0.2 : (params.regime === "goldilocks" ? 0.3 : 0.25);
  const baseProb = round(1 - upsideProb - downsideProb, 2);

  const scenarioBridge: MacroValuationPack["scenarioBridge"] = {
    upside: {
      id: "upside",
      labelEn: "Disinflationary Soft Landing",
      labelZh: "温和去通胀软着陆",
      probability: upsideProb,
      rfDeltaBps: -45,
      erpDeltaBps: -35,
      growthDeltaBps: 30,
      waccShiftBps: -80,
      summaryEn: "Long-end yields ease 45bps on anchored inflation expectations while credit spreads compress.",
      summaryZh: "通胀预期稳住带动长端利率下行 45bps、风险溢价温和收敛 35bps，估值中枢抬升。",
    },
    base: {
      id: "base",
      labelEn: "Anchored Macro Baseline",
      labelZh: "宏观基准定锚情景",
      probability: baseProb,
      rfDeltaBps: 0,
      erpDeltaBps: 0,
      growthDeltaBps: 0,
      waccShiftBps: 0,
      summaryEn: "DCF discount rate and terminal growth ceiling anchor directly to live Treasury and breakeven curves.",
      summaryZh: "折现率无风险利率与永续增长上限直接锚定当前美债与长期通胀定价。",
    },
    downside: {
      id: "downside",
      labelEn: isCurveInverted || isUninverting ? "Curve Inversion / Growth Slowdown" : "Credit Tightening / Stagflation",
      labelZh: isCurveInverted || isUninverting ? "收益率倒挂传导 / 信用收缩" : "信用收紧或二次通胀压力",
      probability: downsideProb,
      rfDeltaBps: params.regime === "recession_risk" || isCurveInverted || isUninverting ? -70 : 75,
      erpDeltaBps: isCurveInverted || isUninverting ? 140 : 120,
      growthDeltaBps: isCurveInverted || isUninverting ? -80 : -60,
      waccShiftBps: params.regime === "recession_risk" || isCurveInverted || isUninverting ? 70 : 195,
      summaryEn: isCurveInverted || isUninverting
        ? "Yield curve inversion tightens credit creation; ERP widens +140bps and growth slows -80bps, outweighing -70bps lower risk-free rate."
        : "Equity risk premium widens +120bps and nominal growth cools -60bps under tighter credit.",
      summaryZh: isCurveInverted || isUninverting
        ? "收益率曲线倒挂向信贷与盈利传导：尽管长端无风险利率回落 70bps，但股权风险溢价跳升 +140bps 且名义增长下修 -80bps，周期与高杠杆公司估值承压。"
        : "金融条件收紧推升股权风险溢价 +120bps，名义增长承压 -60bps，压缩高久期估值。",
    },
  };

  const stressShocks: MacroStressShockSpec[] = [
    {
      id: "rates_higher_for_longer",
      labelEn: "Higher-for-Longer (+75bps Rf)",
      labelZh: "高利率持续 (+75bps Rf)",
      rfDeltaBps: 75,
      erpDeltaBps: 25,
      hyOasDeltaBps: 50,
      growthDeltaBps: 0,
    },
    {
      id: "credit_crunch_risk_off",
      labelEn: "Credit Risk-Off (+150bps ERP)",
      labelZh: "信用风险偏好骤降 (+150bps ERP)",
      rfDeltaBps: -50,
      erpDeltaBps: 150,
      hyOasDeltaBps: 225,
      growthDeltaBps: -70,
    },
    {
      id: "stagflation_double_squeeze",
      labelEn: "Stagflation Double Squeeze",
      labelZh: "滞胀双杀 (+100bps Rf / +100bps ERP)",
      rfDeltaBps: 100,
      erpDeltaBps: 100,
      hyOasDeltaBps: 175,
      growthDeltaBps: -50,
    },
    YIELD_CURVE_INVERSION_RECESSION_SHOCK,
  ];

  const activeSignals = (params.signals ?? [])
    .filter(s => s.active || s.severity !== "normal")
    .map(toMacroSignalSummary);

  const candidateHashInput = JSON.stringify({
    rf10y: riskFree10y !== null ? Math.round(riskFree10y * 2000) : null, // 5bps bucket
    erp: Math.round(impliedErp * 2000),
    hy: hyOasBps !== null ? Math.round(hyOasBps / 25) * 25 : null,
    ng: Math.round(longRunNominalGrowth * 2000),
    regime: params.regime,
    curveStatus: params.yieldCurveAnalysis?.status ?? null,
    curve10y2y: curveSlope10y2yBps !== null ? Math.round(curveSlope10y2yBps / 15) * 15 : null,
  });
  const candidateMaterialHash = (await sha256(candidateHashInput)).slice(0, 24);

  const candidatePack: MacroValuationPack = {
    schemaVersion: "macro-valuation-pack.v1",
    snapshotId: params.snapshotId,
    asOf: params.asOf,
    regime: params.regime,
    regimeConfidence: params.regimeConfidence,
    materialAnchorHash: candidateMaterialHash,
    discountAnchors: {
      riskFree10y,
      realRate10y,
      breakeven10y,
      inflation5y5y,
      curveSlope10y2yBps,
      curveSlope10y3mBps,
      curveSlope30y2yBps,
      curveSlope2y3mBps,
      impliedErp,
      erpSource,
      igOasBps,
      bbbOasBps,
      hyOasBps,
      policyRateBps,
      effectiveCostOfDebtAnchor,
      waccSpreadSignal,
      yieldCurve,
      yieldCurveAnalysis: params.yieldCurveAnalysis ?? null,
    },
    growthAnchors: {
      longRunRealGdp,
      longRunInflation,
      longRunNominalGrowth,
      terminalGrowthCeiling,
      corporateProfitShareRegime,
    },
    scenarioBridge,
    stressShocks,
    activeSignals,
    provenance: {
      claimIds: [...MACRO_CANONICAL_CLAIM_IDS],
      ledgerHash: params.ledgerHash,
      sourceReportId: params.sourceReportId ?? null,
      sourceVersion: params.sourceVersion ?? null,
    },
  };

  const materialityDiff = computeMacroMaterialityDiff(
    params.previousPack ?? null,
    candidatePack,
    params.harness.materialityGate,
  );

  // Conservative gate: preserve previous materialAnchorHash when macro drift is non-material
  if (params.previousPack && params.harness.materialityGate.enabled && !materialityDiff.isMaterial) {
    candidatePack.materialAnchorHash = params.previousPack.materialAnchorHash;
  }

  return { pack: candidatePack, materialityDiff };
}

export function computeMacroMaterialityDiff(
  previous: MacroValuationPack | null,
  next: MacroValuationPack,
  gate: MacroHarnessConfig["materialityGate"],
): MacroMaterialityDiff {
  if (!previous) {
    return {
      isMaterial: true,
      reasons: ["initial_macro_anchor"],
      rf10yDeltaBps: null,
      erpDeltaBps: null,
      hyOasDeltaBps: null,
      nominalGrowthDeltaBps: null,
      curveSlope10y2yDeltaBps: null,
      curveInversionFlipped: false,
      regimeFlipped: false,
      invalidateClaimIds: [...gate.invalidateClaimIds],
    };
  }

  const rf10yDeltaBps =
    previous.discountAnchors.riskFree10y !== null && next.discountAnchors.riskFree10y !== null
      ? Math.round((next.discountAnchors.riskFree10y - previous.discountAnchors.riskFree10y) * 10_000)
      : null;
  const erpDeltaBps = Math.round((next.discountAnchors.impliedErp - previous.discountAnchors.impliedErp) * 10_000);
  const hyOasDeltaBps =
    previous.discountAnchors.hyOasBps !== null && next.discountAnchors.hyOasBps !== null
      ? Math.round(next.discountAnchors.hyOasBps - previous.discountAnchors.hyOasBps)
      : null;
  const nominalGrowthDeltaBps = Math.round(
    (next.growthAnchors.longRunNominalGrowth - previous.growthAnchors.longRunNominalGrowth) * 10_000,
  );
  const curveSlope10y2yDeltaBps =
    previous.discountAnchors.curveSlope10y2yBps !== null && next.discountAnchors.curveSlope10y2yBps !== null
      ? Math.round(next.discountAnchors.curveSlope10y2yBps - previous.discountAnchors.curveSlope10y2yBps)
      : null;
  const prevInverted = previous.discountAnchors.yieldCurveAnalysis?.isInverted
    ?? ((previous.discountAnchors.curveSlope10y2yBps !== null && previous.discountAnchors.curveSlope10y2yBps < 0)
      || (previous.discountAnchors.curveSlope10y3mBps !== null && previous.discountAnchors.curveSlope10y3mBps < 0));
  const nextInverted = next.discountAnchors.yieldCurveAnalysis?.isInverted
    ?? ((next.discountAnchors.curveSlope10y2yBps !== null && next.discountAnchors.curveSlope10y2yBps < 0)
      || (next.discountAnchors.curveSlope10y3mBps !== null && next.discountAnchors.curveSlope10y3mBps < 0));
  const curveInversionFlipped = prevInverted !== nextInverted;
  const regimeFlipped = previous.regime !== next.regime;

  const reasons: string[] = [];
  if (rf10yDeltaBps !== null && Math.abs(rf10yDeltaBps) >= gate.riskFree10yBps) {
    reasons.push(`riskFree10y moved ${rf10yDeltaBps}bps (>= ${gate.riskFree10yBps}bps)`);
  }
  if (Math.abs(erpDeltaBps) >= gate.impliedErpBps) {
    reasons.push(`impliedErp moved ${erpDeltaBps}bps (>= ${gate.impliedErpBps}bps)`);
  }
  if (hyOasDeltaBps !== null && Math.abs(hyOasDeltaBps) >= gate.hyOasBps) {
    reasons.push(`hyOas moved ${hyOasDeltaBps}bps (>= ${gate.hyOasBps}bps)`);
  }
  if (Math.abs(nominalGrowthDeltaBps) >= gate.longRunNominalGrowthBps) {
    reasons.push(`longRunNominalGrowth moved ${nominalGrowthDeltaBps}bps (>= ${gate.longRunNominalGrowthBps}bps)`);
  }
  if (curveSlope10y2yDeltaBps !== null && Math.abs(curveSlope10y2yDeltaBps) >= gate.curveSlopeBps) {
    reasons.push(`curveSlope10y2y moved ${curveSlope10y2yDeltaBps}bps (>= ${gate.curveSlopeBps}bps)`);
  }
  if (gate.invalidateOnCurveInversionFlip && curveInversionFlipped) {
    reasons.push(`yield curve inversion state flipped (${prevInverted ? "inverted" : "normal"} -> ${nextInverted ? "inverted" : "normal"})`);
  }
  if (gate.invalidateOnRegimeFlip && regimeFlipped) {
    reasons.push(`macro regime shifted (${previous.regime} -> ${next.regime})`);
  }

  const isMaterial = !gate.enabled || reasons.length > 0;
  return {
    isMaterial,
    reasons,
    rf10yDeltaBps,
    erpDeltaBps,
    hyOasDeltaBps,
    nominalGrowthDeltaBps,
    curveSlope10y2yDeltaBps,
    curveInversionFlipped,
    regimeFlipped,
    invalidateClaimIds: isMaterial ? [...gate.invalidateClaimIds] : [],
  };
}

export function buildMacroSnapshotHighlights(rows: MacroSeriesRow[]): MacroSnapshotSummary["highlights"] {
  const priorityIds = new Set([
    "macro_us_ust_10y",
    "macro_us_ust_2y",
    "macro_us_tips_10y_real",
    "macro_us_curve_10y_2y",
    "macro_us_curve_10y_3m",
    "macro_us_curve_30y_2y",
    "macro_us_curve_2y_3m",
    "macro_us_sahm_indicator",
    "macro_us_core_pce_yoy",
    "macro_us_breakeven_10y",
    "macro_us_hy_oas",
    "macro_us_implied_erp",
    "macro_us_real_gdp_qoq",
    "macro_us_unemployment_rate",
    "macro_policy_effr",
    "macro_fx_broad_usd",
    "macro_liq_net_liquidity",
    "macro_liq_sofr_iorb_spread",
    "macro_pos_vix_term_ratio",
    "macro_pos_ofr_sponsored_repo",
  ]);
  const selected = rows.filter(r => priorityIds.has(r.seriesId) || MACRO_PILLARS.includes(r.pillar));
  const ordered = selected.sort((a, b) => Number(priorityIds.has(b.seriesId)) - Number(priorityIds.has(a.seriesId)));
  return ordered.slice(0, 20).map(r => ({
    seriesId: r.seriesId,
    pillar: r.pillar,
    titleEn: r.titleEn,
    titleZh: r.titleZh,
    unit: r.unit,
    latestDate: r.latestDate,
    latestValue: r.latestValue,
    deltaAbs: r.deltaAbs,
    zScore3y: r.zScore3y,
  }));
}
