import { readYahooChart, yahooChartUrl } from "../../../foundation/financials/market/yahoo.ts";
import { readEventsResponse } from "../../company/earnings/reader.ts";
import { readValuationResponse } from "../../company/valuation/index.ts";
import {
  hydrateMacroSignalsFromSnapshot,
  readLatestMacroSnapshotRecord,
} from "../../market/macro/index.ts";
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

const FX_CACHE_TTL_MS = 15 * 60_000;
const FX_CACHE_MAX_ENTRIES = 64;
const fxRateIsolateCache = new Map<string, { rate: number; expiresAt: number }>();

function setFxIsolateCache(key: string, rate: number, nowMs: number): void {
  if (fxRateIsolateCache.size >= FX_CACHE_MAX_ENTRIES) {
    const oldest = fxRateIsolateCache.keys().next().value;
    if (oldest) fxRateIsolateCache.delete(oldest);
  }
  fxRateIsolateCache.set(key, { rate, expiresAt: nowMs + FX_CACHE_TTL_MS });
}

export async function resolveFxRatesToBase(
  currencies: Iterable<string>,
  baseCurrency: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, number>> {
  const base = baseCurrency.trim().toUpperCase() || "USD";
  const unique = [...new Set([...currencies].map((c) => c.trim().toUpperCase()).filter((c) => c && c !== base))];
  const out: Record<string, number> = { [base]: 1 };
  if (!unique.length) return out;

  const useIsolateCache = fetcher === fetch;
  const nowMs = Date.now();
  const pending: string[] = [];

  for (const cur of unique) {
    const cacheKey = `${cur}:${base}`;
    if (useIsolateCache) {
      const cached = fxRateIsolateCache.get(cacheKey);
      if (cached && cached.expiresAt > nowMs) {
        out[cur] = cached.rate;
        continue;
      }
    }
    pending.push(cur);
  }

  if (!pending.length) return out;

  const baseUsdRate = FALLBACK_RATES_TO_USD[base] ?? 1;
  await Promise.all(
    pending.map(async (cur) => {
      const pair = `${cur}${base}=X`;
      try {
        const chart = await readYahooChart(yahooChartUrl(pair, { range: "5d", interval: "1d" }), fetcher, new Date());
        const last = chart?.points.at(-1)?.close;
        if (typeof last === "number" && Number.isFinite(last) && last > 0) {
          out[cur] = last;
          if (useIsolateCache) {
            setFxIsolateCache(`${cur}:${base}`, last, nowMs);
          }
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
      liquidityRegime: null,
    };
  }
  const macro = await readLatestMacroSnapshotRecord(db).catch(() => null);
  if (!macro) {
    return {
      macroRegime: null,
      macroAsOf: null,
      liquidityRegime: null,
    };
  }
  const hydrated = hydrateMacroSignalsFromSnapshot({
    asOf: macro.asOf,
    summary: macro.summary,
    valuationPack: macro.valuationPack,
  });
  const curve = hydrated.yieldCurveAnalysis;
  const slope10y2y =
    macro.valuationPack.discountAnchors.curveSlope10y2yBps
    ?? curve?.spreads.find((s) => s.pair === "10Y-2Y")?.spreadBps
    ?? null;
  const slope10y3m =
    macro.valuationPack.discountAnchors.curveSlope10y3mBps
    ?? curve?.spreads.find((s) => s.pair === "10Y-3M")?.spreadBps
    ?? null;
  const isInverted = curve?.isInverted
    ?? ((slope10y2y !== null && slope10y2y < 0) || (slope10y3m !== null && slope10y3m < 0));
  const rawSignals = hydrated.signals;
  const activeMacroSignals = rawSignals
    .filter((s) => s.active || s.severity !== "normal")
    .slice(0, 6)
    .map((s) => ({
      signalId: s.signalId,
      category: s.category,
      severity: s.severity,
      transition: s.transition,
      titleZh: s.titleZh,
      summaryZh: s.summaryZh,
      whatItMeansZh: s.whatItMeansZh,
      portfolioImpactZh: s.portfolioImpactZh,
      valuationImpactZh: s.valuationImpactZh,
      portfolioStance: s.portfolioStance,
    }));

  return {
    macroRegime: macro.regime,
    macroAsOf: macro.asOf,
    liquidityRegime: macro.summary.liquidityRegime ?? null,
    yieldCurveStatus: curve?.status ?? null,
    yieldCurveInverted: isInverted,
    curveSlope10y2yBps: slope10y2y,
    curveSlope10y3mBps: slope10y3m,
    curveInversionDays: curve?.inversionDurationDays ?? null,
    yieldCurveHeadlineZh: curve?.headlineZh ?? null,
    yieldCurveWhatItMeansZh: curve?.whatItMeansZh ?? null,
    yieldCurvePortfolioImpactZh: curve?.portfolioImpactZh ?? null,
    yieldCurveValuationImpactZh: curve?.valuationImpactZh ?? null,
    ...(activeMacroSignals.length ? { activeMacroSignals } : {}),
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
  const coveredStmt = db
    .prepare(`SELECT ticker FROM valuation_current WHERE ticker IN (${placeholders}) AND version_id IS NOT NULL`)
    .bind(...tickers);
  const sectorStmt = db
    .prepare(`SELECT ticker, sectors FROM sec_business_units WHERE ticker IN (${placeholders})`)
    .bind(...tickers);
  const filingStmt = db
    .prepare(
      `SELECT ticker, form, filing_date
       FROM (
         SELECT ticker, form, filing_date,
                ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY filing_date DESC, accession_number DESC) AS rn
         FROM sec_filings
         WHERE ticker IN (${placeholders})
       )
       WHERE rn = 1`,
    )
    .bind(...tickers);

  let coveredResults: Array<{ ticker: string }> = [];
  let sectorResults: Array<{ ticker: string; sectors: string }> = [];
  let filingResults: Array<{ ticker: string; form: string; filing_date: string }> = [];

  try {
    const [coveredRes, sectorRes, filingRes] = await db.batch([coveredStmt, sectorStmt, filingStmt]);
    coveredResults = (coveredRes?.results ?? []) as Array<{ ticker: string }>;
    sectorResults = (sectorRes?.results ?? []) as Array<{ ticker: string; sectors: string }>;
    filingResults = (filingRes?.results ?? []) as Array<{ ticker: string; form: string; filing_date: string }>;
  } catch {
    const [coveredRes, sectorRes, filingRes] = await Promise.all([
      coveredStmt.all<{ ticker: string }>().catch(() => ({ results: [] as Array<{ ticker: string }> })),
      sectorStmt.all<{ ticker: string; sectors: string }>().catch(() => ({ results: [] as Array<{ ticker: string; sectors: string }> })),
      filingStmt.all<{ ticker: string; form: string; filing_date: string }>().catch(() => ({ results: [] as Array<{ ticker: string; form: string; filing_date: string }> })),
    ]);
    coveredResults = coveredRes.results;
    sectorResults = sectorRes.results;
    filingResults = filingRes.results;
  }

  const coveredSet = new Set(coveredResults.map((r) => r.ticker));
  const sectorMap = new Map<string, string>();
  for (const row of sectorResults) {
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
  for (const row of filingResults) {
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
