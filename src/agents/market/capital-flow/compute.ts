import type {
  CapitalFlowHarnessConfig,
  CapitalFlowRegimeStatus,
  CapitalFlowSeriesLatest,
} from "./contract.ts";
import type { ObservedPointInput } from "./providers/types.ts";

export type ComputedPoint = ObservedPointInput & {
  status: "observed";
  delta1w: number | null;
  delta4w: number | null;
  delta13w: number | null;
  pctRank3y: number | null;
  zscore1y: number | null;
};

function addDays(isoDate: string, days: number): string {
  const ts = Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000;
  return new Date(ts).toISOString().slice(0, 10);
}

function daysBetween(olderIso: string, newerIso: string): number {
  return Math.round((Date.parse(`${newerIso}T00:00:00Z`) - Date.parse(`${olderIso}T00:00:00Z`)) / 86_400_000);
}

function findLookbackValue(points: ObservedPointInput[], idx: number, targetDays: number, maxAgeDays: number): number | null {
  const current = points[idx]!;
  const targetDate = addDays(current.obsDate, -targetDays);
  for (let j = idx - 1; j >= 0; j--) {
    const candidate = points[j]!;
    if (candidate.obsDate <= targetDate) {
      if (daysBetween(candidate.obsDate, current.obsDate) <= maxAgeDays) {
        return candidate.value;
      }
      return null;
    }
  }
  return null;
}

export function computePointMetrics(points: ObservedPointInput[]): ComputedPoint[] {
  const sorted = [...points].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  return sorted.map((pt, idx) => {
    const prev1w = findLookbackValue(sorted, idx, 7, 14);
    const prev4w = findLookbackValue(sorted, idx, 28, 45);
    const prev13w = findLookbackValue(sorted, idx, 91, 130);

    const cutoff3y = addDays(pt.obsDate, -1095);
    const window3y = sorted.slice(0, idx + 1).filter((p) => p.obsDate >= cutoff3y).map((p) => p.value);
    let pctRank3y: number | null = null;
    if (window3y.length >= 4) {
      const belowOrEqual = window3y.filter((v) => v <= pt.value).length;
      pctRank3y = Number((((belowOrEqual - 1) / Math.max(1, window3y.length - 1)) * 100).toFixed(2));
    }

    const cutoff1y = addDays(pt.obsDate, -365);
    const window1y = sorted.slice(0, idx + 1).filter((p) => p.obsDate >= cutoff1y).map((p) => p.value);
    let zscore1y: number | null = null;
    if (window1y.length >= 5) {
      const mean = window1y.reduce((s, v) => s + v, 0) / window1y.length;
      const variance = window1y.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, window1y.length - 1);
      const sd = Math.sqrt(variance);
      zscore1y = sd > 1e-9 ? Number(((pt.value - mean) / sd).toFixed(3)) : 0;
    }

    return {
      ...pt,
      status: "observed",
      delta1w: prev1w !== null ? Number((pt.value - prev1w).toFixed(4)) : null,
      delta4w: prev4w !== null ? Number((pt.value - prev4w).toFixed(4)) : null,
      delta13w: prev13w !== null ? Number((pt.value - prev13w).toFixed(4)) : null,
      pctRank3y,
      zscore1y,
    };
  });
}

function carryForwardLookup(sorted: ObservedPointInput[], targetDate: string, maxStaleDays = 14): number | null {
  for (let i = sorted.length - 1; i >= 0; i--) {
    const pt = sorted[i]!;
    if (pt.obsDate <= targetDate) {
      return daysBetween(pt.obsDate, targetDate) <= maxStaleDays ? pt.value : null;
    }
  }
  return null;
}

