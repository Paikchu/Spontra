import type { MacroSeriesDefinition } from "../contract.ts";
import { readYahooChart, yahooChartUrl } from "../../../../foundation/financials/market/yahoo.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

type ParsedYahooRef =
  | { kind: "direct"; symbol: string }
  | { kind: "ratio"; numerator: string; denominator: string }
  | { kind: "rv20"; symbol: string }
  | { kind: "ma200dist"; symbol: string };

function parseYahooRef(ref: string): ParsedYahooRef {
  if (ref.includes("/")) {
    const [numerator = "", denominator = ""] = ref.split("/");
    return { kind: "ratio", numerator, denominator };
  }
  if (ref.endsWith(":rv20")) {
    return { kind: "rv20", symbol: ref.slice(0, -5) };
  }
  if (ref.endsWith(":ma200dist")) {
    return { kind: "ma200dist", symbol: ref.slice(0, -10) };
  }
  return { kind: "direct", symbol: ref };
}

function computeRealizedVol(closes: Array<{ date: string; close: number }>, window = 20): ProviderPoint[] {
  if (closes.length <= window) return [];
  const logReturns: Array<{ date: string; r: number }> = [];
  for (let i = 1; i < closes.length; i += 1) {
    const prev = closes[i - 1]!.close;
    const curr = closes[i]!.close;
    if (prev > 0 && curr > 0) {
      logReturns.push({ date: closes[i]!.date, r: Math.log(curr / prev) });
    }
  }
  const out: ProviderPoint[] = [];
  for (let i = window - 1; i < logReturns.length; i += 1) {
    const slice = logReturns.slice(i - window + 1, i + 1);
    const mean = slice.reduce((sum, x) => sum + x.r, 0) / slice.length;
    const variance = slice.reduce((sum, x) => sum + (x.r - mean) ** 2, 0) / Math.max(1, slice.length - 1);
    const annVolPct = Math.sqrt(variance * 252) * 100;
    out.push({ date: logReturns[i]!.date, value: Number(annVolPct.toFixed(3)) });
  }
  return out;
}

function computeMaDistance(closes: Array<{ date: string; close: number }>, window = 200): ProviderPoint[] {
  if (closes.length < window) return [];
  const out: ProviderPoint[] = [];
  let rollingSum = 0;
  for (let i = 0; i < closes.length; i += 1) {
    rollingSum += closes[i]!.close;
    if (i >= window) rollingSum -= closes[i - window]!.close;
    if (i >= window - 1) {
      const ma = rollingSum / window;
      if (ma > 0) {
        const distPct = ((closes[i]!.close / ma) - 1) * 100;
        out.push({ date: closes[i]!.date, value: Number(distPct.toFixed(3)) });
      }
    }
  }
  return out;
}

function computeRatioSeries(
  numPts: Array<{ date: string; close: number }>,
  denPts: Array<{ date: string; close: number }>,
): ProviderPoint[] {
  const denByDate = new Map(denPts.map(p => [p.date, p.close]));
  const out: ProviderPoint[] = [];
  for (const pt of numPts) {
    const den = denByDate.get(pt.date);
    if (den !== undefined && den > 0) {
      out.push({ date: pt.date, value: Number((pt.close / den).toFixed(4)) });
    }
  }
  return out;
}

export async function fetchYahooMacroProxies(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const parsedRefs = definitions.map(def => ({ def, parsed: parseYahooRef(def.providerRef) }));
  const uniqueSymbols = new Set<string>();
  for (const { parsed } of parsedRefs) {
    if (parsed.kind === "ratio") {
      uniqueSymbols.add(parsed.numerator);
      uniqueSymbols.add(parsed.denominator);
    } else {
      uniqueSymbols.add(parsed.symbol);
    }
  }

  const chartsBySymbol = new Map<string, Array<{ date: string; close: number }>>();
  const errorsBySymbol = new Map<string, string>();
  const symbolList = [...uniqueSymbols];

  for (let i = 0; i < symbolList.length; i += 1) {
    const symbol = symbolList[i]!;
    const url = yahooChartUrl(symbol, { range: "4y", interval: "1d" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const chart = await readYahooChart(url, fetch, now);
        if (chart && chart.points.length) {
          chartsBySymbol.set(
            symbol,
            chart.points
              .filter(p => p.date <= todayIso && Number.isFinite(p.close))
              .map(p => ({ date: p.date, close: p.close })),
          );
          errorsBySymbol.delete(symbol);
          break;
        }
        errorsBySymbol.set(symbol, `Yahoo chart unavailable for ${symbol}`);
      } catch (error) {
        errorsBySymbol.set(symbol, error instanceof Error ? error.message : String(error));
      }
      if (attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    }
    if (i + 1 < symbolList.length) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }

  return parsedRefs.map(({ def, parsed }): ProviderSeriesResult => {
    if (parsed.kind === "ratio") {
      const numPts = chartsBySymbol.get(parsed.numerator);
      const denPts = chartsBySymbol.get(parsed.denominator);
      if (!numPts?.length || !denPts?.length) {
        return {
          seriesId: def.seriesId,
          points: [],
          error: errorsBySymbol.get(parsed.numerator) ?? errorsBySymbol.get(parsed.denominator) ?? `Yahoo ratio unavailable for ${def.providerRef}`,
        };
      }
      return { seriesId: def.seriesId, points: sortAndDedupePoints(computeRatioSeries(numPts, denPts)) };
    }

    const pts = chartsBySymbol.get(parsed.symbol);
    if (!pts?.length) {
      return {
        seriesId: def.seriesId,
        points: [],
        error: errorsBySymbol.get(parsed.symbol) ?? `Yahoo chart unavailable for ${parsed.symbol}`,
      };
    }

    if (parsed.kind === "rv20") {
      return { seriesId: def.seriesId, points: sortAndDedupePoints(computeRealizedVol(pts, 20)) };
    }
    if (parsed.kind === "ma200dist") {
      return { seriesId: def.seriesId, points: sortAndDedupePoints(computeMaDistance(pts, 200)) };
    }
    return {
      seriesId: def.seriesId,
      points: sortAndDedupePoints(pts.map(p => ({ date: p.date, value: p.close }))),
    };
  });
}
