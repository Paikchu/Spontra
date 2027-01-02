import {
  hydrateMacroSignalsFromSnapshot,
  type MacroSignal,
  type MacroSignalCategory,
  type MacroSnapshotSummary,
  type MacroValuationPack,
  type MacroYieldCurveAnalysis,
} from "../../../foundation/macro/index.ts";
import { analyzeMacroPortfolio, type MacroPortfolioContext } from "./macro-portfolio.ts";
import { chatSurface, insightSurface } from "./a2ui.ts";
import { visualSurface } from "./visual-spec.ts";
import { researchSurface } from "./visual-layout.ts";
import type {
  MacroSignalCard,
  RebalanceSimCard,
  UserRiskGuardrail,
  ReportLinkCard,
  UserAgentBubble,
  UserAgentCard,
  UserAgentSseEvent,
  UserAgentStateResponse,
  UserBriefingItem,
  UserBriefingSeverity,
  UserBriefingTarget,
} from "./contract.ts";

function focusTabForCategory(category: MacroSignal["category"]): string {
  switch (category) {
    case "yield_curve":
    case "credit_stress":
    case "real_rates":
    case "inflation":
      return "rates_credit";
    case "liquidity":
    case "volatility_positioning":
      return "liquidity_flows";
    case "growth_labor":
      return "growth_policy";
    default:
      return "overview";
  }
}

const topic: Record<MacroSignalCategory, string> = {
  yield_curve: "美债曲线",
  credit_stress: "信用利差",
  real_rates: "美债利率",
  liquidity: "美元流动性",
  inflation: "通胀",
  growth_labor: "就业与增长",
  volatility_positioning: "市场波动",
};

function badgeForSignal(signal: Pick<MacroSignal, "severity" | "category">): string {
  const status = signal.severity === "critical" ? "重点预警" : signal.severity === "alert" ? "预警" : "监测";
  return `${topic[signal.category]} · ${status}`;
}

// Stored signal titles and summaries can contain old interpretations. Only carry
// the measurements into new alerts, follow-up questions and model context.
function metricText(metrics: MacroSignal["metrics"]) {
  return metrics.map((m) => `${m.labelZh} ${m.value}`).join(" · ");
}

export type PersonalizedMacroDelivery = {
  card: MacroSignalCard;
  bubbles: UserAgentBubble[];
  briefingTitle: string;
  briefingSummary: string;
  severity: UserBriefingSeverity;
};

type MacroCardInput = Pick<MacroSignal,
  "signalId" | "category" | "severity" | "transition" | "asOf" | "metrics" | "nominal10yShock"
>;

function buildMacroCard(signal: MacroCardInput, context: MacroPortfolioContext, badge: string) {
  const { brief, ...impact } = analyzeMacroPortfolio(signal.category, context, signal.nominal10yShock);
  const primary = impact.affectedHoldings[0];
  const card: MacroSignalCard = {
    kind: "macro_signal",
    cardId: `mac_${crypto.randomUUID().slice(0, 12)}`,
    signalId: signal.signalId,
    category: signal.category,
    severity: signal.severity,
    transition: signal.transition,
    nominal10yShock: signal.nominal10yShock,
    badge,
    title: metricText(signal.metrics.slice(0, 2)) || topic[signal.category],
    asOf: signal.asOf,
    metrics: signal.metrics.slice(0, 4),
    ...impact,
    suggestedFollowUps: [
      `请结合最新数据解读${topic[signal.category]}指标，说明依据和不确定性`,
      ...(primary ? [`解释 ${primary.ticker} 的压力测试结果和测算局限`] : []),
      context.hasPortfolioAccess
        ? `结合我的持仓分析${topic[signal.category]}数据`
        : `结合我的自选股分析${topic[signal.category]}数据`,
    ],
    target: {
      kind: "macro_stage",
      focusTab: focusTabForCategory(signal.category),
      seriesId: null,
      signalId: signal.signalId,
    },
  };
  return { card, brief };
}

