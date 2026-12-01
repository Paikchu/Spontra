import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const NYFED_ENDPOINT: Record<string, string> = {
  effr: "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/400.json",
  sofr: "https://markets.newyorkfed.org/api/rates/secured/sofr/last/400.json",
};

type NyFedRateRow = {
  effectiveDate?: string;
  percentRate?: number;
};

export async function fetchNyFedMacroSeries(definitions: MacroSeriesDefinition[]): Promise<ProviderSeriesResult[]> {
  return Promise.all(definitions.map(async (def): Promise<ProviderSeriesResult> => {
    const url = NYFED_ENDPOINT[def.providerRef];
    if (!url) return { seriesId: def.seriesId, points: [], error: `Unsupported NY Fed ref: ${def.providerRef}` };
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return { seriesId: def.seriesId, points: [], error: `NY Fed HTTP ${res.status}` };
      const json = (await res.json()) as { refRates?: NyFedRateRow[] };
      const points: ProviderPoint[] = [];
      for (const row of json.refRates ?? []) {
        if (!row.effectiveDate || typeof row.percentRate !== "number" || !Number.isFinite(row.percentRate)) continue;
        points.push({ date: row.effectiveDate, value: row.percentRate });
      }
      return { seriesId: def.seriesId, points: sortAndDedupePoints(points) };
    } catch (error) {
      return {
        seriesId: def.seriesId,
        points: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }));
}
