import { readYahooChart, yahooChartUrl } from "../../../foundation/financials/market/yahoo.ts";
import { readEventsResponse } from "../../company/earnings/index.ts";
import { readValuationResponse } from "../../company/valuation/index.ts";
import { readLatestSnapshot as readLatestCapitalFlowSnapshot } from "../../market/capital-flow/index.ts";
import { readLatestMacroSnapshotRecord } from "../../market/macro/index.ts";
import type { PortfolioMarketContext, PortfolioResearchLink } from "./contract.ts";
import { normalizeSymbolTicker, type TickerEnrichment } from "./engine.ts";

const FALLBACK_RATES_TO_USD: Record<string, number> = {
  USD: 1,
  CAD: 0.72,
  EUR: 1.08,
  GBP: 1.27,
  HKD: 0.128,
  JPY: 0.0067,
  CNY: 0.138,
  SGD: 0.74,
  AUD: 0.65,
  CHF: 1.13,
  TWD: 0.031,
};

export async function resolveFxRatesToBase(
  currencies: Iterable<string>,
  baseCurrency: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, number>> {
  const base = baseCurrency.trim().toUpperCase() || "USD";
  const unique = [...new Set([...currencies].map((c) => c.trim().toUpperCase()).filter((c) => c && c !== base))];
  const out: Record<string, number> = { [base]: 1 };
  if (!unique.length) return out;

  const baseUsdRate = FALLBACK_RATES_TO_USD[base] ?? 1;
  await Promise.all(
    unique.map(async (cur) => {
      const pair = `${cur}${base}=X`;
      try {
        const chart = await readYahooChart(yahooChartUrl(pair, { range: "5d", interval: "1d" }), fetcher, new Date());
        const last = chart?.points.at(-1)?.close;
        if (typeof last === "number" && Number.isFinite(last) && last > 0) {
          out[cur] = last;
          return;
        }
      } catch {
        // Fall through to static table
      }
      const curUsd = FALLBACK_RATES_TO_USD[cur] ?? 1;
      out[cur] = Math.round((curUsd / baseUsdRate) * 10000) / 10000;
    }),
  );

  return out;
}

export async function readPortfolioMarketContext(db: D1Database | undefined): Promise<PortfolioMarketContext> {
  if (!db) {
    return {
      macroRegime: null,
      macroAsOf: null,
      capitalFlowRegime: null,
      capitalFlowAsOf: null,
    };
  }
  const [macro, capitalFlow] = await Promise.all([
    readLatestMacroSnapshotRecord(db).catch(() => null),
    readLatestCapitalFlowSnapshot(db).catch(() => null),
  ]);
  return {
    macroRegime: macro?.regime ?? null,
    macroAsOf: macro?.asOf ?? null,
    capitalFlowRegime: capitalFlow?.regime ?? null,
    capitalFlowAsOf: capitalFlow?.asOf ?? null,
  };
}

export async function loadPortfolioTickerEnrichments(
  db: D1Database | undefined,
  rawTickers: string[],
): Promise<Record<string, TickerEnrichment>> {
  if (!db) return {};
  const tickers = [...new Set(rawTickers.map(normalizeSymbolTicker).filter((t) => /^[A-Z][A-Z0-9.-]{0,11}$/.test(t)))].slice(0, 80);
  if (!tickers.length) return {};

  const placeholders = tickers.map(() => "?").join(", ");
  const [coveredRows, sectorRows, filingRows] = await Promise.all([
    db.prepare(`SELECT ticker FROM valuation_current WHERE ticker IN (${placeholders}) AND version_id IS NOT NULL`)
      .bind(...tickers)
      .all<{ ticker: string }>()
      .catch(() => ({ results: [] as Array<{ ticker: string }> })),
    db.prepare(`SELECT ticker, sectors FROM sec_business_units WHERE ticker IN (${placeholders})`)
      .bind(...tickers)
      .all<{ ticker: string; sectors: string }>()
      .catch(() => ({ results: [] as Array<{ ticker: string; sectors: string }> })),
    db.prepare(
      `SELECT ticker, form, filing_date FROM sec_filings
       WHERE ticker IN (${placeholders})
       ORDER BY filing_date DESC`,
    )
      .bind(...tickers)
      .all<{ ticker: string; form: string; filing_date: string }>()
      .catch(() => ({ results: [] as Array<{ ticker: string; form: string; filing_date: string }> })),
  ]);

  const coveredSet = new Set(coveredRows.results.map((r) => r.ticker));
  const sectorMap = new Map<string, string>();
  for (const row of sectorRows.results) {
    if (sectorMap.has(row.ticker)) continue;
    try {
      const parsed = JSON.parse(row.sectors) as unknown;
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].trim()) {
        sectorMap.set(row.ticker, parsed[0].trim());
      }
    } catch {
      // Ignore malformed sector JSON
    }
  }

  const latestFilingMap = new Map<string, { form: string; filingDate: string }>();
  for (const row of filingRows.results) {
    if (!latestFilingMap.has(row.ticker)) {
      latestFilingMap.set(row.ticker, { form: row.form, filingDate: row.filing_date });
    }
  }

  const out: Record<string, TickerEnrichment> = {};
  await Promise.all(
    tickers.map(async (ticker) => {
      const isCovered = coveredSet.has(ticker);
      const filing = latestFilingMap.get(ticker) ?? null;
      let researchLink: PortfolioResearchLink | null = null;
      if (isCovered || filing) {
        const [valuation, events] = await Promise.all([
          isCovered ? readValuationResponse(db, ticker).catch(() => null) : Promise.resolve(null),
          isCovered ? readEventsResponse(db, ticker).catch(() => null) : Promise.resolve(null),
        ]);
        const fair = valuation?.report?.model?.fairValueRange;
        const priceGuide = valuation?.priceGuide;
        const recentEvent = events?.events?.events?.[0];
        researchLink = {
          covered: isCovered,
          valuationVerdict: valuation?.report?.verdict ?? null,
          valuationStatus: valuation?.availability ?? null,
          pricePosition: priceGuide?.status === "available" ? priceGuide.position : null,
          gapToBasePct:
            priceGuide?.status === "available"
              ? Math.round(priceGuide.gapToBase * 1000) / 10
              : null,
          fairValueLow: fair && fair.status === "available" ? fair.low : null,
          fairValueBase: fair && fair.status === "available" ? fair.base : null,
          fairValueHigh: fair && fair.status === "available" ? fair.high : null,
          latestFilingForm: filing?.form ?? null,
          latestFilingDate: filing?.filingDate ?? null,
          recentEventTitle: recentEvent?.title ?? null,
        };
      }
      out[ticker] = {
        ticker,
        sector: sectorMap.get(ticker) ?? null,
        beta: null,
        researchLink,
      };
    }),
  );

  return out;
}
