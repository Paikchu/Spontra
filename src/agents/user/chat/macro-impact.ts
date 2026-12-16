import type { ValuationResponse } from "../../company/valuation/contract.ts";
import {
  hydrateMacroSignalsFromSnapshot,
  type MacroSignal,
  type MacroSnapshotSummary,
  type MacroValuationPack,
  type MacroYieldCurveAnalysis,
} from "../../market/macro/index.ts";
import {
  computePortfolioMacroStressTests,
  type PortfolioDashboardResponse,
} from "../portfolio-risk/index.ts";
import type {
  MacroSignalCard,
  MacroSignalCardHoldingImpact,
  ReportLinkCard,
  UserAgentBubble,
  UserAgentCard,
  UserAgentSseEvent,
  UserAgentStateResponse,
  UserBriefingItem,
  UserBriefingSeverity,
  UserBriefingTarget,
} from "./contract.ts";

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatMoneyCompact(amount: number, currency = "USD"): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  const prefix = currency === "USD" ? "$" : `${currency} `;
  if (abs >= 1_000_000) return `${sign}${prefix}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${prefix}${(abs / 1_000).toFixed(1)}k`;
  return `${sign}${prefix}${Math.round(abs)}`;
}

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

function badgeForSignal(signal: MacroSignal): string {
  const prefix = signal.severity === "critical" ? "高危预警" : signal.severity === "alert" ? "宏观预警" : "宏观观察";
  switch (signal.category) {
    case "yield_curve":
      return `美债倒挂 · ${prefix}`;
    case "credit_stress":
      return `信用利差 · ${prefix}`;
    case "real_rates":
      return `实际利率 · ${prefix}`;
    case "liquidity":
      return `美元流动性 · ${prefix}`;
    case "inflation":
      return `通胀体制 · ${prefix}`;
    case "growth_labor":
      return `就业与增长 · ${prefix}`;
    case "volatility_positioning":
      return `波动与杠杆 · ${prefix}`;
  }
}

function preferredStressIdForSignal(signal: MacroSignal): string[] {
  switch (signal.category) {
    case "yield_curve":
    case "growth_labor":
      return ["yield_curve_inversion_recession", "credit_crunch_risk_off", "rates_higher_for_longer"];
    case "credit_stress":
    case "liquidity":
    case "volatility_positioning":
      return ["credit_crunch_risk_off", "yield_curve_inversion_recession", "rates_higher_for_longer"];
    case "real_rates":
      return ["rates_higher_for_longer", "stagflation_double_squeeze", "credit_crunch_risk_off"];
    case "inflation":
      return ["stagflation_double_squeeze", "rates_higher_for_longer", "credit_crunch_risk_off"];
  }
}

export type PersonalizedMacroDelivery = {
  card: MacroSignalCard;
  bubbles: UserAgentBubble[];
  briefingTitle: string;
  briefingSummary: string;
  severity: UserBriefingSeverity;
};

/**
 * Deterministically personalizes a macro risk signal (such as US Treasury yield curve inversion)
 * against the user's real brokerage portfolio and covered company valuations, producing a rich
 * `MacroSignalCard`, concise ChatGPT Dots bubbles, and a briefing summary.
 */