export function buildPersonalizedMacroSignalDelivery(input: MacroPortfolioContext & {
  signal: MacroSignal;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
}): PersonalizedMacroDelivery {
  const { signal } = input;
  const { card, brief } = buildMacroCard(signal, input, badgeForSignal(signal));
  return {
    card,
    bubbles: [{ bubbleId: `mb_${crypto.randomUUID().slice(0, 8)}`, text: brief }],
    briefingTitle: `${card.badge} · ${card.title}`,
    briefingSummary: brief,
    severity: signal.severity === "critical" ? "high" : signal.severity === "alert" ? "watch" : "info",
  };
}

const macroRules = {
  macro_curve_10y_2y_below: { category: "yield_curve", label: "10Y−2Y", seriesId: "macro_us_curve_10y_2y" },
  macro_curve_10y_3m_below: { category: "yield_curve", label: "10Y−3M", seriesId: "macro_us_curve_10y_3m" },
  macro_hy_oas_above: { category: "credit_stress", label: "高收益债利差", seriesId: "macro_us_hy_oas" },
  macro_real_10y_above: { category: "real_rates", label: "10 年期实际利率", seriesId: "macro_us_tips_10y_real" },
} as const;

export function buildMacroGuardrailDelivery(
  breaches: readonly { rule: UserRiskGuardrail; detail: string }[],
  pack: Pick<MacroValuationPack, "asOf" | "activeSignals">,
  context: MacroPortfolioContext,
  signals: readonly MacroSignal[] = [],
) {
  const { asOf } = pack;
  const groups = new Map<MacroSignalCategory, MacroCardInput>();
  for (const { rule } of breaches) {
    if (!Object.hasOwn(macroRules, rule.kind)) continue;
    const { category, label, seriesId } = macroRules[rule.kind as keyof typeof macroRules];
    const group = groups.get(category) ?? {
      signalId: `guardrail_${category}`, category, severity: "alert", transition: "new",
      asOf, metrics: [] as MacroSignal["metrics"],
    };
    if (!group.metrics.some((m) => m.seriesId === seriesId)) {
      group.metrics.push({
        seriesId, labelZh: label, labelEn: seriesId,
        value: `${rule.lastObservedValue}${rule.unit === "bps" ? "bp" : "%"}`,
      });
    }
    groups.set(category, group);
  }
  const deliveries = [...groups.values()].map((rule) => {
    // The cron dispatches signals from the same snapshot one at a time. A matching
    // guardrail may therefore arrive before its public signal. Keep a separate
    // falling-yield scenario when the personal rule concerns high real rates.
    const full = signals.find((s) => s.category === rule.category && s.asOf === asOf);
    const summary = pack.activeSignals?.find((s) => s.category === rule.category &&
      (s.severity === "critical" || s.severity === "alert"));
    const signal = full ?? (summary && { ...rule, ...summary });
    return signal && signal.nominal10yShock !== "down"
      ? buildMacroCard(signal, context, `个人红线 · ${badgeForSignal(signal)}`)
      : buildMacroCard(rule, context, "个人宏观红线");
  });
  const details = breaches.map((b) => b.detail);
  return {
    text: `**宏观风控红线已触发**\n${details.map((detail) => `- ${detail}`).join("\n")}`,
    cards: deliveries.map((d) => d.card),
    summary: [details[0], deliveries[0]?.brief, ...(breaches.length > 1 ? [`共触发 ${breaches.length} 条红线。`] : [])].filter(Boolean).join(" "),
  };
}

