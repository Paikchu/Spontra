export const RESEARCH_SKILL_IDS = ["earnings", "business", "expectations"] as const;
export type ResearchSkillId = (typeof RESEARCH_SKILL_IDS)[number];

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
};

export const AI_RESEARCH_DISCLAIMER = "本报告由 AI 自动生成，未经独立人工核查，仅供参考，不构成投资建议。";
