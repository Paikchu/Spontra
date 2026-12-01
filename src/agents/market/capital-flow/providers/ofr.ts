import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
  type SeriesBatchOutput,
} from "./types.ts";

const OFR_TIMEOUT_MS = 12_000;

type OfrTuple = [string, number | null];

async function fetchOfrMnemonic(
  baseUrl: string,
  mnemonic: string,
  startDate: string | null,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch,
): Promise<{ points: ObservedPointInput[]; rawKey: string; contentHash: string } | { error: string }> {
  const qs = new URLSearchParams({ mnemonic });
  if (startDate) qs.set("start_date", startDate);
  const url = `${baseUrl}/series/timeseries?${qs.toString()}`;
  const res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(OFR_TIMEOUT_MS) });
  const rawText = await res.text();
  if (!res.ok || /Invalid mnemonic/i.test(rawText)) {
    return { error: `OFR ${mnemonic}: ${res.ok ? rawText.trim().slice(0, 120) : `HTTP ${res.status}`}` };
  }
  const parsed = JSON.parse(rawText) as unknown;
  if (!Array.isArray(parsed)) {
    return { error: `OFR ${mnemonic}: unexpected payload shape` };
  }
  const points: ObservedPointInput[] = [];
  for (const row of parsed as OfrTuple[]) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "number" || !Number.isFinite(row[1])) continue;
    points.push({ obsDate: row[0].slice(0, 10), value: row[1] });
  }
  const sorted = sortAndDedupePoints(points);
  const archived = await writeRaw(`ofr/${mnemonic.toLowerCase()}.json`, JSON.stringify(sorted.slice(-450)));
  return { points: sorted.slice(-450), rawKey: archived.key, contentHash: archived.contentHash };
}

export async function fetchOfrSeries(
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  const startDate = new Date(Date.now() - 420 * 86_400_000).toISOString().slice(0, 10);
  const series: SeriesBatchOutput[] = [];
  const errors: ProviderSyncError[] = [];

  const directSpecs: Array<{
    seriesId: string;
    baseUrl: string;
    mnemonic: string;
    startDate: string | null;
    scale: number;
  }> = [
    { seriesId: "ofr_ficc_sponsored_repo", baseUrl: "https://data.financialresearch.gov/hf/v1", mnemonic: "FICC-SPONSORED_REPO_VOL", startDate, scale: 1e9 },
    { seriesId: "ofr_ficc_sponsored_revrepo", baseUrl: "https://data.financialresearch.gov/hf/v1", mnemonic: "FICC-SPONSORED_REVREPO_VOL", startDate, scale: 1e9 },
    { seriesId: "ofr_pd_treasury_repo", baseUrl: "https://data.financialresearch.gov/v1", mnemonic: "NYPD-PD_RP_T_TOT-A", startDate: null, scale: 1e9 },
    { seriesId: "ofr_hf_gne", baseUrl: "https://data.financialresearch.gov/hf/v1", mnemonic: "FPF-ALLQHF_GNE_SUM", startDate: null, scale: 1e12 },
    { seriesId: "ofr_scoos_tightening", baseUrl: "https://data.financialresearch.gov/hf/v1", mnemonic: "SCOOS-TIGHTENING", startDate: null, scale: 1 },
  ];

  for (const spec of directSpecs) {
    if (!enabledSeries.has(spec.seriesId)) continue;
    try {
      const result = await fetchOfrMnemonic(spec.baseUrl, spec.mnemonic, spec.startDate, writeRaw, fetcher);
      if ("error" in result) {
        errors.push({ seriesId: spec.seriesId, provider: "ofr", message: result.error });
        series.push({ seriesId: spec.seriesId, provider: "ofr", points: [], rawKey: null, contentHash: null, error: result.error });
      } else {
        const scaled = result.points.map((pt) => ({
          obsDate: pt.obsDate,
          value: Number((pt.value / spec.scale).toFixed(4)),
        }));
        series.push({ seriesId: spec.seriesId, provider: "ofr", points: scaled, rawKey: result.rawKey, contentHash: result.contentHash });
      }
    } catch (err) {
      const message = `OFR ${spec.mnemonic} failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ seriesId: spec.seriesId, provider: "ofr", message });
      series.push({ seriesId: spec.seriesId, provider: "ofr", points: [], rawKey: null, contentHash: null, error: message });
    }
  }

  // Aggregate Gross Leverage = FPF-ALLQHF_GNE_SUM / FPF-ALLQHF_NAV_SUM
  if (enabledSeries.has("ofr_hf_gross_leverage")) {
    try {
      const gneBatch = series.find((s) => s.seriesId === "ofr_hf_gne");
      const gneRes = gneBatch && gneBatch.points.length
        ? { points: gneBatch.points.map((p) => ({ obsDate: p.obsDate, value: p.value * 1e12 })), rawKey: gneBatch.rawKey!, contentHash: gneBatch.contentHash! }
        : await fetchOfrMnemonic("https://data.financialresearch.gov/hf/v1", "FPF-ALLQHF_GNE_SUM", null, writeRaw, fetcher);
      const navRes = await fetchOfrMnemonic("https://data.financialresearch.gov/hf/v1", "FPF-ALLQHF_NAV_SUM", null, writeRaw, fetcher);
      if ("error" in gneRes || "error" in navRes) {
        const message = ("error" in gneRes ? gneRes.error : "") || ("error" in navRes ? navRes.error : "OFR Form PF unavailable");
        errors.push({ seriesId: "ofr_hf_gross_leverage", provider: "ofr", message });
        series.push({ seriesId: "ofr_hf_gross_leverage", provider: "ofr", points: [], rawKey: null, contentHash: null, error: message });
      } else {
        const navByDate = new Map(navRes.points.map((p) => [p.obsDate, p.value]));
        const leveragePts: ObservedPointInput[] = [];
        for (const pt of gneRes.points) {
          const nav = navByDate.get(pt.obsDate);
          if (nav && nav > 0) {
            leveragePts.push({ obsDate: pt.obsDate, value: Number((pt.value / nav).toFixed(3)) });
          }
        }
        series.push({
          seriesId: "ofr_hf_gross_leverage",
          provider: "ofr",
          points: sortAndDedupePoints(leveragePts),
          rawKey: navRes.rawKey,
          contentHash: navRes.contentHash,
        });
      }
    } catch (err) {
      const message = `OFR Form PF leverage failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ seriesId: "ofr_hf_gross_leverage", provider: "ofr", message });
      series.push({ seriesId: "ofr_hf_gross_leverage", provider: "ofr", points: [], rawKey: null, contentHash: null, error: message });
    }
  }

  return { series, errors };
}