export function formatCompactMacroSystemContext(
  summary: MacroSnapshotSummary | null | undefined,
  pack: MacroValuationPack | null | undefined,
): string {
  if (!summary && !pack) {
    return "- 宏观实时账本：暂未同步（需要时可调用 read_macro_monitor 核查）";
  }
  const asOf = summary?.asOf ?? pack?.asOf ?? "--";
  const rf10y = pack?.discountAnchors.riskFree10y != null ? `${(pack.discountAnchors.riskFree10y * 100).toFixed(2)}%` : "--";
  const erp = pack?.discountAnchors.impliedErp != null ? `${(pack.discountAnchors.impliedErp * 100).toFixed(2)}%` : "--";
  const s10y2y = pack?.discountAnchors.curveSlope10y2yBps != null ? `${Math.round(pack.discountAnchors.curveSlope10y2yBps)}bps` : "--";
  const s10y3m = pack?.discountAnchors.curveSlope10y3mBps != null ? `${Math.round(pack.discountAnchors.curveSlope10y3mBps)}bps` : "--";
  const hy = pack?.discountAnchors.hyOasBps != null ? `${Math.round(pack.discountAnchors.hyOasBps)}bps` : "--";
  const hydrated = hydrateMacroSignalsFromSnapshot({
    asOf,
    summary,
    valuationPack: pack,
  });
  const curve = hydrated.yieldCurveAnalysis;
  const activeSignals = hydrated.signals.filter((s) => s.active || s.severity !== "normal");

  const lines: string[] = [
    `- 宏观账本日期：${asOf}`,
    `- 关键估值锚：10Y 美债 ${rf10y}｜10Y-2Y ${s10y2y}｜10Y-3M ${s10y3m}｜隐含 ERP ${erp}｜HY OAS ${hy}`,
  ];
  if (curve) {
    lines.push(
      `- 美债收益率曲线状态：${curve.status}（${curve.isInverted ? `已倒挂 ${curve.inversionDurationDays} 个交易日` : "未倒挂"}）`,
    );
  }
  if (activeSignals.length) {
    const top = activeSignals
      .slice(0, 4)
      .map((s) => `[${s.severity}/${s.transition}] ${topic[s.category]}（${metricText(s.metrics.slice(0, 4))}）`)
      .join("；");
    lines.push(`- 当前活跃宏观监测信号（${activeSignals.length} 项）：${top}`);
  } else {
    lines.push("- 当前活跃宏观监测信号：0 项");
  }
  return lines.join("\n");
}

export function buildMacroSignalDedupKeys(signal: Pick<MacroSignal, "signalId" | "severity" | "transition" | "nominal10yShock">, asOf: string): {
  isFreshTransition: boolean;
  eventKey: string;
  asOfDeliveryKey: string;
  cooldownKey: string;
} {
  const isFreshTransition =
    signal.transition === "new" || signal.transition === "escalated" || signal.transition === "uninverted";
  const phaseTag = isFreshTransition
    ? signal.transition + (signal.nominal10yShock ? "-" + signal.nominal10yShock : "")
    : "active";
  return {
    isFreshTransition,
    eventKey: `macro-signal:${signal.signalId}:${phaseTag}:${asOf}`,
    asOfDeliveryKey: `macro-signal-asof:${signal.signalId}:${asOf}:${signal.severity}:${phaseTag}`,
    cooldownKey: `macro-signal:${signal.signalId}`,
  };
}

export type PendingMacroSignalDelivery = {
  signal: MacroSignal;
  dedup: ReturnType<typeof buildMacroSignalDedupKeys>;
};

export function selectPendingMacroSignalsForSync(input: {
  signals: readonly MacroSignal[];
  asOf: string;
  isDelivered: (dedup: ReturnType<typeof buildMacroSignalDedupKeys>) => boolean;
  isPersistOnCooldown: (dedup: ReturnType<typeof buildMacroSignalDedupKeys>) => boolean;
  maxCandidates?: number;
}): PendingMacroSignalDelivery[] {
  const cap = Math.max(1, input.maxCandidates ?? 2);
  const isFreshTransition = (t: MacroSignal["transition"]): boolean =>
    t === "new" || t === "escalated" || t === "uninverted";
  const topAlerts = input.signals
    .filter((s) => s.severity === "critical" || s.severity === "alert")
    .sort((a, b) => {
      const rankDiff = (b.severity === "critical" ? 1 : 0) - (a.severity === "critical" ? 1 : 0);
      if (rankDiff !== 0) return rankDiff;
      return Number(isFreshTransition(b.transition)) - Number(isFreshTransition(a.transition));
    })
    .slice(0, cap);

  const eligible: PendingMacroSignalDelivery[] = [];
  for (const signal of topAlerts) {
    const dedup = buildMacroSignalDedupKeys(signal, input.asOf);
    if (input.isDelivered(dedup)) continue;
    if (!dedup.isFreshTransition && input.isPersistOnCooldown(dedup)) continue;
    eligible.push({ signal, dedup });
  }

  const fresh = eligible.filter((item) => item.dedup.isFreshTransition);
  if (fresh.length > 0) return fresh;
  return eligible.slice(0, 1);
}

