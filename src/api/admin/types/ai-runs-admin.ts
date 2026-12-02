/** Admin view of the model-written business-map outputs: who ran them, how far a run got, and every version published. */
export const AI_RUN_KINDS = ["explainer", "tree", "valuation"] as const;
export type AiRunKind = typeof AI_RUN_KINDS[number];
export type AiRunStatus = "queued" | "running" | "waiting" | "succeeded" | "empty" | "superseded" | "cancelled" | "failed";
export type AiRunTrigger = "manual" | "schedule";

export type AiRunStep = { stage: string; at: string; attempt?: number };
export type AiRun = {
  runId: string;
  kind: AiRunKind;
  ticker: string;
  trigger: AiRunTrigger;
  status: AiRunStatus;
  /** The step in progress, or the last one reached. */
  stage: string | null;
  log: AiRunStep[];
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** The workflow's own summary, e.g. findings published and withheld with reasons. */
  result: unknown;
  error: string | null;
};

export type AiVersionSummary = { items: number; sources: number; periodEnd: string | null; model: string | null };
export type AiVersion = { id: string; savedAt: string; summary: AiVersionSummary; current: boolean };

export type AiKindState = {
  /** The company is in this task's list (the admin's AI switch, or the mind-map list for `tree`). */
  enabled: boolean;
  /** Configuration that stops a manual run from starting; null when it can run. */
  blocked: string | null;
  /** The sweep starts runs on its own only when this is true. */
  automatic: boolean;
  current: AiVersion | null;
  latestRun: Pick<AiRun, "runId" | "status" | "stage" | "trigger" | "startedAt" | "updatedAt"> | null;
};

export type AiCompanies = { companies: Array<{ ticker: string; name: string; kinds: Record<AiRunKind, AiKindState> }> };

/** One day of the model-call ledger for a company and kind, tokens as the provider reported them. */
export type AiUsageDay = { day: string; calls: number; inputTokens: number; cachedTokens: number; outputTokens: number; searchCalls: number };

export type ValuationTriggerOutcome =
  | "ready_to_run"
  | "up_to_date"
  | "waiting_lower_layers"
  | "held_back_method_change"
  | "paused"
  | "disabled"
  | "missing_input";

export type ValuationTriggerStatus = {
  enabled: boolean;
  automatic: boolean;
  scheduledPaused: boolean;
  reassessOnMethodChange: boolean;
  methodVersion: string;
  calculatorVersion: string;
  publishedMethodVersion: string | null;
  publishedCalculatorVersion: string | null;
  currentPeriodEnd: string | null;
  publishedPeriodEnd: string | null;
  currentFingerprint: string | null;
  publishedFingerprint: string | null;
  fingerprintChanged: boolean;
  unsettledTasks: string[];
  heldBackReason: string | null;
  pendingDueAt: string | null;
  debounceSeconds: number;
  maxWaitSeconds: number;
  subscribedEvents: string[];
  nextAutoOutcome: ValuationTriggerOutcome;
  nextAutoReason: string;
};

export type AiCompanyDetail = {
  ticker: string;
  name: string;
  kind: AiRunKind;
  state: AiKindState;
  runs: AiRun[];
  versions: AiVersion[];
  /** The last 30 days of model calls, newest day first; absent when the ledger cannot be read. */
  usage?: AiUsageDay[];
  /** Live re-valuation trigger gate evaluation when `kind === "valuation"`. */
  valuationTrigger?: ValuationTriggerStatus;
};
export type AiVersionDetail = { kind: AiRunKind; ticker: string; version: AiVersion; publication: unknown };
export type AiRunStarted = { runId: string; reused: boolean };
