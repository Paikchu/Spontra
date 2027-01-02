import type { ResearchSkillId } from "../../research/contract.ts";
import { PUBLIC_SITE_ORIGIN } from "../../../lib/site.ts";
import type { MarginBufferStatus, PortfolioNewsItem } from "../portfolio-risk/contract.ts";
import type {
  MacroSignal,
  MacroSignalCategory,
  MacroSignalMetric,
  MacroSignalSeverity,
  MacroSignalTransition,
  MacroValuationPack,
  MacroYieldCurveAnalysis,
} from "../../../foundation/macro/index.ts";
import type {
  DerivedReportingPolicy,
  HoldingHorizon,
  InvestmentPrimaryStyle,
  ReportingCadence,
  RiskTolerance,
  UserInvestmentProfile,
  UserProfileBundle,
  WatchlistItemDetail,
} from "../../../foundation/user-profile/index.ts";
import type { TechnicalSwingSignal } from "../../../foundation/market-signals/index.ts";

// On-demand reports do not implicitly subscribe users to publication briefings.
export const PROACTIVE_RESEARCH_BADGES = {
  earnings: "财报分析",
  business: "公司业务",
} as const satisfies Partial<Record<ResearchSkillId, string>>;

export function isProactiveResearchSkill(skillId: unknown): skillId is keyof typeof PROACTIVE_RESEARCH_BADGES {
  return typeof skillId === "string" && Object.hasOwn(PROACTIVE_RESEARCH_BADGES, skillId);
}

export const USER_AGENT_STATE_SCHEMA_VERSION = "user-agent-state.v1" as const;

export type UserChatAttachment = {
  kind:
    | "portfolio_snapshot"
    | "ticker"
    | "rebalance_request"
    | "guardrail_review"
    | "macro_monitor"
    | "onboarding_choice"
    | "watchlist_action"
    | "brokerage_connect"
    | "reporting_prefs";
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

export type ProgressCaption = { title: string; compactTitle: string };

// Ephemeral, bounded display data. Never serialize the internal tool invocation
// or reasoning, tool arguments, search terms or provider output as progress.
export type UserToolProgress = ProgressCaption & { operationId: string; callId: string; analysis?: ProgressCaption };
export type UserAgentProgress = ProgressCaption & {
  phase: "waiting" | "checking" | "preparing" | "requesting" | "thinking" | "tool" | "analyzing"
    | "writing" | "layout" | "delegating" | "retrying" | "finishing"
    | "planning" | "collecting" | "drafting" | "reviewing" | "revising";
};

export type UserBriefingTarget =
  | { kind: "private_research"; reportId: string }
  | {
      kind: "research_publication";
      publicationId: string;
      skillId: ResearchSkillId;
      ticker: string;
      accessionNumber?: string | null;
      title?: string | null;
    }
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
      kind: "macro_stage";
      focusTab?: string | null;
      seriesId?: string | null;
      signalId?: string | null;
    }
  | {
      kind: "portfolio";
    }
  | {
      kind: "thread_item";
      threadItemId: string;
    };

export type UserBriefingCategory =
  | "research"
  | "filing"
  | "valuation"
  | "portfolio_risk"
  | "guardrail_breach"
  | "macro_signal"
  | "technical_signal"
  | "earnings_preview"
  | "option_alert"
  | "digest"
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
  threadSeq?: number;
  threadItemUnavailable?: true;
  readAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
};

export const USER_RISK_GUARDRAIL_KINDS = [
  "max_single_weight",
  "max_underlying_weight",
  "min_cash_pct",
  "min_margin_excess",
  "max_option_notional_pct",
  "price_below",
  "price_above",
  "macro_curve_10y_2y_below",
  "macro_curve_10y_3m_below",
  "macro_hy_oas_above",
  "macro_real_10y_above",
] as const;

export type UserRiskGuardrailKind = (typeof USER_RISK_GUARDRAIL_KINDS)[number];

export type UserRiskGuardrailUnit = "pct" | "usd" | "price" | "bps";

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