export function adaptBriefingTargetForLegacyClient(
  target: UserBriefingTarget,
  fallbackTitle?: string | null,
): UserBriefingTarget {
  if (target.kind !== "macro_stage") return target;
  return {
    kind: "market_report",
    researchKind: "macro",
    reportId: target.signalId || "macro_live_stage",
    title: fallbackTitle ?? "宏观舞台与收益率曲线",
  };
}

// Old iOS decoders require two fields even when no caption is displayed.
// Filter stored copy on replay as well as when delivering a new chart.
function projectVisualCard(card: RebalanceSimCard | ReportLinkCard, legacy: boolean) {
  const result = { ...card };
  if (result.kind==="report_link") { delete result.visualPlan; delete result.composition; }
  if (legacy) result.summary = "";
  else delete result.summary;
  if (result.kind === "rebalance_sim") {
    const simulation = { ...result.simulation };
    if (legacy) simulation.appliedSummary = [];
    else delete simulation.appliedSummary;
    simulation.actions = simulation.actions.map(({ ticker, action, value, positionId }) => ({
      ticker, action, value, positionId,
    }));
    result.simulation = simulation;
  }
  return result;
}

export function adaptUserAgentCardForLegacyClient(card: UserAgentCard): UserAgentCard {
  if (card.kind === "rebalance_sim" || (card.kind === "report_link" && card.target.kind === "private_research")) {
    return projectVisualCard(card, true);
  }
  if (card.kind === "report_link") {
    const adaptedTarget = adaptBriefingTargetForLegacyClient(card.target, card.title);
    return adaptedTarget === card.target ? card : { ...card, target: adaptedTarget };
  }
  if (card.kind !== "macro_signal") return card;
  const fallbackCard: ReportLinkCard = {
    kind: "report_link",
    cardId: card.cardId,
    badge: card.badge,
    title: card.title,
    summary: `${card.whatItMeans.slice(0, 120)} ${card.portfolioImpact.slice(0, 120)}`.trim(),
    ticker: card.affectedHoldings[0]?.ticker ?? null,
    publishedAt: card.asOf,
    target: adaptBriefingTargetForLegacyClient(card.target, card.title),
  };
  return fallbackCard;
}

export function adaptUserBriefingsForLegacyClient(briefings: readonly UserBriefingItem[]): UserBriefingItem[] {
  return briefings.map((briefing) => ({
    ...briefing,
    target: adaptBriefingTargetForLegacyClient(briefing.target, briefing.title),
  }));
}

const COMPANION_CARD_KINDS = new Set([
  "onboarding_choice",
  "watchlist_sync",
  "brokerage_connect",
  "reporting_cadence",
  "proactive_signal",
]);

function adaptBriefingCategoryForLegacy(category: UserBriefingItem["category"]): UserBriefingItem["category"] {
  if (
    category === "technical_signal" ||
    category === "earnings_preview" ||
    category === "option_alert" ||
    category === "digest"
  ) {
    return "market";
  }
  return category;
}

type ChatCapabilities = {
  supportsMacroSignalCard: boolean;
  supportsPrivateResearch: boolean;
  supportsCompanionV1: boolean;
  supportsA2UI: boolean;
  supportsCharts?: boolean;
  supportsComposition?: boolean;
  supportsProgress?: boolean;
};

