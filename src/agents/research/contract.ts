export const RESEARCH_REPORT_SKILL_IDS = ["earnings", "business", "expectations", "valuation"] as const;
export const RESEARCH_SKILL_IDS = [...RESEARCH_REPORT_SKILL_IDS, "news"] as const;
export type ResearchSkillId = (typeof RESEARCH_SKILL_IDS)[number];

export function isResearchReportSkillId(value: unknown): value is (typeof RESEARCH_REPORT_SKILL_IDS)[number] {
  return RESEARCH_REPORT_SKILL_IDS.some((id) => id === value);
}

export const NEWS_SKILL_LIMITS = { maxWallMs: 180_000, maxTokens: 96_000, maxSearches: 5 } as const;

export function isResearchSkillId(value: unknown): value is ResearchSkillId {
  return RESEARCH_SKILL_IDS.some((id) => id === value);
}

export const RESEARCH_RUN_STATUSES = [
  "planning",
  "awaiting_plan_approval",
  "running",
  "writing",
  "completed",
  "failed",
  "cancelled",
] as const;
export type ResearchRunStatus = (typeof RESEARCH_RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES = new Set<ResearchRunStatus>([
  "completed",
  "failed",
  "cancelled",
]);

export type ResearchTriggerMode = "admin" | "auto";

export type ResearchPlanItemStatus = "pending" | "in_progress" | "done" | "skipped";

export type ResearchPlanItem = {
  id: string;
  goal: string;
  status: ResearchPlanItemStatus;
  findings: string[];
  openQuestions: string[];
  sources: string[];
  addedInRound?: number;
};

export type ResearchPlan = {
  businessLines?: import("./skills/business/classifier.ts").BusinessLine[];
  summary: string;
  items: ResearchPlanItem[];
};

export type ResearchReferenceInput = {
  kind: "url" | "text";
  label?: string;
  content: string;
};

export type ResearchSourceRead = {
  title: string;
  sourceType: "sec_filing" | "financials" | "transcript" | "web" | "operator";
  url?: string;
  readAt: string;
};

export type ResearchSkillConfig = {
  skillId: ResearchSkillId;
  version: number;
  isActive: boolean;
  displayName: string;
  providerId: string | null;
  modelId: string;
  reasoningEffort: string;
  webSearchEnabled: boolean;
  maxWallMs: number;
  maxTokens: number;
  maxSearches: number;
  maxFollowupRounds: number;
  defaultObjective: string;
  instructionsMd: string;
  updatedBy: string;
  createdAt: string;
  isDefault: boolean;
};

export type ResearchSkillPatch = {
  providerId?: string | null;
  modelId?: string;
  reasoningEffort?: string;
  webSearchEnabled?: boolean;
  maxWallMs?: number;
  maxTokens?: number;
  maxSearches?: number;
  maxFollowupRounds?: number;
  defaultObjective?: string;
  instructionsMd?: string;
  resetToDefault?: boolean;
};

export type ResearchRunRecord = {
  runId: string;
  skillId: ResearchSkillId;
  skillVersion: number;
  triggerMode: ResearchTriggerMode;
  subjectKey: string;
  ticker: string;
  accessionNumber: string | null;
  sourceFingerprint: string | null;
  objective: string;
  referenceInputs: ResearchReferenceInput[];
  status: ResearchRunStatus;
  plan: ResearchPlan | null;
  planRevision: number;
  followupRound: number;
  maxFollowupRounds: number;
  progressSummary: string | null;
  sourcesRead: ResearchSourceRead[];
  modelCalls: number;
  tokensUsed: number;
  searchesUsed: number;
  executionMs: number;
  publicationId: string | null;
  errorMessage: string | null;
  parentRunId: string | null;
  createdAt: string;
  executionStartedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
};

export type ResearchStepPhase = "plan" | "research" | "followup" | "write" | "publish";
export type ResearchStepType =
  | "plan_updated"
  | "tool_activity"
  | "source_read"
  | "followup_started"
  | "status_changed";

export type ResearchStepRecord = {
  runId: string;
  seq: number;
  phase: ResearchStepPhase;
  stepType: ResearchStepType;
  summary: string;
  detail: unknown;
  createdAt: string;
};

export type TocEntry = {
  index: number;
  level: 2 | 3;
  title: string;
  anchor: string;
};

export type ResearchPublicationSummary = {
  reportCard?: import("../../foundation/sec-filings/report-contract.ts").FilingReportCard;
  publicationId: string;
  subjectKey: string;
  skillId: ResearchSkillId;
  ticker: string;
  accessionNumber: string | null;
  versionNumber: number;
  runId: string;
  title: string;
  summary: string;
  toc: TocEntry[];
  dataAsOf: string;
  publishedAt: string;
  isCurrent: boolean;
};

export type ResearchPublicationVersionInfo = {
  publicationId: string;
  versionNumber: number;
  title: string;
  publishedAt: string;
  dataAsOf: string;
  runId: string;
  isCurrent: boolean;
};

export type ResearchPublicationDetail = ResearchPublicationSummary & {
  valuationView?: ValuationScreen;
  valuation?: import("./skills/valuation/model.ts").ReviewedModel;
  valuationDrivers?: import("./skills/business/valuation.ts").ValuationDrivers;
  bodyMarkdown: string;
  contentSha256: string;
  availableVersions: ResearchPublicationVersionInfo[];
  aiDisclaimer: string;
};

export type ResearchRunLaunchSpec = {
  runId: string;
  skillId: ResearchSkillId;
  skillVersion: number;
  triggerMode: ResearchTriggerMode;
  pauseForPlanApproval: boolean;
  subjectKey: string;
  ticker: string;
  accessionNumber: string | null;
  sourceFingerprint: string | null;
  objective: string;
  referenceInputs: ResearchReferenceInput[];
  parentRunId: string | null;
  basePublicationId?: string | null;
};

export const AI_RESEARCH_DISCLAIMER = "本报告由 AI 自动生成，未经独立人工核查，仅供参考，不构成投资建议。";

export type PriceRecord = { day: string; closedAt?: string | null; price: number; currency: string; source: string };
// A closed chart vocabulary. Labels, values, axes and units are produced by the host.
export type ValuationAnalysis = {
  id: "margin" | "discount" | "cashFlow" | "funding" | "dilution" | "segments" | "cycle" | "returns"
    | "crossCheck" | "utilization" | "retention" | "orders";
  title: string;
  plot: "shock" | "series" | "breakdown" | "comparison";
  unit: "price" | "currency" | "percent";
  points: { label: string; value: number; source?: string; input?: number }[];
  parity?: {label:string;value:number};
  focus: number;
  reference?: { label: string; value: number };
  detail: string;
  driver: number;
  reason: string;
};
export type ValuationScreen = {
  schemaVersion: "valuation-screen.v1";
  state: "ready" | "historical" | "pending" | "failed" | "expired";
  explanation: string;
  currency: string;
  periodEnd: string;
  reviewOn: string;
  method: string;
  reason: string;
  risks: string;
  businessId: string;
  earningsId: string | null;
  prices: { bear: number; base: number; bull: number };
  analysis: ValuationAnalysis[];
  scenarios: {label:string; price:number; relative:number|null; assumption:string;comparison:ValuationScreen["comparison"]}[];
  previousPublishedAt: string | null;
  quote: PriceRecord | null;
  comparison: {
    relative: number;
    discount: number;
    metric: string | null;
    required: number | null;
    reference: number;
    referenceLabel: string;
    unit: "percent" | "amount" | "perShare";
    sensitivity: { condition: string; required: number }[];
  } | null;
  attribution: import("./skills/valuation/model.ts").ReviewedModel["attribution"];
  drivers: {
    id: number;
    hypothesis: string;
    indicator: string;
    reviewAt: string;
    upside: string;
    downside: string;
    reason: string;
    watch: boolean;
  }[];
};
