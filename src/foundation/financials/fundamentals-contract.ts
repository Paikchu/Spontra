import { ANALYSIS_API_SCHEMA_VERSION } from "../../lib/common.ts";
import type { FiscalPeriodFields } from "../../lib/period.ts";

/**
 * Wire types for the fundamentals resource. Previously these sat in `lib/fundamentals-api.ts`
 * next to the D1 handler; they were moved here unchanged so a consumer — including the Web
 * Worker's client components — can type a response without importing anything that can reach a
 * database binding. `lib/fundamentals-api.ts` re-exports them, so existing imports still resolve.
 */
export const FUNDAMENTALS_API_SCHEMA_VERSION = "fundamentals-api.v1";
export const FUNDAMENTALS_DEFAULT_PERIOD_COUNT = 5;
export const FUNDAMENTALS_MIN_PERIOD_COUNT = 2;
export const FUNDAMENTALS_MAX_PERIOD_COUNT = 12;
export const FUNDAMENTALS_STALE_AFTER_MS = 24 * 60 * 60 * 1_000;

export type PublicFundamentalPeriod = {
  periodType: "3M";
  periodEnd: string;
  currency: string;
} & Partial<FiscalPeriodFields>;

export type PublicFundamentalPoint = {
  periodEnd: string;
  valueDecimal: string | null;
  revision: number | null;
  /** No usable observation for this quarter. */
  missing?: boolean;
  sourceAccession?: string;
  sourceFiledAt?: string;
  releaseUrl?: string;
  derivationFormula?: string;
};

/** A fiscal year's total as the annual report tags it (twelve months, `periodStart`..`periodEnd`). */
export type PublicFundamentalAnnualPoint = { periodStart: string; periodEnd: string; valueDecimal: string; sourceAccession?: string };

export type PublicFundamentalSeries = {
  metricKey: FundamentalMetricKey;
  label: string;
  shortLabel: string;
  category: FundamentalMetricCategory;
  unitFamily: FundamentalUnitFamily;
  unit: string;
  currency: string;
  basis: "reported" | "derived";
  displaySign: FundamentalDisplaySign;
  defaultMark: FundamentalChartMark;
  allowedTransforms: readonly FundamentalTransform[];
  available: boolean;
  points: PublicFundamentalPoint[];
  /** Up to four fiscal years, oldest first, on the cash-flow series shareholder returns are read from; absent elsewhere. */
  annual?: PublicFundamentalAnnualPoint[];
};

/**
 * Why no metric can be shown: `annual_only`, the issuer tags its statements in XBRL only in its annual report (a 20-F
 * filer whose quarterly results come as 6-K exhibits without XBRL); `no_quarterly_values`, none of the concepts the
 * catalogue reads carries a quarterly value.
 */
export type FundamentalsUnavailableReason = "annual_only" | "no_quarterly_values";

export type PublicFundamentalsResponse = {
  apiSchemaVersion: typeof ANALYSIS_API_SCHEMA_VERSION;
  schemaVersion: typeof FUNDAMENTALS_API_SCHEMA_VERSION;
  catalogVersion: "fundamental-metrics.v2";
  /** Actual provider. */
  source: "sec_xbrl" | "sec_filings";
  ticker: string;
  /**
   * `unavailable`: Company Facts holds periods but no income-statement or cash-flow series has a quarterly value, so no
   * metric can be shown; `unavailableReason` says why.
   */
  status: "ready" | "pending" | "unavailable";
  unavailableReason?: FundamentalsUnavailableReason;
  dataVersion: string | null;
  fetchedAt: string | null;
  stale: boolean;
  partial: boolean;
  qualityStatus: "complete" | "partial" | null;
  issueCount: number;
  requestedPeriodCount: number;
  periods: PublicFundamentalPeriod[];
  series: PublicFundamentalSeries[];
  refresh: {
    recommended: boolean;
    /** Where refresh actually happens now: the backend's scheduled sweep and admin endpoint. */
    mode: "backend_scheduled";
  };
};

export type FundamentalMetricCategory =
  | "income_statement"
  | "cash_flow"
  | "balance_sheet"
  | "per_share"
  | "valuation"
  | "ratio";

export type FundamentalUnitFamily = "currency" | "percent" | "per_share" | "shares" | "multiple";

export type FundamentalChartMark = "bar" | "line";

export type FundamentalTransform =
  | "value"
  | "qoq_growth"
  | "yoy_growth"
  | "qoq_change"
  | "yoy_change";

export type FundamentalDisplaySign = "as_reported" | "outflow_magnitude";
export type FundamentalMetricKey = keyof typeof import("./fundamental-metric-catalog.ts").FUNDAMENTAL_METRIC_CATALOG;