function clientCards(
  cards: UserAgentCard[], options: ChatCapabilities, hasPortfolioAccess: boolean, completedChat: boolean,
): UserAgentCard[] {
  const visible: UserAgentCard[] = [];
  let canPresent = completedChat && options.supportsA2UI;
  for (const card of cards) {
    if (card.kind === "composition") {
      const snapshot=card.snapshot;
      if (!canPresent || !options.supportsComposition || !snapshot || (snapshot.requiresPortfolio && !hasPortfolioAccess)) continue;
      const ui=visualSurface(card.cardId,snapshot);
      if (ui) {
        visible.push({kind:card.kind,cardId:card.cardId,requiresPortfolio:snapshot.requiresPortfolio,ui});
        canPresent=false;
      }
      continue;
    }
    if (card.kind === "insight") {
      const snapshot = card.snapshot;
      if (!canPresent || !options.supportsCharts || !snapshot ||
          (["allocation","stress","limits"].includes(snapshot.intent) && !hasPortfolioAccess)) continue;
      const ui = insightSurface(card.cardId, snapshot);
      if (ui) {
        visible.push({ kind: card.kind, cardId: card.cardId, ui });
        canPresent = false;
      }
      continue;
    }
    if (!options.supportsCompanionV1 && COMPANION_CARD_KINDS.has(card.kind)) continue;
    const privateReport = card.kind === "report_link" && card.target.kind === "private_research";
    if (privateReport && !options.supportsPrivateResearch) continue;
    if (card.kind === "rebalance_sim" && !hasPortfolioAccess) continue;
    if (privateReport || card.kind === "rebalance_sim") {
      const composed = privateReport && options.supportsComposition && card.visualPlan !== undefined;
      const ui = canPresent && !composed ? chatSurface(card) : undefined;
      const result = { ...projectVisualCard(card, !options.supportsCharts), ui };
      if (canPresent && composed && result.kind==="report_link" && card.kind==="report_link") {
        result.composition=researchSurface(card);
        if (result.composition) canPresent=false;
      }
      if (!ui && result.kind === "report_link") delete result.impactPreview;
      if (ui) canPresent = false;
      visible.push(result);
    } else {
      visible.push(options.supportsMacroSignalCard ? card : adaptUserAgentCardForLegacyClient(card));
    }
  }
  return visible;
}

export function adaptUserAgentStateForClient(
  state: UserAgentStateResponse,
  options: ChatCapabilities,
): UserAgentStateResponse {
  const items = state.items.map((item) => ({
    ...item,
    toolSteps: options.supportsProgress ? [] : item.toolSteps,
    cards: clientCards(item.cards, options, state.hasPortfolioAccess, item.origin === "chat" && item.status === "completed"),
  }));
  const briefings = (options.supportsMacroSignalCard ? state.briefings : adaptUserBriefingsForLegacyClient(state.briefings))
    .map((b) => (options.supportsCompanionV1 ? b : { ...b, category: adaptBriefingCategoryForLegacy(b.category) }));
  return {
    ...state,
    ...(!options.supportsProgress ? { pendingResearchProgress: undefined } : {}),
    items,
    briefings,
    ...(options.supportsCompanionV1
      ? {}
      : { investmentProfile: undefined, reportingPolicy: undefined, watchlistItems: undefined }),
  };
}

export function adaptUserAgentSseEventForClient(
  event: UserAgentSseEvent,
  options: ChatCapabilities & { hasPortfolioAccess: boolean },
): UserAgentSseEvent | null {
  if (event.type === "progress" && !options.supportsProgress) return null;
  if (options.supportsProgress && (event.type === "tool_status" || event.type === "bubble_delta")) return null;
  if (options.supportsProgress && event.type === "ack") {
    return { ...event, userItem: { ...event.userItem, toolSteps: [] } };
  }
  if (!options.supportsCompanionV1 && event.type === "system_sync") return null;
  if (event.type === "card") {
    const [card] = clientCards([event.card], options, options.hasPortfolioAccess, true);
    return card ? { ...event, card } : null;
  }
  if ("assistantItem" in event && event.assistantItem) {
    const item = event.assistantItem;
    const cards = clientCards(item.cards, options, options.hasPortfolioAccess, event.type === "done");
    return { ...event, assistantItem: { ...item, cards, toolSteps: options.supportsProgress ? [] : item.toolSteps } };
  }
  return event;
}
