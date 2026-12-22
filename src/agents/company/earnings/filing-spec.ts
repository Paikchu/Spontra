import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";
import type { FrozenCompanyResearch } from "../../market/shared/contract.ts";
import type { EarningsHandoff, EarningsQuestion } from "./earnings-handoff.ts";
import type { FilingExpectations } from "./expectations.ts";
import type { Computed } from "./facts.ts";
import type { ProfileId } from "./profiles.ts";
import type { QuarterBundleSpec, TopicSourceInput } from "./quarter-bundle.ts";
import type { FilingCardHighlight, FilingOverallSignal, SecFilingSummary } from "./report-contract.ts";
import type { SecFiling } from "../../../foundation/sec-archive/filing-types.ts";
import { SEC_SUMMARY_VERSION } from "./sec/sec.ts";

export const PERIODIC_BLOCKS = [
  "summary",
  "highlights",
  "risks",
  "overlooked",
  "versus-prior",
  "what-to-watch",
] as const;

export type InvestmentChain = {
  modelAnchor?: { version: string; driver: string };
  id: string;
  priorAssumption: string;
  newEvidence: string;
  revisedAssumption: string;
  financialEffect: string;
  valuationEffect: string;
  quantificationStatus: "quantifiable" | "sensitivity_only" | "not_quantifiable";
  sourceIds: string[];
  computationRefs: string[];
  missingInputs: string[];
  counterEvidence: string;
  verification: string;
  window: string;
};

export type PeriodicState = {
  historyChecks?: import("./research-review.ts").HistoryCheck[];
  investmentChains?: InvestmentChain[];
  reportCard?: { overallSignal: FilingOverallSignal | null; highlights: FilingCardHighlight[] };
  computed: Record<string, Computed>;
  texts: Record<string, string>;
  materials: MaterialRef[];
  reading?: ReturnType<typeof import("../../../ai/pi/reading.ts").readingReceipt>;
  chartRefs?: Record<string, string[]>;
  numericVersion?: "bound-metric.v1";
  proseVersion?: "signed-ranges.v1";
  chartPointRefs?: Record<string, Record<string, string[]>>;
  semanticAuditReceipt?: { digest: string | null; key: string | null; verdict: "pass" | "fail" | "unavailable"; complete: boolean };
};

export const openPeriodic = (): PeriodicState => ({
  computed: {},
  texts: {},
  materials: [],
});

export type FilingMode = { mode?: "revise" | "rewrite" | "evolve" };

export type FilingOperatorSupplement = {
  ref: string;
  title: string;
  url?: string | null;
  path: string;
  content: string;
  addedAt: string;
};

export type FilingOperatorContext = {
  guidance?: string;
  fetchUrls?: string[];
  webSearchQueries?: string[];
  supplements?: FilingOperatorSupplement[];
};

export type FilingSpec = {
  analysisReview?: boolean;
  runtimeMode?: "legacy" | "bash" | "pi";
  attempt?: number;
  operatorContext?: FilingOperatorContext;
  copyFlow?: { releasePeriod: string | null; handoff: EarningsHandoff | null };
  quarterBundle?: QuarterBundleSpec;
  artifactSubject?: string;
  targetVersion?: number | null;
  priorArtifactSubject?: string | null;
  priorVersion?: number | null;
  incomingSources?: TopicSourceInput[];
  expectations?: FilingExpectations;
  publicResearch?: FrozenCompanyResearch;
  ticker: string;
  profile: ProfileId;
  filing: SecFiling;
  sessionId: string;
  jobId: string;
  jobVersion: string;
  requestedBy: "scheduled" | "manual";
  accessionOnly?: boolean;
  material: MaterialRef;
} & FilingMode;

export type FilingWork = {
  material: MaterialRef;
  periodic?: PeriodicState;
  web: Record<string, string>;
  read: string[];
  copy?: { questions: EarningsQuestion[] };
};

/** The 8-K cover day identifies the event. The reported fiscal period
 * comes from the financial statements or the release exhibit. */
export const reportPeriodOf = (spec: Pick<FilingSpec, "filing" | "quarterBundle" | "copyFlow">): string =>
  (spec.quarterBundle?.meta.topicKind === "earnings" && spec.quarterBundle.meta.periodEnd)
  || spec.copyFlow?.releasePeriod || spec.filing.reportDate || spec.filing.filingDate;

export const artifactSubjectOf = (spec: Pick<FilingSpec, "artifactSubject" | "filing">): string =>
  spec.artifactSubject ?? spec.filing.accessionNumber;

export function filingSummary(
  filing: SecFiling,
  report: {
    headline: string;
    text: string;
    category?: string;
    overallSignal?: FilingOverallSignal | null;
    highlights?: FilingCardHighlight[];
    source?: "deepseek" | "openrouter";
  },
  at: string,
): SecFilingSummary {
  return {
    ticker: filing.ticker,
    form: filing.form,
    filingDate: filing.filingDate,
    accessionNumber: filing.accessionNumber,
    headline: report.headline,
    bullets: [],
    ...(report.overallSignal !== undefined ? { overallSignal: report.overallSignal } : {}),
    ...(report.highlights?.length ? { highlights: report.highlights } : {}),
    analystView: "",
    report: report.text,
    ...(report.category ? { eventCategory: report.category as SecFilingSummary["eventCategory"] } : {}),
    version: SEC_SUMMARY_VERSION,
    source: report.source ?? "deepseek",
    generatedAt: at,
  };
}
