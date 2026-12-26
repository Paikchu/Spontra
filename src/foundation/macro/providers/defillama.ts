import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const DEFILLAMA_TIMEOUT_MS = 12_000;

type DefiLlamaPoint = {
  date?: string | number;
  totalCirculatingUSD?: { peggedUSD?: number };
  totalCirculating?: { peggedUSD?: number };
};

/** Fetches aggregate USD-pegged stablecoin circulating supply via DefiLlama in USD billions. */
export async function fetchDefiLlamaMacroSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const url = "https://stablecoins.llama.fi/stablecoincharts/all";

  try {
    const res = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "spontra-analysis/1.0" },
      signal: AbortSignal.timeout(DEFILLAMA_TIMEOUT_MS),
    });
    if (!res.ok) {
      const msg = `DefiLlama HTTP ${res.status}`;
      return definitions.map(def => ({ seriesId: def.seriesId, points: [], error: msg }));
    }
    const rawParsed = (await res.json()) as DefiLlamaPoint[];
    const recentSlice = rawParsed.slice(-450);
    const mcapPoints: ProviderPoint[] = [];
    for (const item of recentSlice) {
      const ts = Number(item.date);
      const usd = item.totalCirculatingUSD?.peggedUSD ?? item.totalCirculating?.peggedUSD;
      if (!Number.isFinite(ts) || ts <= 0 || typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) continue;
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      if (date <= todayIso) {
        mcapPoints.push({ date, value: Number((usd / 1e9).toFixed(3)) });
      }
    }
    const sorted = sortAndDedupePoints(mcapPoints);
    return definitions.map(def => ({ seriesId: def.seriesId, points: sorted }));
  } catch (error) {
    const msg = `DefiLlama stablecoin fetch failed: ${error instanceof Error ? error.message : String(error)}`;
    return definitions.map(def => ({ seriesId: def.seriesId, points: [], error: msg }));
  }
}
