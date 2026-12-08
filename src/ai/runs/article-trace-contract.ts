export type ArticleTraceKind =
  | "filing-report"
  | "business-guide-doc"
  | "business-guide-overview"
  | "business-tree"
  | "valuation"
  | "public-research";

export type TraceTokenUsage = {
  inputTokens: number;
  cachedTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number | null;
  cacheWriteTokens?: number;
  totalTokens: number;
};

export type TracePromptFidelity = "captured" | "reconstructed";

export type TraceToolSpec = {
  name: string;
  description: string;
  requiredParams?: string[];
  concurrent?: boolean;
  strict?: boolean;
};

export type TraceHarnessLimits = {
  maxTurns?: number | null;
  hardTurnCap?: number | null;
  wallMs?: number | null;
  maxTokens?: number | null;
  maxOutputTokens?: number | null;
  contextWindow?: number | null;
  callsPerTurn?: number | null;
  resultChars?: number | null;
  maxQuietTurns?: number | null;
  strictBudget?: boolean;
  toolExecution?: "sequential" | "parallel" | "hybrid";
  concurrentTools?: string[];
  settlement?: "agent" | "harness";
  outputFormat?: string | null;
  extraRules?: Array<{ label: string; value: string }>;
};

export type TracePromptContext = {
  id: string;
  source: TracePromptFidelity;
  phase: string;
  label?: string;
  model?: string | null;
  effort?: string | null;
  systemPrompt: string;
  systemPromptChars?: number;
  systemPromptTruncated?: boolean;
  openingPrompt?: string | null;
  openingPromptChars?: number;
  openingPromptTruncated?: boolean;
  nudgePrompt?: string | null;
  limits?: TraceHarnessLimits;
  tools?: TraceToolSpec[];
};

export type TraceGuidanceEventKind =
  | "system-prompt"
  | "opening-prompt"
  | "user-prompt"
  | "budget-line"
  | "budget-escalation"
  | "nudge"
  | "compaction"
  | "truncation"
  | "harness-gate"
  | "continuation"
  | "repair"
  | "limit-hit"
  | "terminate";

export type TraceGuidanceEvent = {
  kind: TraceGuidanceEventKind;
  timing: "before" | "during" | "after";
  label: string;
  text: string;
  tone?: "info" | "warn" | "error";
  meta?: Record<string, string | number | boolean | null>;
  truncated?: boolean;
};

export type TraceStepBudgetState = {
  turn: number;
  maxTurns?: number | null;
  turnsRemaining?: number | null;
  elapsedMs?: number | null;
  wallMs?: number | null;
  spentTokens?: number | null;
  maxTokens?: number | null;
  messagesCount?: number | null;
  contextChars?: number | null;
  lastRound?: boolean;
  capped?: boolean;
  quietCount?: number;
};

export type TraceStepGuidance = {
  source: TracePromptFidelity;
  promptContextId?: string;
  budgetState?: TraceStepBudgetState;
  systemPrompt?: string;
  systemPromptChars?: number;
  systemPromptTruncated?: boolean;
  userPrompt?: string;
  userPromptChars?: number;
  userPromptTruncated?: boolean;
  budgetLine?: string;
  budgetEscalated?: boolean;
  events?: TraceGuidanceEvent[];
};

export type TraceToolHarnessMeta = {
  resultTruncatedForModel?: boolean;
  originalObservationChars?: number;
  modelResultLimitChars?: number;
  gateCategory?:
    | "calls-per-turn"
    | "already-settled"
    | "policy-pre"
    | "policy-post"
    | "schema-invalid"
    | "quota-exhausted"
    | "precheck"
    | "validation"
    | "review-content"
    | "review-semantic"
    | "review-render"
    | "unknown-tool"
    | "timeout";
  gateLabel?: string;
  terminated?: boolean;
};

export type TraceInterventionSummary = {
  nudges: number;
  escalations: number;
  truncations: number;
  gateBlocks: number;
  compactions: number;
  limitStops: number;
};

export type TraceToolCall = {
  callId?: string;
  name: string;
  args: string;
  observation: string;
  durationMs: number | null;
  startedAt?: string | null;
  error: boolean;
  concurrent?: boolean;
  truncated?: boolean;
  harness?: TraceToolHarnessMeta;
};

export type TraceCompaction = {
  reason: string;
  entries: number;
  at: string;
  instructions?: string;
  summaryText?: string;
  summaryTruncated?: boolean;
};

export type TraceStep = {
  step: number;
  phase: string;
  label?: string;
  kind: "pi-turn" | "model-call" | "tool-stage" | "aux-model";
  model: string | null;
  provider?: string | null;
  effort?: string | null;
  startedAt: string | null;
  endedAt: string | null;
  llmDurationMs: number;
  toolDurationMs: number;
  totalDurationMs: number;
  stopReason?: string | null;
  error?: string | null;
  usage: TraceTokenUsage;
  thinking: string;
  thinkingTruncated?: boolean;
  thinkingUnavailableReason?: string | null;
  text: string;
  tools: TraceToolCall[];
  compactions?: TraceCompaction[];
  reused?: boolean;
  promptContextId?: string;
  guidance?: TraceStepGuidance;
};

export type TraceToolStat = {
  name: string;
  calls: number;
  errors: number;
  totalDurationMs: number | null;
  avgDurationMs: number | null;
  maxDurationMs: number | null;
  shareOfToolTimePct: number | null;
};

export type TraceChildSummary = {
  traceId: string;
  articleKind: ArticleTraceKind;
  articleKey: string;
  label: string;
  status: string;
  totalDurationMs: number;
  totalTokens: number;
  turns: number;
  toolCalls: number;
  toolErrors: number;
  hasThinking: boolean;
};

export type ArticleTraceSummary = {
  traceId: string;
  runId: string;
  articleKind: ArticleTraceKind;
  ticker: string | null;
  articleKey: string;
  articleVersion: string | null;
  subjectLabel: string | null;
  profile: string | null;
  mode: string | null;
  status: string;
  settledBy: string | null;
  model: string | null;
  effort: string | null;
  startedAt: string;
  endedAt: string;
  totalDurationMs: number;
  llmDurationMs: number;
  toolDurationMs: number;
  auxDurationMs: number;
  turns: number;
  toolCalls: number;
  toolErrors: number;
  compactions: number;
  reviewRounds: number;
  renderRounds: number;
  sectionsRead?: number;
  charsRead?: number;
  blocks?: number;
  degraded?: string[];
  usage: TraceTokenUsage;
  cacheHitRatePct: number | null;
  reasoningSharePct: number | null;
  hasThinking: boolean;
  fidelity: "full" | "legacy";
  legacyNote?: string;
  promptFidelity?: TracePromptFidelity;
  interventions?: TraceInterventionSummary;
};

export type ArticleTraceDocument = {
  schemaVersion: "article-trace.v1";
  summary: ArticleTraceSummary;
  toolStats: TraceToolStat[];
  promptContexts?: TracePromptContext[];
  steps: TraceStep[];
  auxCalls: TraceStep[];
  childTraces?: TraceChildSummary[];
};

export type ArticleTraceApiResponse =
  | { available: true; trace: ArticleTraceDocument }
  | { available: false; reason: "no_trace" | "legacy_untracked" | "unavailable"; message: string };
