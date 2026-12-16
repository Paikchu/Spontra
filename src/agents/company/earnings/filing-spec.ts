import type { AiEffort } from "../../../ai/models.ts";
import type { MaterialRef } from "../../../foundation/filing-material/contract.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { FrozenCompanyResearch } from "../../market/shared/contract.ts";
import type { ImpactCalculation } from "../valuation/price-impact-contract.ts";
import type { EarningsHandoff, EarningsQuestion } from "./earnings-handoff.ts";
import type { FilingExpectations } from "./expectations.ts";
import type { Computed } from "./facts.ts";
import type { ProfileId } from "./profiles.ts";
import type { QuarterBundleSpec, TopicSourceInput } from "./quarter-bundle.ts";
import type { FilingCardHighlight, FilingOverallSignal } from "./report-contract.ts";
import { SEC_SUMMARY_VERSION, type SecFiling, type SecFilingSummary } from "./sec/sec.ts";

export const PERIODIC_BLOCKS = [
  "summary",
  "highlights",
  "risks",
  "overlooked",
  "versus-prior",
  "what-to-watch",
] as const;

export type Evidence = {
  id: string;
  section: string;
  ordinal: number;
  statement: string;
  quote: string;
  facts: string[];
  origin: "session";
};

export type Lead = {
  id: string;
  source: "session" | "earnings-release";
  priority: "high" | "normal";
  question: string;
  why: string;
  refs: string[];
  verdict?: "highlight" | "risk" | "nothing unusual" | "open";
  finding?: string;
  evidence?: string[];
};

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
  impactComputations?: Record<string, ImpactCalculation>;
  reportCard?: { overallSignal: FilingOverallSignal | null; highlights: FilingCardHighlight[] };
  reportCardReviewed?: boolean;
  leads: Lead[];
  evidence: Evidence[];
  computed: Record<string, Computed>;
  facts: Record<string, { text: string; value: number; unit?: string }>;
  texts: Record<string, string>;
  openedAttachments?: Record<
    string,
    { accession: string; attachmentId: string; filename: string; type: string; cacheKey: string; sourceUrl: string; sourceId?: string }
  >;
  materials: MaterialRef[];
  markdownRead: boolean;
  incomingRead?: boolean;
  incomingReadIds?: string[];
  tablesFound: boolean;
  tablesRead: string[];
  charted?: string[];
  chartRefs?: Record<string, string[]>;
  numericVersion?: "bound-metric.v1";
  chartPointRefs?: Record<string, Record<string, string[]>>;
  semanticAuditReceipt?: { digest: string | null; key: string | null; verdict: "pass" | "fail" | "unavailable"; complete: boolean };
};

export const openPeriodic = (): PeriodicState => ({
  leads: [],
  evidence: [],
  computed: {},
  facts: {},
  texts: {},
  materials: [],
  markdownRead: false,
  incomingRead: false,
  tablesFound: false,
  tablesRead: [],
});

export type FilingMode =
  | { mode?: "revise" | "rewrite" | "evolve" }
  | { mode: "resume"; checkpoint: string; checkpointHash?: string };

export type FilingReviewerCorrectionReview =
  | { sourcePhase?: "semantic"; semanticReceiptHash: string }
  | { sourcePhase: `content:${(typeof PERIODIC_BLOCKS)[number]}`; contentReceiptHash: string };

export type FilingReviewerCorrection = {
  sourceOperatorRunId: string;
  failedStateHash: string;
  correctionsHash: string;
  reviewCallsInherited: number;
} & FilingReviewerCorrectionReview;

export type FilingOperatorAuthor = {
  sourceRunId: string;
  checkpointHash: string;
  planHash: string;
  author: { model: "gpt-6.1-sol"; effort: "max"; runId: string; promptVersion: string };
  authorUsage: { status: "unavailable"; tokens: null; cost: null };
  reviewerCorrection?: FilingReviewerCorrection;
};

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
  copyFlow?: { releasePeriod: string | null; handoff: EarningsHandoff | null; deadline?: number };
  quarterBundle?: QuarterBundleSpec;
  artifactSubject?: string;
  targetVersion?: number | null;
  priorArtifactSubject?: string | null;
  priorVersion?: number | null;
  incomingSources?: TopicSourceInput[];
  expectations?: FilingExpectations;
  operatorCompletion?: FilingOperatorAuthor;
  shadow?: boolean;
  isolatedEvaluation?: boolean;
  shadowModel?: string;
  shadowEffort?: AiEffort;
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
    operatorCompletion?: FilingOperatorAuthor;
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
    source: report.operatorCompletion ? "external" : (report.source ?? "deepseek"),
    generatedBy: report.operatorCompletion ? "operator" : "pi",
    ...(report.operatorCompletion ? { generation: report.operatorCompletion } : {}),
    generatedAt: at,
  };
}

export async function readFilingSpecMaterial(env: AnalysisEnv, ref: MaterialRef) {
  const { readMaterialSnapshot } = await import("../../../foundation/filing-material");
  return readMaterialSnapshot(env, ref);
}

export async function readFilingCheckpoint<T = FilingWork>(
  env: Pick<AnalysisEnv, "SEC_FILINGS">,
  key: string,
  material: MaterialRef,
  expectedHash?: string,
): Promise<T> {
  const object = await env.SEC_FILINGS.get(key);
  if (!object) throw new Error(`FILING_CHECKPOINT_MISSING:${key}`);
  const body = await object.text();
  if (expectedHash) {
    const { sha256 } = await import("../../../lib/sha256.ts");
    if ((await sha256(body)) !== expectedHash) throw new Error("FILING_CHECKPOINT_HASH_MISMATCH");
  }
  const checkpoint = JSON.parse(body) as { material?: MaterialRef; state?: string };
  if (
    checkpoint.material?.ticker !== material.ticker ||
    checkpoint.material?.accession !== material.accession ||
    checkpoint.material?.version !== material.version
  ) {
    throw new Error("FILING_CHECKPOINT_MATERIAL_MISMATCH");
  }
  return JSON.parse(checkpoint.state ?? "null") as T;
}
