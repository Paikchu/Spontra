import { readFiscalFocus, type PublicSecFiling } from "../../foundation/sec-filings/index.ts";
import { TICKER_PATTERN } from "../../foundation/financials/runtime/policy.ts";
import { AnalysisRequestError } from "../../lib/errors.ts";
import type { IssuerCalendar } from "../../lib/fiscal-label.ts";
import type { Locale } from "../../lib/locale.ts";

export function requireTicker(raw: string): string {
  const ticker = raw.trim().toUpperCase();
  if (!TICKER_PATTERN.test(ticker)) {
    throw new AnalysisRequestError("INVALID_TICKER", "Invalid ticker");
  }
  return ticker;
}

export async function readIssuerCalendar(
  db: D1Database,
  ticker: string,
  options: { includeNames?: boolean } = {},
): Promise<IssuerCalendar> {
  const map = await readFiscalFocus(db, ticker, options).catch(() => null);
  return map?.issuers.get(ticker.trim().toUpperCase()) ?? {
    fiscalYearEndMonth: null,
    name: null,
    annualForm: null,
  };
}

/** Translation system removed; returns value as-is. */
export async function translateResource<T>(
  _db: D1Database,
  _locale: Locale | null,
  _kind: string,
  _ticker: string,
  value: T,
): Promise<T> {
  return value;
}

export function withoutSummary(filing: PublicSecFiling): PublicSecFiling {
  return {
    ...filing,
    summary: null,
    publicationId: null,
    publicationTitle: null,
    publicationSummary: null,
    publishedAt: null,
    analysisStatus: "not_collected",
  };
}