export function buildPersonalizedMacroSignalDelivery(input: {
  signal: MacroSignal;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  portfolioDashboard?: PortfolioDashboardResponse | null;
  companyValuations?: ReadonlyArray<{ ticker: string; valuation: ValuationResponse | null }>;
  watchlist?: readonly string[];
}): PersonalizedMacroDelivery {
  const { signal, portfolioDashboard } = input;
  const snapshot = portfolioDashboard?.snapshot ?? null;
  const baseCurrency = portfolioDashboard?.baseCurrency ?? snapshot?.baseCurrency ?? "USD";
  const hasHoldings = Boolean(snapshot && snapshot.positions.length > 0 && snapshot.exposure.netEquity > 0);

  // 1. Personalize portfolio impact
  let portfolioImpact = signal.portfolioImpactZh;
  if (hasHoldings && snapshot) {
    const exp = snapshot.exposure;
    const margin = snapshot.margin;
    const macroStressList = portfolioDashboard?.marketContext.macroStressTests?.length
      ? portfolioDashboard.marketContext.macroStressTests
      : computePortfolioMacroStressTests({
          positions: snapshot.positions,
          exposure: exp,
          margin,
          marketContext: portfolioDashboard?.marketContext ?? null,
        });
    const recessionStress = macroStressList.find((s) => s.scenarioId === "yield_curve_inversion_recession")
      ?? macroStressList[0]
      ?? null;
    const creditStress = macroStressList.find((s) => s.scenarioId === "credit_spread_widening_repricing") ?? null;
    const primaryStress =
      signal.category === "credit_stress" || signal.category === "liquidity"
        ? (creditStress ?? recessionStress)
        : (recessionStress ?? creditStress);

    const topHolding = exp.underlyingExposures[0] ?? null;
    const leverageNote =
      margin && margin.leverageRatio > 1.05
        ? `杠杆率约 ${margin.leverageRatio.toFixed(2)}x（保证金状态 ${margin.status === "healthy" ? "健康" : margin.status === "watch" ? "关注" : "警戒"}）`
        : "无明显融资杠杆";
    const stressClause = primaryStress
      ? `在「${primaryStress.label}」情景下组合预计回撤 ${round1(primaryStress.estimatedDrawdownPct)}%（约 ${formatMoneyCompact(primaryStress.estimatedPnl, baseCurrency)}）${primaryStress.marginUtilizationAfterShock !== null ? `，冲击后保证金占用约 ${round1(primaryStress.marginUtilizationAfterShock)}%` : ""}。`
      : "";
    const concentrationClause = topHolding
      ? `最大底层持仓为 ${topHolding.ticker}（权重 ${round1(topHolding.weightPct)}%），`
      : "";

    portfolioImpact = `结合你当前实盘组合：现金占比 ${round1(exp.cashWeightPct)}%，${concentrationClause}${leverageNote}。${stressClause}${signal.portfolioImpactZh}`;
  } else if (input.watchlist?.length) {
    portfolioImpact = `当前账号未绑定实盘持仓（自选股 ${input.watchlist.slice(0, 5).join("、")}）。${signal.portfolioImpactZh}`;
  }

  // 2. Personalize company valuation impact
  const weightByTicker = new Map<string, number>();
  const researchLinkByTicker = new Map<string, { pricePosition: "below" | "within" | "above" | null; gapToBasePct: number | null }>();
  if (snapshot) {
    for (const u of snapshot.exposure.underlyingExposures) {
      weightByTicker.set(u.ticker.toUpperCase(), round1(u.weightPct));
    }
    for (const p of snapshot.positions) {
      if (p.researchLink?.covered && !researchLinkByTicker.has(p.ticker.toUpperCase())) {
        researchLinkByTicker.set(p.ticker.toUpperCase(), {
          pricePosition: p.researchLink.pricePosition,
          gapToBasePct: p.researchLink.gapToBasePct,
        });
      }
    }
  }

  const preferredStressIds = preferredStressIdForSignal(signal);
  const affectedHoldings: MacroSignalCardHoldingImpact[] = [];
  const seenTickers = new Set<string>();

  for (const entry of input.companyValuations ?? []) {
    const ticker = entry.ticker.toUpperCase();
    if (!ticker || seenTickers.has(ticker)) continue;
    seenTickers.add(ticker);
    const val = entry.valuation;
    const weightPct = weightByTicker.get(ticker) ?? null;
    const priceGuide = val?.priceGuide;
    const linkFallback = researchLinkByTicker.get(ticker);
    const pricePosition = priceGuide?.status === "available" ? priceGuide.position : (linkFallback?.pricePosition ?? null);
    const gapToBasePct = priceGuide?.status === "available"
      ? round1(priceGuide.gapToBase * 100)
      : (linkFallback?.gapToBasePct ?? null);
    const stressTests = val?.report?.model?.macroStressTests ?? [];
    let matchedStress = null;
    for (const id of preferredStressIds) {
      matchedStress = stressTests.find((s) => s.id === id) ?? null;
      if (matchedStress) break;
    }
    const stressDrawdownPct = matchedStress ? round1(matchedStress.changePercent) : null;
    const posLabel = pricePosition === "above"
      ? "高于估值区间"
      : pricePosition === "below"
        ? "低于估值区间"
        : pricePosition === "within"
          ? "估值区间内"
          : "已覆盖";

    const noteParts: string[] = [];
    if (weightPct !== null) noteParts.push(`持仓 ${weightPct}%`);
    noteParts.push(posLabel);
    if (stressDrawdownPct !== null) {
      noteParts.push(`压测估值 ${stressDrawdownPct > 0 ? "+" : ""}${stressDrawdownPct}%`);
    } else if (gapToBasePct !== null) {
      noteParts.push(`距基准价 ${gapToBasePct > 0 ? "+" : ""}${gapToBasePct}%`);
    }

    affectedHoldings.push({
      ticker,
      weightPct,
      pricePosition,
      gapToBasePct,
      stressDrawdownPct,
      note: noteParts.join(" · "),
    });
  }

  // Fallback to held positions with researchLink if companyValuations wasn't preloaded
  if (affectedHoldings.length === 0 && snapshot) {
    for (const u of snapshot.exposure.underlyingExposures.slice(0, 4)) {
      const link = researchLinkByTicker.get(u.ticker.toUpperCase());
      if (!link) continue;
      const posLabel = link.pricePosition === "above" ? "高于估值区间" : link.pricePosition === "below" ? "低于估值区间" : "估值区间内";
      affectedHoldings.push({
        ticker: u.ticker.toUpperCase(),
        weightPct: round1(u.weightPct),
        pricePosition: link.pricePosition,
        gapToBasePct: link.gapToBasePct,
        stressDrawdownPct: null,
        note: `持仓 ${round1(u.weightPct)}% · ${posLabel}`,
      });
    }
  }

  affectedHoldings.sort((a, b) => (b.weightPct ?? -1) - (a.weightPct ?? -1));
  const topAffected = affectedHoldings.slice(0, 4);

  let valuationImpact = signal.valuationImpactZh;
  if (topAffected.length > 0) {
    const tickerLines = topAffected.map((h) => `${h.ticker}（${h.note}）`).join("；");
    valuationImpact = `针对你持仓/关注的已覆盖公司：${tickerLines}。${signal.valuationImpactZh}`;
  }

  const target = {
    kind: "macro_stage" as const,
    focusTab: focusTabForCategory(signal.category),
    seriesId: null,
    signalId: signal.signalId,
  };

  const suggestedFollowUps = hasHoldings
    ? [
        signal.category === "yield_curve"
          ? "按当前国债收益率倒挂情景，推演减仓高弹性头寸 15% 的风险变化"
          : `按「${signal.titleZh}」推演降低组合波动的调仓方案`,
        `拆解${topAffected[0] ? ` ${topAffected[0].ticker} 等` : ""}重仓股的 DCF 估值受此宏观信号影响有多大`,
        signal.category === "yield_curve"
          ? "帮我设置 10Y-2Y 利差与组合现金比例风控红线"
          : "帮我检查并补充对应的宏观与仓位风控红线",
      ]
    : [
        `结合我的自选股拆解「${signal.titleZh}」对公司估值 WACC 和盈利的影响`,
        "帮我设置美债 10Y-2Y 倒挂或高收益利差宏观风控红线",
        "展开讲讲历史上类似宏观信号出现后 6–12 个月的资产表现",
      ];

  const card: MacroSignalCard = {
    kind: "macro_signal",
    cardId: `mac_${crypto.randomUUID().slice(0, 8)}`,
    signalId: signal.signalId,
    category: signal.category,
    severity: signal.severity,
    transition: signal.transition,
    badge: badgeForSignal(signal),
    title: signal.titleZh,
    asOf: signal.asOf,
    metrics: signal.metrics.slice(0, 4),
    whatItMeans: signal.whatItMeansZh,
    portfolioImpact,
    valuationImpact,
    affectedHoldings: topAffected,
    suggestedFollowUps,
    target,
  };

  const metricLine = signal.metrics
    .slice(0, 3)
    .map((m) => `${m.labelZh} **${m.value}**`)
    .join(" · ");

  const bubbles: UserAgentBubble[] = [
    {
      bubbleId: `mb_${crypto.randomUUID().slice(0, 8)}`,
      text: `**${card.badge}｜${signal.titleZh}**${metricLine ? `\n${metricLine}` : ""}\n\n**说明了什么**：${signal.whatItMeansZh}`,
    },
    {
      bubbleId: `mb_${crypto.randomUUID().slice(0, 8)}`,
      text: `**对仓位的影响**：${portfolioImpact}`,
    },
    {
      bubbleId: `mb_${crypto.randomUUID().slice(0, 8)}`,
      text: `**对公司估值的影响**：${valuationImpact}\n\n点下方卡片可直接进入宏观舞台看曲线与数据，也可以直接让我为你做调仓推演或设置宏观风控红线。`,
    },
  ];

  const severity: UserBriefingSeverity =
    signal.severity === "critical" ? "high" : signal.severity === "alert" ? "watch" : "info";

  return {
    card,
    bubbles,
    briefingTitle: `${card.badge} · ${signal.titleZh}`,
    briefingSummary: `${signal.summaryZh} ${hasHoldings ? "已结合你的实盘持仓与覆盖估值生成影响拆解。" : "已生成仓位与公司估值传导拆解。"}`.slice(0, 260),
    severity,
  };
}

