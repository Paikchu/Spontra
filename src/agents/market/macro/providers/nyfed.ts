import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const NYFED_ENDPOINT: Record<string, string> = {
  effr: "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/400.json",
  sofr: "https://markets.newyorkfed.org/api/rates/secured/sofr/last/400.json",
  bgcr: "https://markets.newyorkfed.org/api/rates/secured/bgcr/last/400.json",
};

type NyFedRateRow = {
  effectiveDate?: string;
  percentRate?: number;
};

type NyFedRepoRow = {
  operationDate?: string;
  operationType?: string;
  totalAmtAccepted?: number;
};

type NyFedPrimaryDealerRow = {
  asofdate?: string;
  value?: string | number | null;
};

const NYFED_PD_TREASURY_REPO_URL = "https://markets.newyorkfed.org/api/pd/get/PDSORA-UTSETTOT.json";

/** Parses NY Fed Primary Dealer Treasury repo rows (USD millions -> USD billions), skipping redacted values such as '*'. */
export function parseNyFedPrimaryDealerPoints(rows: NyFedPrimaryDealerRow[], todayIso: string): ProviderPoint[] {
  const points: ProviderPoint[] = [];
  for (const row of rows) {
    const date = row.asofdate?.slice(0, 10);
    if (!date || date > todayIso) continue;
    if (typeof row.value === "string" && !row.value.trim()) continue;
    const rawVal = Number(row.value);
    if (!Number.isFinite(rawVal)) continue;
    points.push({ date, value: Number((rawVal / 1000).toFixed(3)) });
  }
  return sortAndDedupePoints(points).slice(-450);
}

export async function fetchNyFedMacroSeries(
  definitions: MacroSeriesDefinition[],
  now = new Date(),
): Promise<ProviderSeriesResult[]> {
  const todayIso = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - 420 * 86_400_000).toISOString().slice(0, 10);

  return Promise.all(definitions.map(async (def): Promise<ProviderSeriesResult> => {
    if (def.providerRef === "on_rrp") {
      const url = `https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json?startDate=${startDate}`;
      try {
        const res = await fetch(url, {
          headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" },
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) return { seriesId: def.seriesId, points: [], error: `NY Fed ON RRP HTTP ${res.status}` };
        const json = (await res.json()) as { repo?: { operations?: NyFedRepoRow[] } };
        const byDate = new Map<string, number>();
        for (const op of json.repo?.operations ?? []) {
          if (!op.operationDate || op.operationDate > todayIso || typeof op.totalAmtAccepted !== "number" || !Number.isFinite(op.totalAmtAccepted)) continue;
          if (op.operationType && !/reverse/i.test(op.operationType)) continue;
          byDate.set(op.operationDate, (byDate.get(op.operationDate) ?? 0) + op.totalAmtAccepted / 1e9);
        }
        const points = [...byDate.entries()].map(([date, value]) => ({ date, value: Number(value.toFixed(4)) }));
        return { seriesId: def.seriesId, points: sortAndDedupePoints(points) };
      } catch (error) {
        return {
          seriesId: def.seriesId,
          points: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (def.providerRef === "pd_treasury_repo") {
      try {
        const res = await fetch(NYFED_PD_TREASURY_REPO_URL, {
          headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" },
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) return { seriesId: def.seriesId, points: [], error: `NY Fed PD HTTP ${res.status}` };
        const json = (await res.json()) as { pd?: { timeseries?: NyFedPrimaryDealerRow[] } };
        return { seriesId: def.seriesId, points: parseNyFedPrimaryDealerPoints(json.pd?.timeseries ?? [], todayIso) };
      } catch (error) {
        return {
          seriesId: def.seriesId,
          points: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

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
        if (!row.effectiveDate || row.effectiveDate > todayIso || typeof row.percentRate !== "number" || !Number.isFinite(row.percentRate)) continue;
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
