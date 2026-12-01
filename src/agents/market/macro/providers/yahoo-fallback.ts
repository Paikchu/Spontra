import type { MacroSeriesDefinition } from "../contract.ts";
import { readYahooChart, yahooChartUrl } from "../../../../foundation/financials/market/yahoo.ts";
import { sortAndDedupePoints, type ProviderSeriesResult } from "./types.ts";

export async function fetchYahooMacroProxies(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  return Promise.all(definitions.map(async (def): Promise<ProviderSeriesResult> => {
    try {
      const url = yahooChartUrl(def.providerRef, { range: "4y", interval: "1d" });
      const chart = await readYahooChart(url, fetch, now);
      if (!chart || !chart.points.length) {
        return { seriesId: def.seriesId, points: [], error: `Yahoo chart unavailable for ${def.providerRef}` };
      }
      return {
        seriesId: def.seriesId,
        points: sortAndDedupePoints(chart.points.map(p => ({ date: p.date, value: p.close }))),
      };
    } catch (error) {
      return {
        seriesId: def.seriesId,
        points: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }));
}
