import { readYahooChart, yahooChartUrl } from "../../../../foundation/financials/market/yahoo.ts";
import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
  type SeriesBatchOutput,
} from "./types.ts";

const YAHOO_SYMBOL_SERIES: Array<{ seriesId: string; symbol: string }> = [
  { seriesId: "etf_spy", symbol: "SPY" },
  { seriesId: "etf_qqq", symbol: "QQQ" },
  { seriesId: "etf_iwm", symbol: "IWM" },
  { seriesId: "etf_rsp", symbol: "RSP" },
  { seriesId: "etf_xlk", symbol: "XLK" },
  { seriesId: "etf_smh", symbol: "SMH" },
  { seriesId: "etf_xlf", symbol: "XLF" },
  { seriesId: "etf_xle", symbol: "XLE" },
  { seriesId: "etf_xlv", symbol: "XLV" },
  { seriesId: "etf_xli", symbol: "XLI" },
  { seriesId: "etf_xly", symbol: "XLY" },
  { seriesId: "etf_xlp", symbol: "XLP" },
  { seriesId: "etf_xlu", symbol: "XLU" },
  { seriesId: "etf_xlb", symbol: "XLB" },
  { seriesId: "etf_xlre", symbol: "XLRE" },
  { seriesId: "etf_tlt", symbol: "TLT" },
  { seriesId: "etf_hyg", symbol: "HYG" },
  { seriesId: "etf_lqd", symbol: "LQD" },
  { seriesId: "proxy_gold_price", symbol: "GC=F" },
  { seriesId: "proxy_copper_price", symbol: "HG=F" },
  { seriesId: "proxy_wti_price", symbol: "CL=F" },
  { seriesId: "proxy_btc_usd", symbol: "BTC-USD" },
  { seriesId: "proxy_eth_usd", symbol: "ETH-USD" },
  { seriesId: "proxy_ibit", symbol: "IBIT" },
  { seriesId: "proxy_etha", symbol: "ETHA" },
  { seriesId: "proxy_vix_spot", symbol: "^VIX" },
  { seriesId: "proxy_dxy", symbol: "DX-Y.NYB" },
  { seriesId: "proxy_usdjpy", symbol: "JPY=X" },
];

function computeRealizedVol(closes: Array<{ date: string; close: number }>, window: number): ObservedPointInput[] {
  if (closes.length <= window) return [];
  const logReturns: Array<{ date: string; r: number }> = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1]!.close;
    const curr = closes[i]!.close;
    if (prev > 0 && curr > 0) {
      logReturns.push({ date: closes[i]!.date, r: Math.log(curr / prev) });
    }
  }
  const out: ObservedPointInput[] = [];
  for (let i = window - 1; i < logReturns.length; i++) {
    const slice = logReturns.slice(i - window + 1, i + 1);
    const mean = slice.reduce((sum, x) => sum + x.r, 0) / slice.length;
    const variance = slice.reduce((sum, x) => sum + (x.r - mean) ** 2, 0) / Math.max(1, slice.length - 1);
    const annVolPct = Math.sqrt(variance * 252) * 100;
    out.push({ obsDate: logReturns[i]!.date, value: Number(annVolPct.toFixed(3)) });
  }
  return out;
}

function computeMaDistance(closes: Array<{ date: string; close: number }>, window: number): ObservedPointInput[] {
  if (closes.length < window) return [];
  const out: ObservedPointInput[] = [];
  let rollingSum = 0;
  for (let i = 0; i < closes.length; i++) {
    rollingSum += closes[i]!.close;
    if (i >= window) rollingSum -= closes[i - window]!.close;
    if (i >= window - 1) {
      const ma = rollingSum / window;
      if (ma > 0) {
        const distPct = ((closes[i]!.close / ma) - 1) * 100;
        out.push({ obsDate: closes[i]!.date, value: Number(distPct.toFixed(3)) });
      }
    }
  }
  return out;
}

function computeRatioSeries(
  numPts: ObservedPointInput[],
  denPts: ObservedPointInput[],
  multiplier = 1,
): ObservedPointInput[] {
  const denByDate = new Map(denPts.map((p) => [p.obsDate, p.value]));
  const out: ObservedPointInput[] = [];
  for (const pt of numPts) {
    const den = denByDate.get(pt.obsDate);
    if (den !== undefined && den > 0) {
      out.push({ obsDate: pt.obsDate, value: Number(((pt.value / den) * multiplier).toFixed(4)) });
    }
  }
  return out;
}