export function synthesizeDerivedSeries(
  bySeriesId: Map<string, ObservedPointInput[]>,
  enabledSeries: Set<string>,
): Map<string, ObservedPointInput[]> {
  const derived = new Map<string, ObservedPointInput[]>();

  const walcl = [...(bySeriesId.get("fred_walcl") ?? [])].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  const tga = [...(bySeriesId.get("us_tga_balance") ?? [])].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  const rrp = [...(bySeriesId.get("nyfed_on_rrp") ?? [])].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  const sofr = [...(bySeriesId.get("nyfed_sofr") ?? [])].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  const iorb = [...(bySeriesId.get("nyfed_iorb") ?? [])].sort((a, b) => a.obsDate.localeCompare(b.obsDate));

  if (enabledSeries.has("us_net_liquidity") && walcl.length && tga.length && rrp.length) {
    const out: ObservedPointInput[] = [];
    for (const pt of walcl) {
      const tgaVal = carryForwardLookup(tga, pt.obsDate, 10);
      const rrpVal = carryForwardLookup(rrp, pt.obsDate, 10);
      if (tgaVal !== null && rrpVal !== null) {
        out.push({ obsDate: pt.obsDate, value: Number((pt.value - tgaVal - rrpVal).toFixed(3)) });
      }
    }
    if (out.length) derived.set("us_net_liquidity", out);
  }

  if (enabledSeries.has("us_tga_plus_rrp_drain") && (tga.length || rrp.length)) {
    const dates = [...new Set([...tga.map((p) => p.obsDate), ...rrp.map((p) => p.obsDate)])].sort();
    const out: ObservedPointInput[] = [];
    for (const obsDate of dates) {
      const tgaVal = carryForwardLookup(tga, obsDate, 7);
      const rrpVal = carryForwardLookup(rrp, obsDate, 7);
      if (tgaVal !== null && rrpVal !== null) {
        out.push({ obsDate, value: Number((tgaVal + rrpVal).toFixed(3)) });
      }
    }
    if (out.length) derived.set("us_tga_plus_rrp_drain", out);
  }

  if (enabledSeries.has("sofr_iorb_spread_bps") && sofr.length && iorb.length) {
    const out: ObservedPointInput[] = [];
    for (const pt of sofr) {
      const iorbVal = carryForwardLookup(iorb, pt.obsDate, 7);
      if (iorbVal !== null) {
        out.push({ obsDate: pt.obsDate, value: Number(((pt.value - iorbVal) * 100).toFixed(2)) });
      }
    }
    if (out.length) derived.set("sofr_iorb_spread_bps", out);
  }

  return derived;
}

