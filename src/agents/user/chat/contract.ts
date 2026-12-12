import type { MarginBufferStatus } from "../portfolio-risk/contract.ts";

export const USER_AGENT_STATE_SCHEMA_VERSION = "user-agent-state.v1" as const;

export type UserChatAttachment = {
  kind: "portfolio_snapshot" | "ticker" | "rebalance_request" | "guardrail_review";
  ticker?: string | null;
  label: string;
};

export type UserAgentBubble = {
  bubbleId: string;
  text: string;
  emphasis?: "normal" | "muted";
};

export type UserToolStepSummary = {
  toolName: string;
  label: string;
  status: "running" | "done" | "error";
  detail?: string | null;
};

export type UserBriefingTarget =
  | {
      kind: "filing";
      ticker: string;
      filingKey: string;
      accessionNumber?: string | null;
      form?: string | null;
      title?: string | null;
    }
  | {
      kind: "valuation";
      ticker: string;
    }
  | {
      kind: "company_stream";
      ticker: string;
    }
  | {
      kind: "market_report";
      researchKind: "macro" | "industry";
      reportId: string;
      title?: string | null;
    }
  | {
      kind: "portfolio";
    }
  | {
      kind: "thread_item";
      threadItemId: string;
    };

export type UserBriefingCategory =
  | "filing"
  | "valuation"
  | "portfolio_risk"
  | "guardrail_breach"
  | "market";

export type UserBriefingSeverity = "info" | "watch" | "high";

export type UserBriefingItem = {
  briefingId: string;
  eventKey: string;
  category: UserBriefingCategory;
  severity: UserBriefingSeverity;
  title: string;
  summary: string;
  ticker: string | null;
  target: UserBriefingTarget;
  threadItemId: string | null;
  readAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
};

export type UserRiskGuardrailKind =
  | "max_single_weight"
  | "max_underlying_weight"
  | "min_cash_pct"
  | "min_margin_excess"
  | "max_option_notional_pct"
  | "price_below"
  | "price_above";

export type UserRiskGuardrailUnit = "pct" | "usd" | "price";

export type UserRiskGuardrail = {
  ruleId: string;
  kind: UserRiskGuardrailKind;
  ticker: string | null;
  label: string;
  threshold: number;
  unit: UserRiskGuardrailUnit;
  enabled: boolean;
  lastState: "ok" | "breached";
  lastObservedValue: number | null;
  lastTriggeredAt: string | null;
  updatedAt: string;
};

export type UserRiskGuardrailInput = {
  ruleId?: string;
  kind: UserRiskGuardrailKind;
  ticker?: string | null;
  label?: string;
  threshold: number;
  unit?: UserRiskGuardrailUnit;
  enabled?: boolean;
};

export type RebalanceActionType =
  | "trim_pct"
  | "add_pct"
  | "set_target_weight_pct"
  | "delta_amount"
  | "close_position";

export type RebalanceActionInput = {
  ticker: string;
  positionId?: string | null;
  action: RebalanceActionType;
  /** Percentage (0-100 for trim/add/target weight) or base USD amount for delta_amount. */
  value: number;
  note?: string | null;
};

export type RebalanceTickerWeightDelta = {
  ticker: string;
  beforeWeightPct: number;
  afterWeightPct: number;
  deltaAmountBase: number;
};

export type RebalanceMetricsSnapshot = {
  netEquity: number;
  grossExposure: number;
  netExposure: number;
  cashTotal: number;
  cashWeightPct: number;
  top1WeightPct: number;
  top5WeightPct: number;
  hhi: number;
  optionNotional: number;
  leverageRatio: number;
  excessLiquidity: number | null;
  marginStatus: MarginBufferStatus["status"] | null;
};

export type RebalanceStressComparison = {
  scenarioId: string;
  label: string;
  beforeDrawdownPct: number;
  afterDrawdownPct: number;
  beforePnl: number;
  afterPnl: number;
  deltaPnl: number;
};

