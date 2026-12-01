import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
  type SeriesBatchOutput,
} from "./types.ts";

const FRED_TIMEOUT_MS = 10_000;

type FredMapping = {
  seriesId: string;
  fredId: string;
  divisor: number;
};

const FRED_MAPPINGS: FredMapping[] = [
  { seriesId: "fred_walcl", fredId: "WALCL", divisor: 1000 }, // USD Millions -> USD Bn
  { seriesId: "fred_wresbal", fredId: "WRESBAL", divisor: 1000 },
  { seriesId: "fred_hy_oas", fredId: "BAMLH0A0HYM2", divisor: 1 },
  { seriesId: "fred_ig_oas", fredId: "BAMLC0A0CM", divisor: 1 },
  { seriesId: "fred_nfci", fredId: "NFCI", divisor: 1 },
  { seriesId: "fred_t10y2y", fredId: "T10Y2Y", divisor: 1 },
  { seriesId: "fred_mmf_assets", fredId: "WRMFNS", divisor: 1 }, // already USD Bn
  { seriesId: "nyfed_iorb", fredId: "IORB", divisor: 1 },
];

type FredObsResponse = {
  observations?: Array<{ date?: string; value?: string }>;
};

export async function fetchFredSeries(
  enabledSeries: Set<string>,
  apiKey: string | undefined,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  const active = FRED_MAPPINGS.filter((m) => enabledSeries.has(m.seriesId));
  if (!active.length) return { series: [], errors: [] };

  if (!apiKey?.trim()) {
    const message = "FRED_API_KEY not configured";
    return {
      series: active
        .filter((m) => m.seriesId !== "nyfed_iorb") // nyfed_iorb has NY Fed EFFR target fallback
        .map((m) => ({ seriesId: m.seriesId, provider: "fred", points: [], rawKey: null, contentHash: null, error: message })),
      errors: [{ provider: "fred", message }],
    };
  }

  const startDate = new Date(Date.now() - 420 * 86_400_000).toISOString().slice(0, 10);
  const series: SeriesBatchOutput[] = [];
  const errors: ProviderSyncError[] = [];

  await Promise.all(active.map(async (mapping) => {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${mapping.fredId}&api_key=${encodeURIComponent(apiKey.trim())}&file_type=json&observation_start=${startDate}&sort_order=asc`;
    try {
      const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(FRED_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw(`fred/${mapping.fredId.toLowerCase()}.json`, rawText);
      const body = JSON.parse(rawText) as FredObsResponse;
      const points: ObservedPointInput[] = [];
      for (const obs of body.observations ?? []) {
        if (!obs.date || !obs.value || obs.value === ".") continue;
        const val = Number(obs.value);
        if (!Number.isFinite(val)) continue;
        points.push({ obsDate: obs.date, value: Number((val / mapping.divisor).toFixed(4)) });
      }
      series.push({
        seriesId: mapping.seriesId,
        provider: "fred",
        points: sortAndDedupePoints(points),
        rawKey: archived.key,
        contentHash: archived.contentHash,
      });
    } catch (err) {
      const message = `FRED ${mapping.fredId} failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ seriesId: mapping.seriesId, provider: "fred", message });
      if (mapping.seriesId !== "nyfed_iorb") {
        series.push({ seriesId: mapping.seriesId, provider: "fred", points: [], rawKey: null, contentHash: null, error: message });
      }
    }
  }));

  return { series, errors };
}
