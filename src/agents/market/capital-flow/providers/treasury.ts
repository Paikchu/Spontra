import {
  sortAndDedupePoints,
  type ObservedPointInput,
  type ProviderSyncError,
  type ProviderSyncResult,
  type RawArchiveWriter,
} from "./types.ts";

const TREASURY_TIMEOUT_MS = 12_000;
const TREASURY_HEADERS = {
  accept: "application/json",
  "user-agent": "spontra-analysis/1.0",
} as const;

type FiscalRow = {
  record_date?: string;
  account_type?: string;
  close_today_bal?: string;
  open_today_bal?: string;
};

function parseFiscalUsdBn(raw: string | undefined): number | null {
  if (!raw || raw === "null") return null;
  const val = Number(raw);
  return Number.isFinite(val) && val > 0 ? val / 1000 : null; // USD Millions -> USD Billions
}

export async function fetchTreasurySeries(
  enabledSeries: Set<string>,
  writeRaw: RawArchiveWriter,
  fetcher: typeof fetch = fetch,
): Promise<ProviderSyncResult> {
  if (!enabledSeries.has("us_tga_balance")) return { series: [], errors: [] };

  const startDate = new Date(Date.now() - 420 * 86_400_000).toISOString().slice(0, 10);
  const url = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?filter=record_date:gte:${startDate}&sort=-record_date&page[size]=2000`;
  const errors: ProviderSyncError[] = [];

  try {
    const res = await fetcher(url, { headers: TREASURY_HEADERS, signal: AbortSignal.timeout(TREASURY_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawText = await res.text();
    const archived = await writeRaw("treasury/tga-operating-cash.json", rawText);
    const body = JSON.parse(rawText) as { data?: FiscalRow[] };

    const byDate = new Map<string, { closing?: number; opening?: number }>();
    for (const row of body.data ?? []) {
      const date = row.record_date;
      if (!date) continue;
      const acct = row.account_type ?? "";
      if (!/Treasury General Account|TGA/i.test(acct)) continue;
      const closeBn = parseFiscalUsdBn(row.close_today_bal);
      const openBn = parseFiscalUsdBn(row.open_today_bal);
      const effectiveBn = closeBn ?? openBn;
      if (effectiveBn === null) continue;

      const current = byDate.get(date) ?? {};
      if (/Closing Balance/i.test(acct)) {
        current.closing = effectiveBn;
      } else if (/Opening Balance/i.test(acct)) {
        current.opening = effectiveBn;
      } else if (current.closing === undefined) {
        current.closing = effectiveBn;
      }
      byDate.set(date, current);
    }

    const points: ObservedPointInput[] = [];
    for (const [obsDate, vals] of byDate.entries()) {
      const value = vals.closing ?? vals.opening;
      if (value !== undefined && Number.isFinite(value)) {
        points.push({ obsDate, value: Number(value.toFixed(3)) });
      }
    }

    return {
      series: [{
        seriesId: "us_tga_balance",
        provider: "treasury",
        points: sortAndDedupePoints(points),
        rawKey: archived.key,
        contentHash: archived.contentHash,
      }],
      errors,
    };
  } catch (err) {
    const message = `US Treasury TGA fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    errors.push({ seriesId: "us_tga_balance", provider: "treasury", message });
    return {
      series: [{
        seriesId: "us_tga_balance",
        provider: "treasury",
        points: [],
        rawKey: null,
        contentHash: null,
        error: message,
      }],
      errors,
    };
  }
}
