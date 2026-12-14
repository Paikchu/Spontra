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

type AuctionRow = {
  issue_date?: string;
  security_term?: string;
  inflation_index_security?: string;
  bid_to_cover_ratio?: string | number | null;
  indirect_bidder_accepted?: string | number | null;
  comp_accepted?: string | number | null;
};

function parseFiscalUsdBn(raw: string | undefined): number | null {
  if (!raw || raw === "null") return null;
  const val = Number(raw);
  return Number.isFinite(val) && val > 0 ? val / 1000 : null;
}

/** Parses nominal 10Y Treasury Note auction results (excluding TIPS) into Bid-to-Cover and Indirect Bidder share (%). */
export function parseTreasury10yAuctionRows(
  rows: AuctionRow[],
  todayIso: string,
): { btcPoints: ProviderPoint[]; indirectPctPoints: ProviderPoint[] } {
  const btcPoints: ProviderPoint[] = [];
  const indirectPctPoints: ProviderPoint[] = [];
  for (const row of rows) {
    const date = row.issue_date?.slice(0, 10);
    if (!date || date > todayIso) continue;
    if (row.inflation_index_security && !/^no$/i.test(row.inflation_index_security)) continue;

    const btc = Number(row.bid_to_cover_ratio);
    if (Number.isFinite(btc) && btc > 0) {
      btcPoints.push({ date, value: Number(btc.toFixed(3)) });
    }

    const indirect = Number(row.indirect_bidder_accepted);
    const comp = Number(row.comp_accepted);
    if (Number.isFinite(indirect) && Number.isFinite(comp) && comp > 0 && indirect >= 0) {
      const pct = (indirect / comp) * 100;
      if (pct >= 0 && pct <= 100) {
        indirectPctPoints.push({ date, value: Number(pct.toFixed(2)) });
      }
    }
  }
  return {
    btcPoints: sortAndDedupePoints(btcPoints),
    indirectPctPoints: sortAndDedupePoints(indirectPctPoints),
  };
}

/** Fetches US Treasury General Account (TGA) daily cash balance and 10Y nominal auction demand metrics. */
export async function fetchTreasuryFiscalSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - 420 * 86_400_000).toISOString().slice(0, 10);
  const auctionStartDate = new Date(now.getTime() - 1200 * 86_400_000).toISOString().slice(0, 10);

  const tgaDefs = definitions.filter(d => d.providerRef === "tga_balance");
  const auctionDefs = definitions.filter(d => d.providerRef === "auction_10y_btc" || d.providerRef === "auction_10y_indirect_pct");
  const otherDefs = definitions.filter(
    d => d.providerRef !== "tga_balance" && d.providerRef !== "auction_10y_btc" && d.providerRef !== "auction_10y_indirect_pct",
  );

  const results: ProviderSeriesResult[] = otherDefs.map(def => ({
    seriesId: def.seriesId,
    points: [],
    error: `Unsupported Treasury Fiscal ref: ${def.providerRef}`,
  }));

  const fetchTga = async () => {
    if (!tgaDefs.length) return;
    const url = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?filter=record_date:gte:${startDate}&sort=-record_date&page[size]=2000`;
    try {
      const res = await fetch(url, { headers: TREASURY_HEADERS, signal: AbortSignal.timeout(TREASURY_TIMEOUT_MS) });
      if (!res.ok) {
        const msg = `US Treasury TGA HTTP ${res.status}`;
        for (const def of tgaDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
        return;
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
      for (const def of tgaDefs) results.push({ seriesId: def.seriesId, points: sorted });
    } catch (error) {
      const msg = `US Treasury TGA fetch failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const def of tgaDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
    }
  };

  const fetchAuctions = async () => {
    if (!auctionDefs.length) return;
    const url = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query?filter=security_term:eq:10-Year,inflation_index_security:eq:No,issue_date:gte:${auctionStartDate}&sort=-issue_date&page[size]=200`;
    try {
      const res = await fetch(url, { headers: TREASURY_HEADERS, signal: AbortSignal.timeout(TREASURY_TIMEOUT_MS) });
      if (!res.ok) {
        const msg = `US Treasury Auctions HTTP ${res.status}`;
        for (const def of auctionDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
        return;
      }
      const body = (await res.json()) as { data?: AuctionRow[] };
      const parsed = parseTreasury10yAuctionRows(body.data ?? [], todayIso);
      for (const def of auctionDefs) {
        results.push({
          seriesId: def.seriesId,
          points: def.providerRef === "auction_10y_btc" ? parsed.btcPoints : parsed.indirectPctPoints,
        });
      }
    } catch (error) {
      const msg = `US Treasury Auctions fetch failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const def of auctionDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
    }
  };

  await Promise.all([fetchTga(), fetchAuctions()]);
  return results;
}