export type RebalanceSimulationResult = {
  baseCurrency: string;
  actions: RebalanceActionInput[];
  appliedSummary: string[];
  tickerDeltas: RebalanceTickerWeightDelta[];
  before: RebalanceMetricsSnapshot;
  after: RebalanceMetricsSnapshot;
  stressComparison: RebalanceStressComparison[];
};

export type RebalanceSimCard = {
  kind: "rebalance_sim";
  cardId: string;
  title: string;
  summary: string;
  simulation: RebalanceSimulationResult;
  editable: boolean;
};

export type GuardrailProposalCard = {
  kind: "guardrail_proposal";
  cardId: string;
  title: string;
  rationale: string;
  guardrail: UserRiskGuardrailInput;
  appliedRuleId: string | null;
  decision: "pending" | "accepted" | "dismissed";
};

export type ReportLinkCard = {
  kind: "report_link";
  cardId: string;
  badge: string;
  title: string;
  summary: string;
  ticker: string | null;
  publishedAt: string | null;
  target: UserBriefingTarget;
};

export type BrokerageStatusCard = {
  kind: "brokerage_status";
  cardId: string;
  brokerageName: string;
  status: "disconnected" | "stale" | "unconfigured" | "syncing";
  title: string;
  subtitle: string;
  actionLabel: string;
  actionKind: "open_portfolio" | "refresh_portfolio";
};

export type UserAgentCard =
  | RebalanceSimCard
  | GuardrailProposalCard
  | ReportLinkCard
  | BrokerageStatusCard;

export type UserThreadItem = {
  seq: number;
  itemId: string;
  clientMessageId: string | null;
  role: "user" | "assistant";
  origin: "chat" | "proactive_event" | "guard_blocked";
  status: "streaming" | "completed" | "failed";
  bubbles: UserAgentBubble[];
  cards: UserAgentCard[];
  toolSteps: UserToolStepSummary[];
  attachments: UserChatAttachment[];
  createdAt: string;
};

export type UserAgentStateResponse = {
  schemaVersion: typeof USER_AGENT_STATE_SCHEMA_VERSION;
  userId: string;
  displayName: string;
  hasPortfolioAccess: boolean;
  lastSeq: number;
  activeOperationId: string | null;
  items: UserThreadItem[];
  briefings: UserBriefingItem[];
  unreadBriefingsCount: number;
  guardrails: UserRiskGuardrail[];
  syncedAt: string;
};

export type GuardVerdict = {
  allowed: boolean;
  category: string;
  reason: string;
  providerId?: string;
  model?: string;
  bypassed?: boolean;
};

export type UserAgentSseEvent =
  | {
      type: "ack";
      userItem: UserThreadItem;
      operationId: string;
    }
  | {
      type: "tool_status";
      operationId: string;
      step: UserToolStepSummary;
    }
  | {
      type: "bubble_delta";
      operationId: string;
      bubbleIndex: number;
      bubbleId: string;
      text: string;
    }
  | {
      type: "bubble_done";
      operationId: string;
      bubbleIndex: number;
      bubble: UserAgentBubble;
    }
  | {
      type: "card";
      operationId: string;
      card: UserAgentCard;
    }
  | {
      type: "guard_blocked";
      operationId: string;
      category: string;
      assistantItem: UserThreadItem;
    }
  | {
      type: "done";
      operationId: string;
      assistantItem: UserThreadItem;
      lastSeq: number;
    }
  | {
      type: "error";
      operationId: string;
      message: string;
      assistantItem?: UserThreadItem;
    };

export type UserProactiveEventInput =
  | {
      kind: "portfolio_sync";
      eventKey: string;
      payloadHash: string;
      syncedAt: string;
    }
  | {
      kind: "filing_published";
      eventKey: string;
      ticker: string;
      filingKey: string;
      accessionNumber?: string | null;
      form?: string | null;
      title: string;
      summary: string;
      publishedAt: string;
    }
  | {
      kind: "valuation_published";
      eventKey: string;
      ticker: string;
      title: string;
      summary: string;
      verdict?: string | null;
      publishedAt: string;
    }
  | {
      kind: "market_report_published";
      eventKey: string;
      researchKind: "macro" | "industry";
      reportId: string;
      title: string;
      summary: string;
      publishedAt: string;
    };
