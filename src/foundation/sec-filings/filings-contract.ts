import type { FilingCardHighlight, FilingHighlightSignal, FilingOverallSignal, SecFilingSummary, SecFiscalPeriod } from "./report-contract.ts";
import { ANALYSIS_API_SCHEMA_VERSION } from "../../lib/common.ts";

export type { FilingCardHighlight, FilingHighlightSignal, FilingOverallSignal };

export type PublicAnalysisStatus = "complete" | "partial" | "processing" | "not_collected";
export type AnalysisRunState = "none" | "queued" | "running" | "failed" | "succeeded" | "unknown";

export type AnalysisRunSummary = {
  state: AnalysisRunState;
  updatedAt: string | null;
  errorCode: string | null;
};

export type PublicSecFiling = {
  fiscalPeriod?: SecFiscalPeriod | null;
  fiscalYearEndMonth?: number | null;
  isEarningsReport?: boolean;
  accessionNumber: string;
  ticker: string;
  companyName: string;
  form: string;
  filingDate: string;
  reportDate: string;
  description: string;
  summary: SecFilingSummary | null;
  analysisStatus: PublicAnalysisStatus;
  reportVersion: string | null;
  /** New v2 ResearchAgent Markdown publication ID when analyzed. */
  publicationId?: string | null;
  publicationTitle?: string | null;
  publicationSummary?: string | null;
  publishedAt?: string | null;
  edgarUrl: string;
  documentUrl: string;
  provenance: "sec_edgar";
  periodId: string | null;
  analysisSchemaVersion: string | null;
  contentRevision: string | null;
  analysisRun: AnalysisRunSummary;
};

export type PublicFilingCompany = { ticker: string; name: string; cik: string };

export type PublicFilingPage = {
  apiSchemaVersion: typeof ANALYSIS_API_SCHEMA_VERSION;
  ticker: string;
  company: PublicFilingCompany | null;
  filings: PublicSecFiling[];
  nextCursor: string | null;
  total: number | null;
  syncedAt: string | null;
};

export type PublicFilingDetail = {
  apiSchemaVersion: typeof ANALYSIS_API_SCHEMA_VERSION;
  ticker: string;
  company: PublicFilingCompany | null;
  filing: PublicSecFiling;
  reportAvailable: boolean;
  publicationId?: string | null;
};

export const ANALYSIS_FILING_PAGE_DEFAULT_LIMIT = 20;
export const ANALYSIS_FILING_PAGE_MAX_LIMIT = 50;