export const REBALANCE_ACTION_TYPES = [
  "trim_pct",
  "add_pct",
  "set_target_weight_pct",
  "delta_amount",
  "close_position",
] as const;

export type RebalanceActionType = (typeof REBALANCE_ACTION_TYPES)[number];

export type RebalanceActionInput = {
  ticker: string;
  positionId?: string | null;
  action: RebalanceActionType;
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
  appliedSummary?: string[]; // Empty array for older iOS decoders only.
  tickerDeltas: RebalanceTickerWeightDelta[];
  before: RebalanceMetricsSnapshot;
  after: RebalanceMetricsSnapshot;
  stressComparison: RebalanceStressComparison[];
};

export const CHAT_CATALOG_ID = `${PUBLIC_SITE_ORIGIN}/a2ui/chat/v1.json`;

export type ChatComponent =
  | { id: "root"; component: "Column"; children: string[] }
  | { id: string; component: "Text"; text: { "@path": string } };

export type ChatSurface = {
  version: "1.0";
  createSurface: {
    surfaceId: string;
    catalogId: typeof CHAT_CATALOG_ID;
    sendDataModel: false;
    components: ChatComponent[];
    dataModel: Record<string, string>;
  };
};

export type RebalanceSimCard = {
  kind: "rebalance_sim";
  ui?: ChatSurface;
  cardId: string;
  title: string;
  summary?: string; // Empty string for older iOS decoders only.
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
  impactPreview?: import("../../research/reader.ts").ImpactPreview;
  visualPlan?: {component:string;source:string}[];
  composition?: import("./visual-spec.ts").VisualSurface;
  ui?: ChatSurface;
  cardId: string;
  badge: string;
  title: string;
  summary?: string;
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

export type MacroSignalCardHoldingImpact = {
  ticker: string;
  weightPct: number | null;
  pricePosition: "below" | "within" | "above" | null;
  gapToBasePct: number | null;
  stressDrawdownPct: number | null;
  /** Signed contribution to the portfolio return under the stated scenario. */
  contributionPctPoints?: number;
  note: string;
};

export type MacroCompanyImpact = {
  ticker: string;
  weightPct: number | null;
  status: "analyzed" | "unavailable";
  sourceLabel: string;
  sourceUrl?: string | null;
  evidence?: string;
  earnings: string;
  valuation: string;
  thesis: string;
  watch: string;
};

export type MacroCompanyAnalysis = {
  summary: string;
  companies: MacroCompanyImpact[];
};

export type MacroSignalCard = {
  kind: "macro_signal";
  cardId: string;
  signalId: string;
  category: MacroSignalCategory;
  severity: MacroSignalSeverity;
  transition: MacroSignalTransition;
  badge: string;
  title: string;
  nominal10yShock?: MacroSignal["nominal10yShock"];
  asOf: string;
  metrics: MacroSignalMetric[];
  whatItMeans: string;
  portfolioImpact: string;
  valuationImpact: string;
  affectedHoldings: MacroSignalCardHoldingImpact[];
  companyAnalysis?: MacroCompanyAnalysis;
  suggestedFollowUps: string[];
  target: UserBriefingTarget;
};

export type OnboardingChoiceOption = {
  value: string;
  label: string;
  subtitle?: string | null;
  badge?: string | null;
};

export type OnboardingChoiceCard = {
  kind: "onboarding_choice";
  cardId: string;
  step: "style" | "horizon" | "risk" | "cadence";
  title: string;
  subtitle: string;
  multiSelect: boolean;
  options: OnboardingChoiceOption[];
  selectedValues?: string[];
};

export type WatchlistSyncCardItem = {
  ticker: string;
  displayName: string;
  isEtf: boolean;
  coverageTier: "full_research" | "market_only";
  action: "added" | "removed" | "listed";
};

export type WatchlistSyncCard = {
  kind: "watchlist_sync";
  cardId: string;
  title: string;
  summary: string;
  items: WatchlistSyncCardItem[];
  unresolved?: string[];
};

export type BrokerageConnectCard = {
  kind: "brokerage_connect";
  cardId: string;
  mode: "personal_owner" | "watchlist_only";
  configured: boolean;
  connected: boolean;
  title: string;
  subtitle: string;
  primaryActionLabel: string;
  primaryActionKind: "open_portfolio" | "start_watchlist";
  secondaryActionLabel?: string | null;
};

export type ReportingCadenceCard = {
  kind: "reporting_cadence";
  cardId: string;
  title: string;
  primaryStyle: InvestmentPrimaryStyle;
  styleLabelZh: string;
  holdingHorizon: HoldingHorizon;
  riskTolerance: RiskTolerance;
  cadence: ReportingCadence;
  cadenceLabelZh: string;
  highPrioritySummary: string;
  mutedSummary: string;
  showPushOptIn: boolean;
};

export type ProactiveSignalCardMetric = {
  label: string;
  value: string;
};

export type ProactiveSignalCard = {
  kind: "proactive_signal";
  cardId: string;
  signalType: "technical_swing" | "earnings_preview" | "option_expiry" | "digest" | "price_guardrail";
  severity: UserBriefingSeverity;
  badge: string;
  title: string;
  summary: string;
  ticker: string | null;
  metrics: ProactiveSignalCardMetric[];
  actionLabel?: string | null;
  suggestedFollowUp?: string | null;
  target: UserBriefingTarget;
};

// Only used for reading already persisted v1 charts.
type LegacyChartKind = "allocation" | "stress" | "limits" | "trend" | "curve" | "valuation";

export type WeightEntry = { label: string; weight: number };
export type ChartWidget =
  | { component: "AllocationRing" | "ExposureBars"; data: { rows: WeightEntry[] } }
  | { component: "StressBars"; data: { currency: string; rows: { label: string; pct: number; amount: number }[] } }
  | { component: "LimitGauge"; data: { label: string; direction: "floor" | "ceiling"; value: number; limit: number } }
  | { component: "TrendLine"; data: { unit: string; points: { date: string; value: number }[] } }
  | { component: "YieldCurve"; data: { points: { tenor: string; value: number }[] } }
  | { component: "ValuationBand"; data: { currency: string; price: number; bear: number; base: number; bull: number } }
  | { component: "MetricPair"; data: { title?: string; leftLabel: string; leftValue: string; rightLabel: string; rightValue: string } };

export type ChartSnapshot = {
  intent: LegacyChartKind;
  title: string;
  asOf: string;
  widgets: ChartWidget[];
  // Evidence for the current answer, never a visible chart component.
  stale?: boolean;
  truncated?: boolean;
  includesOptions?: boolean;
  sourceName?: string;
  observationCount?: number;
  valuationMethod?: string;
};

export const CHART_CATALOG_ID = `${PUBLIC_SITE_ORIGIN}/a2ui/charts/v1.json`;
export type ChartSurface = {
  version: "1.0";
  createSurface: {
    surfaceId: string;
    catalogId: typeof CHART_CATALOG_ID;
    sendDataModel: false;
    components: (ChatComponent | { id: string; component: ChartWidget["component"]; data: { "@path": string } })[];
    dataModel: Record<string, string | ChartWidget["data"]>;
  };
};

// The DO stores the snapshot only. The transport emits the projected surface only.
export type InsightCard = { kind: "insight"; cardId: string } & (
  | { snapshot: ChartSnapshot; ui?: never }
  | { ui: ChartSurface; snapshot?: never }
);

export type CompositionCard = { kind: "composition"; cardId: string } & (
  | { snapshot: import("./visual-spec.ts").VisualSnapshot; ui?: never }
  | { ui: import("./visual-spec.ts").VisualSurface; requiresPortfolio:boolean; snapshot?: never }
);

export type UserAgentCard =
  | CompositionCard
  | InsightCard
  | RebalanceSimCard
  | GuardrailProposalCard
  | ReportLinkCard
  | BrokerageStatusCard
  | MacroSignalCard
  | OnboardingChoiceCard
  | WatchlistSyncCard
  | BrokerageConnectCard
  | ReportingCadenceCard
  | ProactiveSignalCard;

export type UserThreadItem = {
  seq: number;
  itemId: string;
  clientMessageId: string | null;
  role: "user" | "assistant";
  origin: "chat" | "proactive_event" | "guard_blocked";
  status: "streaming" | "completed" | "failed";
  replyTo?: UserThreadReply;
  bubbles: UserAgentBubble[];
  cards: UserAgentCard[];
  toolSteps: UserToolStepSummary[];
  attachments: UserChatAttachment[];
  createdAt: string;
};

export type UserThreadReply = Pick<UserThreadItem, "itemId" | "role"> & { text: string };

export type UserAgentStateOptions = {
  threadItemId?: string;
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
};

export type UserAgentStateResponse = {
  schemaVersion: typeof USER_AGENT_STATE_SCHEMA_VERSION;
  userId: string;
  displayName: string;
  hasPortfolioAccess: boolean;
  lastSeq: number;
  activeOperationId: string | null;
  pendingResearchCount?: number;
  pendingResearchProgress?: UserAgentProgress;
  items: UserThreadItem[];
  briefings: UserBriefingItem[];
  unreadBriefingsCount: number;
  guardrails: UserRiskGuardrail[];
  scheduledTasks?: import("./scheduled/plan.ts").ScheduledTask[];
  investmentProfile?: UserInvestmentProfile;
  reportingPolicy?: DerivedReportingPolicy;
  watchlistItems?: WatchlistItemDetail[];
  syncedAt: string;
};

export type GuardVerdict = {
  taskAction?: import("./scheduled/plan.ts").TaskCommand["operation"];
  visual?: boolean;
  rebalancePreview?: boolean;
  steerTarget?: number;
  research?: import("../../research/index.ts").ResearchBrief;
  allowed: boolean;
  category: string;
  reason: string;
  providerId?: string;
  model?: string;
  unavailableRoute?: { providerId: string; model: string };
  bypassed?: boolean;
  transient?: boolean;
};

export type UserAgentSseEvent =
  | {
      type: "progress";
      operationId: string;
      progress: UserAgentProgress;
    }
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
      type: "system_sync";
      operationId: string;
      scopes: Array<"watchlist" | "investment_profile" | "guardrails" | "profile">;
      profile?: UserProfileBundle;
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

// Private routing information. Never include this in ResearchAgent's lead or shared finding.
export type NewsBatch = { tickers: string[]; runId: string };
export type BriefingDelivery = {
  accepted: boolean;
  briefingId?: string;
  threadItemId?: string;
  retryable?: boolean;
  newsItem?: PortfolioNewsItem;
};

export type UserProactiveEventInput =
  | ({ kind: "portfolio_news"; newsBatch?: NewsBatch } & PortfolioNewsItem)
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
      kind: "research_published";
      eventKey: string;
      publicationId: string;
      skillId: keyof typeof PROACTIVE_RESEARCH_BADGES;
      ticker: string;
      accessionNumber?: string | null;
      title: string;
      summary: string;
      versionNumber: number;
      publishedAt: string;
    }
  | {
      kind: "macro_signal";
      eventKey: string;
      snapshotId: string;
      asOf: string;
      signal: MacroSignal;
      relatedSignals?: MacroSignal[];
      yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
      valuationPack?: MacroValuationPack | null;
    }
  | {
      kind: "macro_sync";
      eventKey: string;
      snapshotId: string;
      asOf: string;
      valuationPack: MacroValuationPack;
    }
  | {
      kind: "market_signals_batch";
      eventKey: string;
      asOfDate: string;
      pricesByTicker: Record<string, number>;
      signals: TechnicalSwingSignal[];
    }
  | {
      kind: "earnings_preview";
      eventKey: string;
      ticker: string;
      reportDate: string;
      daysUntil: number;
      estimateEps: number | null;
      currency: string | null;
      displayName?: string | null;
    }
  | {
      kind: "option_expiry";
      eventKey: string;
      ticker: string;
      contractLabel: string;
      expirationDate: string;
      daysToExpiry: number;
      notionalValue: number;
      strikePrice?: number | null;
      optionType?: string | null;
    }
  | {
      kind: "scheduled_digest";
      eventKey: string;
      windowKey: string;
      cadence: ReportingCadence;
    };