export function formatFlowValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (unit === "USD Bn") {
    if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(2)}T`;
    return `${sign}$${abs.toFixed(abs >= 100 ? 1 : 2)}B`;
  }
  if (unit === "USD Tn") return `${sign}$${abs.toFixed(2)}T`;
  if (unit === "USD Mn") return `${sign}$${abs.toFixed(abs >= 100 ? 0 : 2)}M`;
  if (unit === "USD") return `${sign}$${abs >= 1000 ? abs.toLocaleString("en-US", { maximumFractionDigits: 0 }) : abs.toFixed(2)}`;
  if (unit === "%") return `${sign}${abs.toFixed(2)}%`;
  if (unit === "bps") return `${sign}${abs.toFixed(1)} bps`;
  if (unit === "x") return `${sign}${abs.toFixed(2)}x`;
  if (unit === "ratio") return `${sign}${abs.toFixed(3)}`;
  if (unit === "contracts") return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
  if (unit === "count") return `${sign}${Math.round(abs)}`;
  if (unit === "net %") return `${sign}${abs.toFixed(1)}%`;
  if (unit === "JPY") return `${sign}¥${abs.toFixed(2)}`;
  return `${sign}${abs.toFixed(2)}`;
}

export function formatFlowDelta(delta: number | null, unit: string): string | null {
  if (delta === null || !Number.isFinite(delta)) return null;
  if (Math.abs(delta) < 1e-9) return "0";
  const sign = delta > 0 ? "+" : "−";
  const abs = Math.abs(delta);
  if (unit === "USD Bn") {
    return abs >= 1000 ? `${sign}$${(abs / 1000).toFixed(2)}T` : `${sign}$${abs.toFixed(1)}B`;
  }
  if (unit === "USD Tn") return `${sign}$${abs.toFixed(2)}T`;
  if (unit === "USD Mn") return `${sign}$${abs.toFixed(1)}M`;
  if (unit === "USD") return `${sign}$${abs.toFixed(2)}`;
  if (unit === "%") return `${sign}${abs.toFixed(2)} pp`;
  if (unit === "bps") return `${sign}${abs.toFixed(1)} bps`;
  if (unit === "contracts") return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
  if (unit === "ratio") return `${sign}${abs.toFixed(3)}`;
  return `${sign}${abs.toFixed(2)}`;
}

export function evaluateRegimeAndAnomalies(
  latestBySeries: Map<string, CapitalFlowSeriesLatest>,
  config: CapitalFlowHarnessConfig,
): {
  regime: CapitalFlowRegimeStatus;
  regimeLabelZh: string;
  regimeLabelEn: string;
  anomalyTriggersHit: string[];
} {
  const observedCount = [...latestBySeries.values()].filter((v) => v.status === "observed" && v.value !== null).length;
  if (observedCount < 3) {
    return {
      regime: "unavailable",
      regimeLabelZh: "数据不足",
      regimeLabelEn: "Insufficient Telemetry",
      anomalyTriggersHit: [],
    };
  }

  const triggers = config.publishing.anomalyTriggers;
  const anomalyTriggersHit: string[] = [];

  const netLiq = latestBySeries.get("us_net_liquidity");
  const drain = latestBySeries.get("us_tga_plus_rrp_drain");
  const sofrIorb = latestBySeries.get("sofr_iorb_spread_bps");
  const hyOas = latestBySeries.get("fred_hy_oas");
  const vixTerm = latestBySeries.get("ratio_vix_term");
  const vixSpot = latestBySeries.get("proxy_vix_spot");
  const stableMcap = latestBySeries.get("crypto_stablecoin_mcap");
  const stableMint7d = latestBySeries.get("crypto_stablecoin_mint_7d");

  if (netLiq?.delta4w != null && Math.abs(netLiq.delta4w) >= triggers.netLiquidityDelta4wBnThreshold) {
    anomalyTriggersHit.push("net_liquidity_4w_shift");
  } else if (drain?.delta4w != null && Math.abs(drain.delta4w) >= triggers.netLiquidityDelta4wBnThreshold) {
    anomalyTriggersHit.push("tga_rrp_drain_4w_shift");
  }
  if (sofrIorb?.value != null && sofrIorb.value >= triggers.sofrIorbSpreadBpsThreshold) {
    anomalyTriggersHit.push("sofr_iorb_funding_stress");
  }
  if (hyOas?.delta1w != null && hyOas.delta1w * 100 >= triggers.hyOasDelta1wBpsThreshold) {
    anomalyTriggersHit.push("hy_oas_widening");
  }
  if (vixTerm?.value != null && vixTerm.value >= triggers.vixTermInversionThreshold) {
    anomalyTriggersHit.push("vix_term_inversion");
  }
  if (
    stableMcap?.value &&
    stableMcap.value > 0 &&
    stableMint7d?.value != null &&
    Math.abs((stableMint7d.value / stableMcap.value) * 100) >= triggers.stablecoinMint7dPctThreshold
  ) {
    anomalyTriggersHit.push("stablecoin_supply_shock");
  }

  const stress =
    (sofrIorb?.value != null && sofrIorb.value >= 10) ||
    (vixTerm?.value != null && vixTerm.value >= 1.05) ||
    (hyOas?.delta1w != null && hyOas.delta1w >= 0.40);

  if (stress) {
    return {
      regime: "deleveraging_stress",
      regimeLabelZh: "去杠杆压力 · 流动性紧张",
      regimeLabelEn: "Deleveraging Stress · Funding Strain",
      anomalyTriggersHit,
    };
  }

  const tightening =
    (netLiq?.delta4w != null && netLiq.delta4w <= -50) ||
    (drain?.delta4w != null && drain.delta4w >= 50) ||
    (sofrIorb?.value != null && sofrIorb.value >= 5) ||
    (vixTerm?.value != null && vixTerm.value >= 0.98);

  if (tightening) {
    return {
      regime: "tightening_fragile",
      regimeLabelZh: "流动性边际收敛 · 高杠杆脆弱",
      regimeLabelEn: "Tightening Margin · Fragile Leverage",
      anomalyTriggersHit,
    };
  }

  const easing =
    ((netLiq?.delta4w != null && netLiq.delta4w >= 50) ||
      (drain?.delta4w != null && drain.delta4w <= -50)) &&
    (vixSpot?.value == null || vixSpot.value < 20);

  if (easing) {
    return {
      regime: "risk_on_easing",
      regimeLabelZh: "流动性净释放 · 风险偏好扩张",
      regimeLabelEn: "Net Liquidity Expansion · Risk-On",
      anomalyTriggersHit,
    };
  }

  return {
    regime: "neutral_mixed",
    regimeLabelZh: "流动性分化 · 结构性轮动",
    regimeLabelEn: "Mixed Liquidity · Structural Rotation",
    anomalyTriggersHit,
  };
}
