import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
} from "./types.ts";

const DEFILLAMA_TIMEOUT_MS = 12_000;

type DefiLlamaPoint = {
  date?: string | number;
  totalCirculatingUSD?: { peggedUSD?: number };
  totalCirculating?: { peggedUSD?: number };
};

export async function fetchDefiLlamaSeries(
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  const targets = ["crypto_stablecoin_mcap", "crypto_stablecoin_mint_7d", "crypto_stablecoin_mint_30d"].filter((id) =>
    enabledSeries.has(id),
  );
  if (!targets.length) return { series: [], errors: [] };

  const url = "https://stablecoins.llama.fi/stablecoincharts/all";
  const errors: ProviderSyncError[] = [];

  try {
    const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(DEFILLAMA_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text();
    const rawParsed = JSON.parse(rawText) as DefiLlamaPoint[];
    const recentSlice = rawParsed.slice(-450);
    const archived = await writeRaw("defillama/stablecoins-all.json", JSON.stringify(recentSlice));

    const mcapPoints: ObservedPointInput[] = [];
    for (const item of recentSlice) {
      const ts = Number(item.date);
      const usd = item.totalCirculatingUSD?.peggedUSD ?? item.totalCirculating?.peggedUSD;
      if (!Number.isFinite(ts) || ts <= 0 || typeof usd !== "number" || !Number.isFinite(usd) || usd <= 0) continue;
      const obsDate = new Date(ts * 1000).toISOString().slice(0, 10);
      mcapPoints.push({ obsDate, value: Number((usd / 1e9).toFixed(3)) });
    }

    const sortedMcap = sortAndDedupePoints(mcapPoints);
    const mint7d: ObservedPointInput[] = [];
    const mint30d: ObservedPointInput[] = [];
    for (let i = 0; i < sortedMcap.length; i++) {
      if (i >= 7) {
        mint7d.push({ obsDate: sortedMcap[i]!.obsDate, value: Number((sortedMcap[i]!.value - sortedMcap[i - 7]!.value).toFixed(3)) });
      }
      if (i >= 30) {
        mint30d.push({ obsDate: sortedMcap[i]!.obsDate, value: Number((sortedMcap[i]!.value - sortedMcap[i - 30]!.value).toFixed(3)) });
      }
    }

    const out = [];
    if (enabledSeries.has("crypto_stablecoin_mcap")) {
      out.push({ seriesId: "crypto_stablecoin_mcap", provider: "defillama", points: sortedMcap, rawKey: archived.key, contentHash: archived.contentHash });
    }
    if (enabledSeries.has("crypto_stablecoin_mint_7d")) {
      out.push({ seriesId: "crypto_stablecoin_mint_7d", provider: "defillama", points: mint7d, rawKey: archived.key, contentHash: archived.contentHash });
    }
    if (enabledSeries.has("crypto_stablecoin_mint_30d")) {
      out.push({ seriesId: "crypto_stablecoin_mint_30d", provider: "defillama", points: mint30d, rawKey: archived.key, contentHash: archived.contentHash });
    }
    return { series: out, errors };
  } catch (err) {
    const message = `DefiLlama stablecoin fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    errors.push({ provider: "defillama", message });
    return {
      series: targets.map((seriesId) => ({ seriesId, provider: "defillama", points: [], rawKey: null, contentHash: null, error: message })),
      errors,
    };
  }
}
