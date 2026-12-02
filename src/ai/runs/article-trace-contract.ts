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
};

export type TraceCompaction = {
  reason: string;
  entries: number;
  at: string;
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
};

export type ArticleTraceDocument = {
  schemaVersion: "article-trace.v1";
  summary: ArticleTraceSummary;
  toolStats: TraceToolStat[];
  steps: TraceStep[];
  auxCalls: TraceStep[];
  childTraces?: TraceChildSummary[];
};

export type ArticleTraceApiResponse =
  | { available: true; trace: ArticleTraceDocument }
  | { available: false; reason: "no_trace" | "legacy_untracked" | "unavailable"; message: string };
