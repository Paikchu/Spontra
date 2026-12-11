import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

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
  return Number.isFinite(val) && val > 0 ? val / 1000 : null;
}

/** Fetches US Treasury General Account (TGA) daily operating cash balance in USD billions. */
export async function fetchTreasuryFiscalSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - 420 * 86_400_000).toISOString().slice(0, 10);
  const url = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?filter=record_date:gte:${startDate}&sort=-record_date&page[size]=2000`;

  try {
    const res = await fetch(url, { headers: TREASURY_HEADERS, signal: AbortSignal.timeout(TREASURY_TIMEOUT_MS) });
    if (!res.ok) {
      const msg = `US Treasury TGA HTTP ${res.status}`;
      return definitions.map(def => ({ seriesId: def.seriesId, points: [], error: msg }));
    }
    const body = (await res.json()) as { data?: FiscalRow[] };
    const byDate = new Map<string, { closing?: number; opening?: number }>();
    for (const row of body.data ?? []) {
      const date = row.record_date;
      if (!date || date > todayIso) continue;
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

    const points: ProviderPoint[] = [];
    for (const [date, vals] of byDate.entries()) {
      const value = vals.closing ?? vals.opening;
      if (value !== undefined && Number.isFinite(value)) {
        points.push({ date, value: Number(value.toFixed(3)) });
      }
    }
    const sorted = sortAndDedupePoints(points);
    return definitions.map(def => ({ seriesId: def.seriesId, points: sorted }));
  } catch (error) {
    const msg = `US Treasury TGA fetch failed: ${error instanceof Error ? error.message : String(error)}`;
    return definitions.map(def => ({ seriesId: def.seriesId, points: [], error: msg }));
  }
}
