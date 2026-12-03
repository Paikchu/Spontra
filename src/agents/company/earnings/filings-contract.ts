import type { FilingCardHighlight, FilingHighlightSignal, FilingOverallSignal, SecFilingWithSummary } from "./report-contract.ts";
import { ANALYSIS_API_SCHEMA_VERSION } from "../../../lib/common.ts";

export type { FilingCardHighlight, FilingHighlightSignal, FilingOverallSignal };

/**
 * Wire types for the filing resources. They live here rather than beside the D1 query code so the
 * Web Worker — and any other consumer — can depend on the shape without dragging a repository, a
 * database binding, or the analysis executor along with it.
 */

/**
 * Unchanged from the pre-refactor contract, and deliberately so: existing readers branch on these
 * four values. It describes the **published report**, not the latest run — `analysisRun` below is
 * where a queued/failed execution shows up.
 */
export type PublicAnalysisStatus = "complete" | "partial" | "processing" | "not_collected";

/**
 * The latest analysis execution known for a resource, kept separate from the published result so
 * the six situations in §4.4 of the refactor brief stay distinguishable:
 *
 * - `none` — the backend looked and there is genuinely no execution history.
 * - `queued` / `running` — an execution is in flight.
 * - `failed` — an execution ran and did not finish. Never collapsed into `none`.
 * - `succeeded` — the newest execution finished and published.
 * - `unknown` — run history could not be read. Absence of knowledge, not knowledge of absence.
 */
export type AnalysisRunState = "none" | "queued" | "running" | "failed" | "succeeded" | "unknown";

export type AnalysisRunSummary = {
  state: AnalysisRunState;
  /** When that run last changed state. Null when unknown or when there is no run. */
  updatedAt: string | null;
  /** A short machine code, never a provider message or trace. Null unless the run failed. */
  errorCode: string | null;
};

export type ReportTopicKind = "earnings" | "event";

export type FilingReportSourceRef = {
  sourceId?: string;
  accessionNumber?: string | null;
  form: string;
  filingDate: string;
  disclosureKind:
    | "earnings-release"
    | "periodic-report"
    | "amendment"
    | "non-earnings-event"
    | "transcript"
    | "web-research"
    | "external-document"
    | "news";
  title?: string | null;
  edgarUrl?: string;
  url?: string;
  /** Which Artifact version first incorporated or verified this source. */
  incorporatedInVersion?: number | null;
  checkedAt?: string | null;
};

export type FilingReportBundleMeta = {
  topicId: string;
  topicKind: ReportTopicKind;
  title?: string | null;
  status?: "active" | "closed";
  version: number;
  artifactSubject: string;
  periodEnd: string;
  fiscalPeriod: string | null;
  canonicalAccession: string;
  sources: FilingReportSourceRef[];
  updatedAt?: string | null;
  headline?: string | null;
  overallSignal?: FilingOverallSignal | null;
  highlights?: FilingCardHighlight[];
  reportText?: string | null;
};

export type PublicSecFiling = {
  fiscalPeriod?: import("./report-contract.ts").SecFiscalPeriod | null;
  /** The month the issuer's fiscal year ends in, from its submissions or its latest annual report; null when neither says. */
  fiscalYearEndMonth?: number | null;
  /** True when this record represents a backend-merged quarterly/annual earnings report. */
  isEarningsReport?: boolean;
  /** Quarter-aggregated multi-source report metadata when this filing belongs to an earnings quarter bundle. */
  reportBundle?: FilingReportBundleMeta | null;
  accessionNumber: string;
  ticker: string;
  companyName: string;
  form: string;
  filingDate: string;
  reportDate: string;
  description: string;
  summary: SecFilingWithSummary["summary"];
  analysis: SecFilingWithSummary["analysis"];
  analysisStatus: PublicAnalysisStatus;
  reportVersion: string | null;
  edgarUrl: string;
  documentUrl: string;
  /** Added by the backend refactor. Everything below is additive; nothing above changed. */
  provenance: "sec_edgar";
  /** Reporting period the structured report belongs to, or null for a summary-only filing. */
  periodId: string | null;
  /** The `<analysis schema>` half of `reportVersion`. */
  analysisSchemaVersion: string | null;
  /** The content-hash half of `reportVersion` — which revision of the report this is. */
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
  /** Counted on the first page only; a later page reports null and the client keeps what it has. */
  total: number | null;
  checkedAt: string | null;
};

