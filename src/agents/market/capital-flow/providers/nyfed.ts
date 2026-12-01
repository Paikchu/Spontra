import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
  type SeriesBatchOutput,
} from "./types.ts";

const NYFED_TIMEOUT_MS = 10_000;

type NyFedRateItem = {
  effectiveDate?: string;
  type?: string;
  percentRate?: number;
  targetRateTo?: number;
};

type NyFedRepoItem = {
  operationDate?: string;
  operationType?: string;
  totalAmtAccepted?: number;
};

function startDateWindow(days = 400): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

export async function fetchNyFedSeries(
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  const startDate = startDateWindow(420);
  const series: SeriesBatchOutput[] = [];
  const errors: ProviderSyncError[] = [];

  // 1. ON RRP operations
  if (enabledSeries.has("nyfed_on_rrp")) {
    const url = `https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json?startDate=${startDate}`;
    try {
      const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(NYFED_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw("nyfed/on-rrp.json", rawText);
      const body = JSON.parse(rawText) as { repo?: { operations?: NyFedRepoItem[] } };
      const byDate = new Map<string, number>();
      for (const op of body.repo?.operations ?? []) {
        if (!op.operationDate || typeof op.totalAmtAccepted !== "number" || !Number.isFinite(op.totalAmtAccepted)) continue;
        if (op.operationType && !/reverse/i.test(op.operationType)) continue;
        byDate.set(op.operationDate, (byDate.get(op.operationDate) ?? 0) + op.totalAmtAccepted / 1e9);
      }
      const points = sortAndDedupePoints([...byDate.entries()].map(([obsDate, value]) => ({ obsDate, value: Number(value.toFixed(4)) })));
      series.push({ seriesId: "nyfed_on_rrp", provider: "nyfed", points, rawKey: archived.key, contentHash: archived.contentHash });
    } catch (err) {
      const message = `NY Fed ON RRP fetch failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ seriesId: "nyfed_on_rrp", provider: "nyfed", message });
      series.push({ seriesId: "nyfed_on_rrp", provider: "nyfed", points: [], rawKey: null, contentHash: null, error: message });
    }
  }

  // 2. Secured rates: SOFR, BGCR, TGCR
  const securedTargets = [
    { id: "nyfed_sofr", type: "SOFR" },
    { id: "nyfed_bgcr", type: "BGCR" },
    { id: "nyfed_tgcr", type: "TGCR" },
  ].filter((item) => enabledSeries.has(item.id));

  if (securedTargets.length) {
    const url = `https://markets.newyorkfed.org/api/rates/secured/all/search.json?startDate=${startDate}`;
    try {
      const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(NYFED_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw("nyfed/secured-rates.json", rawText);
      const body = JSON.parse(rawText) as { refRates?: NyFedRateItem[] };
      const grouped = new Map<string, ObservedPointInput[]>();
      for (const item of body.refRates ?? []) {
        if (!item.type || !item.effectiveDate || typeof item.percentRate !== "number") continue;
        const list = grouped.get(item.type) ?? [];
        list.push({ obsDate: item.effectiveDate, value: item.percentRate });
        grouped.set(item.type, list);
      }
      for (const target of securedTargets) {
        const points = sortAndDedupePoints(grouped.get(target.type) ?? []);
        series.push({ seriesId: target.id, provider: "nyfed", points, rawKey: archived.key, contentHash: archived.contentHash });
      }
    } catch (err) {
      const message = `NY Fed secured rates failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ provider: "nyfed", message });
      for (const target of securedTargets) {
        series.push({ seriesId: target.id, provider: "nyfed", points: [], rawKey: null, contentHash: null, error: message });
      }
    }
  }

  // 3. Unsecured rates: EFFR (+ IORB policy upper-band fallback when FRED_API_KEY is absent)
  const wantEffr = enabledSeries.has("nyfed_effr");
  const wantIorb = enabledSeries.has("nyfed_iorb");
  if (wantEffr || wantIorb) {
    const url = `https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${startDate}`;
    try {
      const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(NYFED_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw("nyfed/unsecured-effr.json", rawText);
      const body = JSON.parse(rawText) as { refRates?: NyFedRateItem[] };
      const effrPts: ObservedPointInput[] = [];
      const iorbProxyPts: ObservedPointInput[] = [];
      for (const item of body.refRates ?? []) {
        if (item.type !== "EFFR" || !item.effectiveDate) continue;
        if (typeof item.percentRate === "number") effrPts.push({ obsDate: item.effectiveDate, value: item.percentRate });
        if (typeof item.targetRateTo === "number") {
          // Federal Reserve sets IORB 10 bps below the top of the target range (since July 2021).
          iorbProxyPts.push({ obsDate: item.effectiveDate, value: Number((item.targetRateTo - 0.10).toFixed(2)) });
        }
      }
      if (wantEffr) {
        series.push({ seriesId: "nyfed_effr", provider: "nyfed", points: sortAndDedupePoints(effrPts), rawKey: archived.key, contentHash: archived.contentHash });
      }
      if (wantIorb) {
        series.push({ seriesId: "nyfed_iorb", provider: "nyfed", points: sortAndDedupePoints(iorbProxyPts), rawKey: archived.key, contentHash: archived.contentHash });
      }
    } catch (err) {
      const message = `NY Fed EFFR fetch failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ provider: "nyfed", message });
      if (wantEffr) series.push({ seriesId: "nyfed_effr", provider: "nyfed", points: [], rawKey: null, contentHash: null, error: message });
      if (wantIorb) series.push({ seriesId: "nyfed_iorb", provider: "nyfed", points: [], rawKey: null, contentHash: null, error: message });
    }
  }

  return { series, errors };
}