/**
 * Formats a compact live macro telemetry & signal digest for injection into UserAgent's system prompt.
 */
export function formatCompactMacroSystemContext(
  summary: MacroSnapshotSummary | null | undefined,
  pack: MacroValuationPack | null | undefined,
): string {
  if (!summary && !pack) {
    return "- 宏观实时账本：暂未同步（需要时可调用 read_macro_monitor 核查）";
  }
  const asOf = summary?.asOf ?? pack?.asOf ?? "--";
  const regime = summary?.regime ?? pack?.regime ?? "unknown";
  const liq = summary?.liquidityRegime ?? "unavailable";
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
    `- 宏观账本日期：${asOf}｜宏观体制：${regime}｜流动性体制：${liq}`,
    `- 关键估值锚：10Y 美债 ${rf10y}｜10Y-2Y ${s10y2y}｜10Y-3M ${s10y3m}｜隐含 ERP ${erp}｜HY OAS ${hy}`,
  ];
  if (curve) {
    lines.push(
      `- 美债收益率曲线状态：${curve.status}（${curve.isInverted ? `已倒挂 ${curve.inversionDurationDays} 个交易日` : "未倒挂"}）— ${curve.headlineZh}`,
    );
  }
  if (activeSignals.length) {
    const top = activeSignals
      .slice(0, 4)
      .map((s) => `[${s.severity}/${s.transition}] ${s.titleZh}（${s.summaryZh.slice(0, 70)}）`)
      .join("；");
    lines.push(`- 当前活跃宏观监测信号（${activeSignals.length} 项）：${top}`);
  } else {
    lines.push("- 当前活跃宏观监测信号：无高危/预警级异动（正常监控中）");
  }
  return lines.join("\n");
}

