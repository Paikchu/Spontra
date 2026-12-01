import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
  type SeriesBatchOutput,
} from "./types.ts";

const CFTC_TIMEOUT_MS = 14_000;

const TFF_CONTRACTS: Array<{ seriesId: string; code: string }> = [
  { seriesId: "cftc_es_lev_net", code: "13874A" },
  { seriesId: "cftc_nq_lev_net", code: "209742" },
  { seriesId: "cftc_2y_lev_net", code: "042601" },
  { seriesId: "cftc_5y_lev_net", code: "044601" },
  { seriesId: "cftc_10y_lev_net", code: "043602" },
  { seriesId: "cftc_dxy_lev_net", code: "098662" },
  { seriesId: "cftc_btc_lev_net", code: "133741" },
];

const DISAGG_CONTRACTS: Array<{ seriesId: string; code: string }> = [
  { seriesId: "cftc_gold_mm_net", code: "088691" },
  { seriesId: "cftc_wti_mm_net", code: "067651" },
  { seriesId: "cftc_copper_mm_net", code: "085692" },
];

type TffRow = {
  cftc_contract_market_code?: string;
  report_date_as_yyyy_mm_dd?: string;
  lev_money_positions_long?: string;
  lev_money_positions_short?: string;
};

type DisaggRow = {
  cftc_contract_market_code?: string;
  report_date_as_yyyy_mm_dd?: string;
  m_money_positions_long_all?: string;
  m_money_positions_short_all?: string;
};

export async function fetchCftcSeries(
  enabledSeries: Set<string>,
  appToken: string | undefined,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  const series: SeriesBatchOutput[] = [];
  const errors: ProviderSyncError[] = [];
  const headers: Record<string, string> = { accept: "application/json" };
  if (appToken?.trim()) headers["X-App-Token"] = appToken.trim();
  const startIso = new Date(Date.now() - 420 * 86_400_000).toISOString().slice(0, 10);

  // 1. Traders in Financial Futures (TFF) Combined (`yw9f-hn96`)
  const activeTff = TFF_CONTRACTS.filter((c) => enabledSeries.has(c.seriesId));
  if (activeTff.length) {
    const codes = activeTff.map((c) => `'${c.code}'`).join(",");
    const qs = new URLSearchParams({
      $select: "cftc_contract_market_code,contract_market_name,report_date_as_yyyy_mm_dd,lev_money_positions_long,lev_money_positions_short",
      $where: `cftc_contract_market_code in(${codes}) AND report_date_as_yyyy_mm_dd >= '${startIso}'`,
      $order: "report_date_as_yyyy_mm_dd DESC",
      $limit: "1000",
    });
    const url = `https://publicreporting.cftc.gov/resource/yw9f-hn96.json?${qs.toString()}`;
    try {
      const res = await fetcher(url, { headers, signal: AbortSignal.timeout(CFTC_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw("cftc/tff-combined.json", rawText);
      const rows = JSON.parse(rawText) as TffRow[];
      const grouped = new Map<string, ObservedPointInput[]>();
      for (const row of rows) {
        const code = row.cftc_contract_market_code?.trim();
        const date = row.report_date_as_yyyy_mm_dd?.slice(0, 10);
        const longPos = Number(row.lev_money_positions_long);
        const shortPos = Number(row.lev_money_positions_short);
        if (!code || !date || !Number.isFinite(longPos) || !Number.isFinite(shortPos)) continue;
        const list = grouped.get(code) ?? [];
        list.push({ obsDate: date, value: longPos - shortPos });
        grouped.set(code, list);
      }
      for (const target of activeTff) {
        series.push({
          seriesId: target.seriesId,
          provider: "cftc",
          points: sortAndDedupePoints(grouped.get(target.code) ?? []),
          rawKey: archived.key,
          contentHash: archived.contentHash,
        });
      }
    } catch (err) {
      const message = `CFTC TFF fetch failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ provider: "cftc", message });
      for (const target of activeTff) {
        series.push({ seriesId: target.seriesId, provider: "cftc", points: [], rawKey: null, contentHash: null, error: message });
      }
    }
  }

  // 2. Disaggregated Futures Combined (`kh3c-gbw2`)
  const activeDisagg = DISAGG_CONTRACTS.filter((c) => enabledSeries.has(c.seriesId));
  if (activeDisagg.length) {
    const codes = activeDisagg.map((c) => `'${c.code}'`).join(",");
    const qs = new URLSearchParams({
      $select: "cftc_contract_market_code,contract_market_name,report_date_as_yyyy_mm_dd,m_money_positions_long_all,m_money_positions_short_all",
      $where: `cftc_contract_market_code in(${codes}) AND report_date_as_yyyy_mm_dd >= '${startIso}'`,
      $order: "report_date_as_yyyy_mm_dd DESC",
      $limit: "800",
    });
    const url = `https://publicreporting.cftc.gov/resource/kh3c-gbw2.json?${qs.toString()}`;
    try {
      const res = await fetcher(url, { headers, signal: AbortSignal.timeout(CFTC_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawText = await res.text();
      const archived = await writeRaw("cftc/disaggregated-combined.json", rawText);
      const rows = JSON.parse(rawText) as DisaggRow[];
      const grouped = new Map<string, ObservedPointInput[]>();
      for (const row of rows) {
        const code = row.cftc_contract_market_code?.trim();
        const date = row.report_date_as_yyyy_mm_dd?.slice(0, 10);
        const longPos = Number(row.m_money_positions_long_all);
        const shortPos = Number(row.m_money_positions_short_all);
        if (!code || !date || !Number.isFinite(longPos) || !Number.isFinite(shortPos)) continue;
        const list = grouped.get(code) ?? [];
        list.push({ obsDate: date, value: longPos - shortPos });
        grouped.set(code, list);
      }
      for (const target of activeDisagg) {
        series.push({
          seriesId: target.seriesId,
          provider: "cftc",
          points: sortAndDedupePoints(grouped.get(target.code) ?? []),
          rawKey: archived.key,
          contentHash: archived.contentHash,
        });
      }
    } catch (err) {
      const message = `CFTC Disaggregated fetch failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push({ provider: "cftc", message });
      for (const target of activeDisagg) {
        series.push({ seriesId: target.seriesId, provider: "cftc", points: [], rawKey: null, contentHash: null, error: message });
      }
    }
  }

  return { series, errors };
}
