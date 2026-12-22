import type { SecFiling } from "../../../foundation/sec-archive/filing-types.ts";
export type { SecFiling };

export type SecSummaryImportance = "high" | "medium" | "low";

export type SecEventCategory = "earnings_update" | "guidance" | "m&a" | "executive" | "legal" | "other";

export type FilingOverallSignal = {
  direction: "up" | "down";
  strength: 1 | 2 | 3;
};

export type FilingHighlightSignal = "positive" | "negative" | "risk" | "neutral";

export type FilingCardHighlight = {
  signal: FilingHighlightSignal;
  text: string;
  sourceIds?: string[];
};

export type SecSummaryBullet = {
  label: string;
  detail: string;
  importance: SecSummaryImportance;
};

export type SecFilingSummary = {
  ticker: string;
  form: string;
  filingDate: string;
  accessionNumber: string;
  headline: string;
  bullets: SecSummaryBullet[];
  overallSignal?: FilingOverallSignal | null;
  highlights?: FilingCardHighlight[];
  analystView: string;
  /** Event filings only: what kind of 8-K/6-K this is. */
  eventCategory?: SecEventCategory;
  report?: string;
  version?: number;
  /** Who wrote the summary: "filing" is the document's own statement; model summaries record their provider ("deepseek" | "openrouter"); "error" marks a failed run. */
  source: "claude" | "deepseek" | "openrouter" | "filing" | "error" | "external";
  generatedAt: string;
  error?: string;
};

export type SecFilingWithSummary = SecFiling & {
  summary: SecFilingSummary | null;
};

/** Fiscal focus explicitly reported in SEC DEI, independent of analysis text. */
export type SecFiscalPeriod = {
  fiscalYear: number;
  fiscalPeriod: "FY" | "Q1" | "Q2" | "Q3" | "Q4" | "H1" | "H2" | "M9";
  periodEnd: string;
  source: "sec_dei" | "ai_source_review";
  evidenceQuote?: string;
  conflictExplanation?: string;
  sourceAccession: string;
  sourceUrl: string;
};
