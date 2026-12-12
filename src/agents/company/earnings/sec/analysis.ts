import {
  SEC_CANONICAL_SERIES_IDS,
  hashString,
  type SecCanonicalSeriesId,
  type HistoricalObservation,
  type SecHistorySeries,
  type SecHistorySnapshot,
} from "../../../../foundation/financials/fundamentals/sec-history-types.ts";
export {
  SEC_CANONICAL_SERIES_IDS,
  hashString,
  type SecCanonicalSeriesId,
  type HistoricalObservation,
  type SecHistorySeries,
  type SecHistorySnapshot,
};

export const SEC_ANALYSIS_SCHEMA_VERSION = "sec-analysis.v4";

export type CompanyMemoryStatus = "provisional" | "active" | "stale" | "resolved" | "contradicted" | "superseded" | "rejected";

export type CompanyMemoryItem = {
  memoryId: string;
  ticker: string;
  kind: "fact" | "judgment";
  topicKey: string;
  statement: string;
  status: CompanyMemoryStatus;
  materialityScore: number;
  confidence: "high" | "medium" | "low";
  evidenceIds: string[];
  firstSeenPeriod: string;
  lastConfirmedPeriod: string;
  horizon?: string;
  nextTest?: string;
  falsifier?: string;
  duePeriod?: string;
  sourceJobIds?: string[];
};

export function buildPeriodIdentity(ticker: string, form: string, reportDate: string): { periodId: string; periodScope: "quarter" | "annual" } {
  const periodScope = form.startsWith("10-K") || form.startsWith("20-F") || form.startsWith("40-F") ? "annual" : "quarter";
  return {
    periodId: `${ticker}:${reportDate}:${periodScope}`,
    periodScope,
  };
}