export type PublicFilingDetail = {
  apiSchemaVersion: typeof ANALYSIS_API_SCHEMA_VERSION;
  ticker: string;
  company: PublicFilingCompany | null;
  filing: PublicSecFiling;
  /** The filing's report as a composed artifact, when there is one (docs/analysis-html-artifact.md). */
  artifact?: import("../../../foundation/publishing/artifact-contract.ts").PublishedArtifact | null;
  /** Published and superseded artifact editions available for historical inspection. */
  artifactVersions?: import("../../../foundation/publishing/artifact-contract.ts").PublishedArtifactVersionSummary[];
};

/** Bounds the backend enforces on a filing page request. Published so consumers can page safely. */
export const ANALYSIS_FILING_PAGE_DEFAULT_LIMIT = 20;
export const ANALYSIS_FILING_PAGE_MAX_LIMIT = 50;

/**
 * A filing as a reading surface lists it: the period it reports, what the analysis concluded, the
 * verified key figures with their comparisons, and where the original is. Built by a consumer from
 * `PublicSecFiling`; it carries labels, not raw metric keys, so a page renders it without the
 * Spontra Analysis's formatting rules.
 */
export type PublicFilingDigest = {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate: string;
  /** The reporting period end for a periodic filing or an earnings group; null for a standalone event. */
  periodEnd: string | null;
  /** Issuer quarter ("2027 财年 Q2" / "FY27 Q2") or the undated-quarter phrase. Null for an event. */
  periodLabel: string | null;
  fiscalYear?: number | null;
  fiscalQuarter?: 1 | 2 | 3 | 4 | null;
  fiscalYearEndMonth?: number | null;
  labelSource?: "xbrl" | "derived" | "unknown";
  date: string;
  headline: string;
  bullets: Array<{ label: string; detail: string; importance: "high" | "medium" | "low" }>;
  analystView: string;
  /** The short supplementary analysis, when the summary carries one. */
  warnings: string[];
  generatedAt: string | null;
  keyMetrics: Array<{ key: string; label: string; value: string; yoy: string | null; qoq: string | null; status: "verified" | "derived" | "not_comparable" | "not_disclosed" }>;
  changes: Array<{ compare: "YoY" | "QoQ"; topic: string; statement: string }>;
  risks: string[];
  guidance: string[];
  verification: "verified" | "partial" | "failed" | null;
  analysisStatus: PublicAnalysisStatus;
  /** True when a full report can be opened for this filing. */
  hasReport: boolean;
  /** Pin the full report to the published revision, as the report page does. */
  snapshot: { accession: string; reportDate: string; reportVersion: string } | null;
  edgarUrl: string;
  documentUrl: string;
  /** True when this digest represents a backend-merged quarterly/annual earnings report. */
  isEarningsReport?: boolean;
  /** Unified display title for a merged earnings report (e.g. "Alphabet 2026 财年 Q3 财报研读"). */
  reportTitle?: string | null;
  /** Overall directional leaning badge (1..3 green up or red down arrows); null when neutral/unscored. */
  overallSignal?: FilingOverallSignal | null;
  /** Grounded quarter key points with semantic polarity for the feed card. */
  highlights?: Array<{ signal: FilingHighlightSignal; text: string }>;
  /** Living topic identity and current Artifact version when available. */
  topicId?: string | null;
  topicKind?: ReportTopicKind | null;
  reportVersionNumber?: number | null;
  /** Topic-aggregated multi-source report metadata when available. */
  reportBundle?: FilingReportBundleMeta | null;
};

export type PublicFilingDigestPage = {
  schemaVersion: "filing-digests.v1";
  ticker: string;
  filings: PublicFilingDigest[];
  total: number | null;
  checkedAt: string | null;
};