export async function fetchMarketProxySeries(
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<ProviderSyncResult> {
  const neededSymbols = new Map<string, string>(); // symbol -> primary seriesId
  for (const spec of YAHOO_SYMBOL_SERIES) {
    const neededByDerived =
      (spec.seriesId === "etf_spy" && (enabledSeries.has("ratio_rsp_spy") || enabledSeries.has("spy_ma200_dist_pct") || enabledSeries.has("proxy_spx_rv_20d") || enabledSeries.has("proxy_spx_rv_60d"))) ||
      (spec.seriesId === "etf_rsp" && enabledSeries.has("ratio_rsp_spy")) ||
      (spec.seriesId === "proxy_vix_spot" && enabledSeries.has("ratio_vix_term")) ||
      (spec.seriesId === "proxy_copper_price" && enabledSeries.has("ratio_copper_gold")) ||
      (spec.seriesId === "proxy_gold_price" && enabledSeries.has("ratio_copper_gold"));
    if (enabledSeries.has(spec.seriesId) || neededByDerived) {
      neededSymbols.set(spec.symbol, spec.seriesId);
    }
  }
  if (enabledSeries.has("ratio_vix_term")) {
    neededSymbols.set("^VIX3M", "ratio_vix_term");
  }

  const chartsBySymbol = new Map<string, Array<{ date: string; close: number }>>();
  const errors: ProviderSyncError[] = [];
  const symbolEntries = [...neededSymbols.keys()];

  // Fetch in bounded batches of 6 to stay courteous to Yahoo and Worker subrequest limits.
  for (let i = 0; i < symbolEntries.length; i += 6) {
    const batch = symbolEntries.slice(i, i + 6);
    await Promise.all(batch.map(async (symbol) => {
      try {
        const chart = await readYahooChart(yahooChartUrl(symbol, { range: "1y", interval: "1d" }), fetcher, now);
        if (!chart || !chart.points.length) {
          errors.push({ seriesId: neededSymbols.get(symbol), provider: "yahoo", message: `Yahoo chart unavailable for ${symbol}` });
          return;
        }
        chartsBySymbol.set(symbol, chart.points);
      } catch (err) {
        errors.push({
          seriesId: neededSymbols.get(symbol),
          provider: "yahoo",
          message: `Yahoo ${symbol} error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }));
  }

  const rawSummary = Object.fromEntries(
    [...chartsBySymbol.entries()].map(([sym, pts]) => [sym, pts.slice(-5)]),
  );
  const archived = symbolEntries.length
    ? await writeRaw("yahoo/market-proxies.json", JSON.stringify(rawSummary))
    : null;

  const series: SeriesBatchOutput[] = [];
  for (const spec of YAHOO_SYMBOL_SERIES) {
    if (!enabledSeries.has(spec.seriesId)) continue;
    const pts = chartsBySymbol.get(spec.symbol);
    if (!pts?.length) {
      series.push({
        seriesId: spec.seriesId,
        provider: "yahoo",
        points: [],
        rawKey: null,
        contentHash: null,
        error: `No Yahoo data for ${spec.symbol}`,
      });
      continue;
    }
    series.push({
      seriesId: spec.seriesId,
      provider: "yahoo",
      points: sortAndDedupePoints(pts.map((p) => ({ obsDate: p.date, value: Number(p.close.toFixed(4)) }))),
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
    });
  }

  const ptsFor = (symbol: string): ObservedPointInput[] =>
    (chartsBySymbol.get(symbol) ?? []).map((p) => ({ obsDate: p.date, value: p.close }));

  if (enabledSeries.has("ratio_rsp_spy")) {
    const ratio = computeRatioSeries(ptsFor("RSP"), ptsFor("SPY"), 1);
    series.push({
      seriesId: "ratio_rsp_spy",
      provider: "yahoo",
      points: ratio,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(ratio.length ? {} : { error: "RSP/SPY charts unavailable" }),
    });
  }

  if (enabledSeries.has("ratio_vix_term")) {
    const ratio = computeRatioSeries(ptsFor("^VIX"), ptsFor("^VIX3M"), 1);
    series.push({
      seriesId: "ratio_vix_term",
      provider: "yahoo",
      points: ratio,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(ratio.length ? {} : { error: "^VIX/^VIX3M charts unavailable" }),
    });
  }

  if (enabledSeries.has("ratio_copper_gold")) {
    const ratio = computeRatioSeries(ptsFor("HG=F"), ptsFor("GC=F"), 1000);
    series.push({
      seriesId: "ratio_copper_gold",
      provider: "yahoo",
      points: ratio,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(ratio.length ? {} : { error: "HG=F/GC=F charts unavailable" }),
    });
  }

  const spyPts = chartsBySymbol.get("SPY") ?? [];
  if (enabledSeries.has("proxy_spx_rv_20d")) {
    const rv20 = computeRealizedVol(spyPts, 20);
    series.push({
      seriesId: "proxy_spx_rv_20d",
      provider: "yahoo",
      points: rv20,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(rv20.length ? {} : { error: "Insufficient SPY bars for 20D realized vol" }),
    });
  }

  if (enabledSeries.has("proxy_spx_rv_60d")) {
    const rv60 = computeRealizedVol(spyPts, 60);
    series.push({
      seriesId: "proxy_spx_rv_60d",
      provider: "yahoo",
      points: rv60,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(rv60.length ? {} : { error: "Insufficient SPY bars for 60D realized vol" }),
    });
  }

  if (enabledSeries.has("spy_ma200_dist_pct")) {
    const dist = computeMaDistance(spyPts, 200);
    series.push({
      seriesId: "spy_ma200_dist_pct",
      provider: "yahoo",
      points: dist,
      rawKey: archived?.key ?? null,
      contentHash: archived?.contentHash ?? null,
      ...(dist.length ? {} : { error: "Insufficient SPY bars for 200D MA distance" }),
    });
  }

  return { series, errors };
}