/**
 * Canonical macro signal delivery deduplication keys shared across cron fan-out and readState sync
 * so the same signal + trading date is never emitted twice.
 */
export function buildMacroSignalDedupKeys(signal: Pick<MacroSignal, "signalId" | "severity" | "transition">, asOf: string): {
  isFreshTransition: boolean;
  eventKey: string;
  asOfDeliveryKey: string;
  cooldownKey: string;
} {
  const isFreshTransition =
    signal.transition === "new" || signal.transition === "escalated" || signal.transition === "uninverted";
  const phaseTag = isFreshTransition ? signal.transition : "active";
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

/**
 * Inspects up to the top `maxCandidates` (default 2, matching cron fan-out) active `critical`/`alert`
 * signals and selects undelivered eligible items without letting an already-delivered primary signal
 * shadow a newly fired secondary alert.
 */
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

/**
 * Downgrades `macro_stage` briefing targets to `market_report(macro)` for legacy iOS binaries
 * whose `UserBriefingTargetDTO` did not yet include `case "macro_stage"` (and would fall through to `.portfolio`).
 */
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

/**
 * Downgrades `macro_signal` cards to `report_link` cards for legacy iOS binaries
 * whose `UserAgentCardDTO.init(from:)` throws `DecodingError` on unknown card kinds.
 * The 3 Dots bubbles still carry the full Chinese 3-part analysis natively.
 */
export function adaptUserAgentCardForLegacyClient(card: UserAgentCard): UserAgentCard {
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

export function adaptUserAgentStateForLegacyClient(state: UserAgentStateResponse): UserAgentStateResponse {
  return {
    ...state,
    items: state.items.map((item) => ({
      ...item,
      cards: item.cards.map(adaptUserAgentCardForLegacyClient),
    })),
    briefings: adaptUserBriefingsForLegacyClient(state.briefings),
  };
}

export function adaptUserAgentSseEventForLegacyClient(event: UserAgentSseEvent): UserAgentSseEvent {
  if (event.type === "card") {
    return { ...event, card: adaptUserAgentCardForLegacyClient(event.card) };
  }
  if (event.type === "done" || event.type === "guard_blocked") {
    return {
      ...event,
      assistantItem: {
        ...event.assistantItem,
        cards: event.assistantItem.cards.map(adaptUserAgentCardForLegacyClient),
      },
    };
  }
  if (event.type === "error" && event.assistantItem) {
    return {
      ...event,
      assistantItem: {
        ...event.assistantItem,
        cards: event.assistantItem.cards.map(adaptUserAgentCardForLegacyClient),
      },
    };
  }
  return event;
}
