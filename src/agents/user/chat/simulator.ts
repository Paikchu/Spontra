import {
  computeExposureBreakdown,
  computeMarginBuffer,
  computePortfolioMacroStressTests,
  computeStressTests,
  normalizeSymbolTicker,
  type MarginBufferStatus,
  type PortfolioMarketContext,
  type PortfolioPosition,
  type PortfolioRiskSnapshot,
} from "../portfolio-risk/reader.ts";
import type { MacroValuationPack } from "../../../foundation/macro/index.ts";
import type {
  RebalanceActionInput,
  RebalanceMetricsSnapshot,
  RebalanceSimulationResult,
  RebalanceStressComparison,
  RebalanceTickerWeightDelta,
  UserRiskGuardrail,
  UserRiskGuardrailInput,
  UserRiskGuardrailKind,
  UserRiskGuardrailUnit,
} from "./contract.ts";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isMacroGuardrailKind(kind: UserRiskGuardrailKind): boolean {
  return (
    kind === "macro_curve_10y_2y_below" ||
    kind === "macro_curve_10y_3m_below" ||
    kind === "macro_hy_oas_above" ||
    kind === "macro_real_10y_above"
  );
}

function defaultUnitForKind(kind: UserRiskGuardrailKind): UserRiskGuardrailUnit {
  switch (kind) {
    case "min_margin_excess":
      return "usd";
    case "price_below":
    case "price_above":
      return "price";
    case "macro_curve_10y_2y_below":
    case "macro_curve_10y_3m_below":
    case "macro_hy_oas_above":
      return "bps";
    default:
      return "pct";
  }
}

export function defaultGuardrailLabel(input: UserRiskGuardrailInput): string {
  const ticker = input.ticker ? normalizeSymbolTicker(input.ticker) : "";
  switch (input.kind) {
    case "max_single_weight":
      return ticker ? `${ticker} 单票仓位上限 ≤ ${input.threshold}%` : `单票仓位上限 ≤ ${input.threshold}%`;
    case "max_underlying_weight":
      return ticker ? `${ticker} 底层聚合敞口上限 ≤ ${input.threshold}%` : `单底层聚合敞口上限 ≤ ${input.threshold}%`;
    case "min_cash_pct":
      return `现金比例下限 ≥ ${input.threshold}%`;
    case "min_margin_excess":
      return `保证金安全缓冲 ≥ $${Math.round(input.threshold).toLocaleString("en-US")}`;
    case "max_option_notional_pct":
      return `期权名义杠杆占比 ≤ ${input.threshold}%`;
    case "price_below":
      return `${ticker || "标的"} 跌破警戒价 $${input.threshold}`;
    case "price_above":
      return `${ticker || "标的"} 突破目标价 $${input.threshold}`;
    case "macro_curve_10y_2y_below":
      return `美债 10Y-2Y 利差跌破 ${input.threshold}bps`;
    case "macro_curve_10y_3m_below":
      return `美债 10Y-3M 利差跌破 ${input.threshold}bps`;
    case "macro_hy_oas_above":
      return `高收益信用利差 HY OAS 突破 ${input.threshold}bps`;
    case "macro_real_10y_above":
      return `10Y TIPS 实际利率突破 ${input.threshold}%`;
  }
}

export function normalizeGuardrailInput(
  raw: UserRiskGuardrailInput,
  nowIso: string,
  existingRuleId?: string,
): UserRiskGuardrail {
  const ticker = raw.ticker ? normalizeSymbolTicker(raw.ticker) || null : null;
  const threshold = Number.isFinite(raw.threshold) ? round2(raw.threshold) : 0;
  const unit = raw.unit ?? defaultUnitForKind(raw.kind);
  const label = raw.label?.trim() || defaultGuardrailLabel({ ...raw, ticker, threshold, unit });
  return {
    ruleId: existingRuleId || raw.ruleId?.trim() || `gr_${crypto.randomUUID().slice(0, 12)}`,
    kind: raw.kind,
    ticker,
    label,
    threshold,
    unit,
    enabled: raw.enabled !== false,
    lastState: "ok",
    lastObservedValue: null,
    lastTriggeredAt: null,
    updatedAt: nowIso,
  };
}

function toMetricsSnapshot(
  exposure: PortfolioRiskSnapshot["exposure"],
  margin: MarginBufferStatus | null,
): RebalanceMetricsSnapshot {
  return {
    netEquity: round2(exposure.netEquity),
    grossExposure: round2(exposure.grossExposure),
    netExposure: round2(exposure.netExposure),
    cashTotal: round2(exposure.cashTotal),
    cashWeightPct: round2(exposure.cashWeightPct),
    top1WeightPct: round2(exposure.top1WeightPct),
    top5WeightPct: round2(exposure.top5WeightPct),
    hhi: round2(exposure.hhi),
    optionNotional: round2(exposure.optionNotional),
    leverageRatio: round2(margin?.leverageRatio ?? exposure.factorExposures.gross_leverage_ratio ?? 0),
    excessLiquidity: margin ? round2(margin.excessLiquidity) : null,
    marginStatus: margin?.status ?? null,
  };
}

function clonePosition(pos: PortfolioPosition): PortfolioPosition {
  return {
    ...pos,
    optionDetails: pos.optionDetails ? { ...pos.optionDetails } : null,
    researchLink: pos.researchLink ? { ...pos.researchLink } : null,
  };
}

function scalePosition(pos: PortfolioPosition, factor: number): number {
  const prevValue = pos.estimatedBaseMarketValue;
  const clamped = Math.max(0, factor);
  pos.quantity = round2(pos.quantity * clamped);
  pos.marketValue = round2(pos.marketValue * clamped);
  pos.estimatedBaseMarketValue = round2(prevValue * clamped);
  if (pos.optionDetails) {
    pos.optionDetails.notionalValue = round2(pos.optionDetails.notionalValue * clamped);
  }
  return round2(pos.estimatedBaseMarketValue - prevValue);
}

export function simulatePortfolioRebalance(
  snapshot: PortfolioRiskSnapshot,
  actions: readonly RebalanceActionInput[],
  marketContext?: PortfolioMarketContext | null,
): RebalanceSimulationResult {
  const netEquity = snapshot.exposure.netEquity;
  const denom = Math.max(Math.abs(netEquity), 1);
  const positions = snapshot.positions.map(clonePosition);
  let cashTotal = snapshot.exposure.cashTotal;
  let marginDebt = snapshot.margin?.marginDebt ?? 0;
  const hasMarginAccount = snapshot.margin ? snapshot.margin.basis !== "cash_only" : false;
  const appliedSummary: string[] = [];

  const beforeWeightByTicker = new Map<string, number>();
  for (const u of snapshot.exposure.underlyingExposures) {
    beforeWeightByTicker.set(u.ticker, u.weightPct);
  }

  const deltaAmountByTicker = new Map<string, number>();

  for (const action of actions) {
    const ticker = normalizeSymbolTicker(action.ticker);
    if (!ticker) continue;

    const matched = action.positionId
      ? positions.filter((p) => p.positionId === action.positionId)
      : positions.filter(
          (p) =>
            !p.cashEquivalent &&
            (p.ticker === ticker || p.optionDetails?.underlyingTicker === ticker),
        );

    let totalDeltaBase = 0;

    if (action.action === "close_position") {
      for (const pos of matched) {
        totalDeltaBase += scalePosition(pos, 0);
      }
      appliedSummary.push(`平仓 ${ticker}（释放/变动 ${round2(-totalDeltaBase)} ${snapshot.baseCurrency}）`);
    } else if (action.action === "trim_pct") {
      const pct = Math.min(100, Math.max(0, action.value));
      const factor = 1 - pct / 100;
      for (const pos of matched) {
        totalDeltaBase += scalePosition(pos, factor);
      }
      appliedSummary.push(`减仓 ${ticker} ${round2(pct)}%（变动 ${round2(totalDeltaBase)} ${snapshot.baseCurrency}）`);
    } else if (action.action === "add_pct") {
      const pct = Math.min(500, Math.max(0, action.value));
      const factor = 1 + pct / 100;
      for (const pos of matched) {
        totalDeltaBase += scalePosition(pos, factor);
      }
      appliedSummary.push(`加仓 ${ticker} +${round2(pct)}%（变动 +${round2(totalDeltaBase)} ${snapshot.baseCurrency}）`);
    } else if (action.action === "set_target_weight_pct") {
      const targetPct = Math.min(100, Math.max(0, action.value));
      const targetValue = (targetPct / 100) * denom;
      const currentValue = matched.reduce((sum, p) => sum + p.estimatedBaseMarketValue, 0);
      if (matched.length > 0 && currentValue > 1e-6) {
        const factor = targetValue / currentValue;
        for (const pos of matched) {
          totalDeltaBase += scalePosition(pos, factor);
        }
      } else if (matched.length > 0 && currentValue < -1e-6) {
        for (const pos of matched) {
          totalDeltaBase += scalePosition(pos, 0);
        }
        if (targetValue > 0) {
          positions.push({
            positionId: `sim_${ticker}_${positions.length}`,
            accountId: "simulated",
            accountName: "Simulated Rebalance",
            brokerageName: "Simulated",
            ticker,
            displaySymbol: ticker,
            description: `${ticker} (模拟新增)`,
            assetType: "equity",
            quantity: 1,
            price: targetValue,
            costBasis: targetValue,
            marketValue: targetValue,
            estimatedBaseMarketValue: round2(targetValue),
            unrealizedPnl: 0,
            unrealizedPnlPct: 0,
            weightPct: round2(targetPct),
            currency: snapshot.baseCurrency,
            fxRateToBase: 1,
            sector: null,
            beta: 1.05,
            cashEquivalent: false,
            optionDetails: null,
            researchLink: null,
          });
          totalDeltaBase = round2(totalDeltaBase + targetValue);
        }
      } else if (targetValue > 0) {
        const synthetic: PortfolioPosition = {
          positionId: `sim_${ticker}_${positions.length}`,
          accountId: "simulated",
          accountName: "Simulated Rebalance",
          brokerageName: "Simulated",
          ticker,
          displaySymbol: ticker,
          description: `${ticker} (模拟新增)`,
          assetType: "equity",
          quantity: 1,
          price: targetValue,
          costBasis: targetValue,
          marketValue: targetValue,
          estimatedBaseMarketValue: round2(targetValue),
          unrealizedPnl: 0,
          unrealizedPnlPct: 0,
          weightPct: round2(targetPct),
          currency: snapshot.baseCurrency,
          fxRateToBase: 1,
          sector: null,
          beta: 1.05,
          cashEquivalent: false,
          optionDetails: null,
          researchLink: null,
        };
        positions.push(synthetic);
        totalDeltaBase = round2(targetValue);
      }
      appliedSummary.push(`将 ${ticker} 目标权重调整至 ${round2(targetPct)}%`);
    } else if (action.action === "delta_amount") {
      const delta = round2(action.value);
      const currentValue = matched.reduce((sum, p) => sum + p.estimatedBaseMarketValue, 0);
      if (matched.length > 0 && currentValue > 1e-6) {
        const nextTotal = Math.max(0, currentValue + delta);
        const factor = nextTotal / currentValue;
        for (const pos of matched) {
          totalDeltaBase += scalePosition(pos, factor);
        }
      } else if (matched.length > 0 && currentValue < -1e-6) {
        const nextTotal = currentValue + delta;
        if (nextTotal < 0) {
          const factor = nextTotal / currentValue;
          for (const pos of matched) {
            totalDeltaBase += scalePosition(pos, factor);
          }
        } else {
          for (const pos of matched) {
            totalDeltaBase += scalePosition(pos, 0);
          }
          if (nextTotal > 0.01) {
            positions.push({
              positionId: `sim_${ticker}_${positions.length}`,
              accountId: "simulated",
              accountName: "Simulated Rebalance",
              brokerageName: "Simulated",
              ticker,
              displaySymbol: ticker,
              description: `${ticker} (模拟新增)`,
              assetType: "equity",
              quantity: 1,
              price: nextTotal,
              costBasis: nextTotal,
              marketValue: nextTotal,
              estimatedBaseMarketValue: round2(nextTotal),
              unrealizedPnl: 0,
              unrealizedPnlPct: 0,
              weightPct: round2((nextTotal / denom) * 100),
              currency: snapshot.baseCurrency,
              fxRateToBase: 1,
              sector: null,
              beta: 1.05,
              cashEquivalent: false,
              optionDetails: null,
              researchLink: null,
            });
            totalDeltaBase = round2(totalDeltaBase + nextTotal);
          }
        }
      } else if (delta !== 0) {
        const nextDelta = delta;
        positions.push({
          positionId: `sim_${ticker}_${positions.length}`,
          accountId: "simulated",
          accountName: "Simulated Rebalance",
          brokerageName: "Simulated",
          ticker,
          displaySymbol: ticker,
          description: `${ticker} (模拟新增)`,
          assetType: "equity",
          quantity: nextDelta >= 0 ? 1 : -1,
          price: Math.abs(nextDelta),
          costBasis: Math.abs(nextDelta),
          marketValue: nextDelta,
          estimatedBaseMarketValue: nextDelta,
          unrealizedPnl: 0,
          unrealizedPnlPct: 0,
          weightPct: round2((Math.abs(nextDelta) / denom) * 100),
          currency: snapshot.baseCurrency,
          fxRateToBase: 1,
          sector: null,
          beta: 1.05,
          cashEquivalent: false,
          optionDetails: null,
          researchLink: null,
        });
        totalDeltaBase = nextDelta;
      }
      appliedSummary.push(
        `${delta >= 0 ? "增持" : "减持"} ${ticker} ${delta >= 0 ? "+" : ""}${round2(delta)} ${snapshot.baseCurrency}`,
      );
    }

    if (totalDeltaBase < 0) {
      let proceeds = Math.abs(totalDeltaBase);
      if (marginDebt > 0) {
        const debtPaydown = Math.min(marginDebt, proceeds);
        marginDebt = round2(marginDebt - debtPaydown);
        proceeds = round2(proceeds - debtPaydown);
      }
      cashTotal = round2(cashTotal + proceeds);
    } else if (totalDeltaBase > 0) {
      if (cashTotal >= totalDeltaBase) {
        cashTotal = round2(cashTotal - totalDeltaBase);
      } else {
        const shortfall = round2(totalDeltaBase - Math.max(0, cashTotal));
        cashTotal = round2(Math.min(0, cashTotal));
        marginDebt = round2(marginDebt + shortfall);
      }
    }

    deltaAmountByTicker.set(ticker, round2((deltaAmountByTicker.get(ticker) ?? 0) + totalDeltaBase));
  }

  const remainingPositions = positions.filter(
    (p) => Math.abs(p.estimatedBaseMarketValue) > 0.01 || Math.abs(p.quantity) > 1e-6,
  );
  for (const pos of remainingPositions) {
    pos.weightPct = round2((Math.abs(pos.estimatedBaseMarketValue) / denom) * 100);
  }

  const afterExposure = computeExposureBreakdown({
    positions: remainingPositions,
    netEquity,
    cashTotal,
    baseCurrency: snapshot.baseCurrency,
  });
  const afterMargin = computeMarginBuffer({
    positions: remainingPositions,
    netEquity,
    marginDebt,
    buyingPower: snapshot.margin?.buyingPower ?? null,
    hasMarginAccount: hasMarginAccount || marginDebt > 0,
  });
  const afterStress = computeStressTests({
    positions: remainingPositions,
    exposure: afterExposure,
    margin: afterMargin,
  });

  const beforeStressMap = new Map(snapshot.stressTests.map((s) => [s.scenarioId, s]));
  const baselineComparisons: RebalanceStressComparison[] = afterStress.map((afterItem) => {
    const beforeItem = beforeStressMap.get(afterItem.scenarioId);
    const beforePnl = beforeItem?.estimatedPnl ?? 0;
    return {
      scenarioId: afterItem.scenarioId,
      label: afterItem.label,
      beforeDrawdownPct: round2(beforeItem?.estimatedDrawdownPct ?? 0),
      afterDrawdownPct: round2(afterItem.estimatedDrawdownPct),
      beforePnl: round2(beforePnl),
      afterPnl: round2(afterItem.estimatedPnl),
      deltaPnl: round2(afterItem.estimatedPnl - beforePnl),
    };
  });

  let macroComparisons: RebalanceStressComparison[] = [];
  if (marketContext) {
    const beforeMacro = marketContext.macroStressTests?.length
      ? marketContext.macroStressTests
      : computePortfolioMacroStressTests({
          positions: snapshot.positions,
          exposure: snapshot.exposure,
          margin: snapshot.margin,
          marketContext,
        });
    const afterMacro = computePortfolioMacroStressTests({
      positions: remainingPositions,
      exposure: afterExposure,
      margin: afterMargin,
      marketContext,
    });
    const beforeMacroMap = new Map(beforeMacro.map((s) => [s.scenarioId, s]));
    macroComparisons = afterMacro.map((afterItem) => {
      const beforeItem = beforeMacroMap.get(afterItem.scenarioId);
      const beforePnl = beforeItem?.estimatedPnl ?? 0;
      return {
        scenarioId: afterItem.scenarioId,
        label: afterItem.label,
        beforeDrawdownPct: round2(beforeItem?.estimatedDrawdownPct ?? 0),
        afterDrawdownPct: round2(afterItem.estimatedDrawdownPct),
        beforePnl: round2(beforePnl),
        afterPnl: round2(afterItem.estimatedPnl),
        deltaPnl: round2(afterItem.estimatedPnl - beforePnl),
      };
    });
  }

  const prioritizeMacroStress = Boolean(
    marketContext?.yieldCurveInverted
    || marketContext?.yieldCurveStatus === "bull_steepening_uninvert"
    || marketContext?.activeMacroSignals?.some((s) => s.severity === "critical" || s.severity === "alert"),
  );
  const stressComparison: RebalanceStressComparison[] = prioritizeMacroStress
    ? [...macroComparisons, ...baselineComparisons]
    : [...baselineComparisons, ...macroComparisons];

  const afterWeightByTicker = new Map<string, number>();
  for (const u of afterExposure.underlyingExposures) {
    afterWeightByTicker.set(u.ticker, u.weightPct);
  }
  const touchedTickers = [...deltaAmountByTicker.keys()];
  const tickerDeltas: RebalanceTickerWeightDelta[] = touchedTickers.map((ticker) => ({
    ticker,
    beforeWeightPct: round2(beforeWeightByTicker.get(ticker) ?? 0),
    afterWeightPct: round2(afterWeightByTicker.get(ticker) ?? 0),
    deltaAmountBase: round2(deltaAmountByTicker.get(ticker) ?? 0),
  }));

  return {
    baseCurrency: snapshot.baseCurrency,
    actions: [...actions],
    appliedSummary,
    tickerDeltas,
    before: toMetricsSnapshot(snapshot.exposure, snapshot.margin),
    after: toMetricsSnapshot(afterExposure, afterMargin),
    stressComparison,
  };
}

export type GuardrailEvaluationResult = {
  ruleId: string;
  previousState: "ok" | "breached";
  nextState: "ok" | "breached";
  newlyBreached: boolean;
  observedValue: number | null;
  detail: string;
};

export function evaluateRiskGuardrails(
  snapshot: PortfolioRiskSnapshot | null,
  guardrails: readonly UserRiskGuardrail[],
  externalPricesByTicker?: Readonly<Record<string, number>>,
): GuardrailEvaluationResult[] {
  const results: GuardrailEvaluationResult[] = [];
  const hasExternalPrices = Boolean(externalPricesByTicker && Object.keys(externalPricesByTicker).length > 0);
  if (!snapshot && !hasExternalPrices) return results;

  const equityByTicker = new Map<string, { weightPct: number; price: number | null }>();
  if (snapshot) {
    for (const pos of snapshot.positions) {
      if (pos.cashEquivalent) continue;
      const prev = equityByTicker.get(pos.ticker) ?? { weightPct: 0, price: pos.price };
      prev.weightPct = round2(prev.weightPct + pos.weightPct);
      if (pos.assetType === "equity" && pos.price !== null) prev.price = pos.price;
      equityByTicker.set(pos.ticker, prev);
    }
  }

  const underlyingByTicker = new Map(snapshot?.exposure.underlyingExposures.map((u) => [u.ticker, u]) ?? []);

  for (const rule of guardrails) {
    if (!rule.enabled || isMacroGuardrailKind(rule.kind)) continue;
    const isPriceRule = rule.kind === "price_below" || rule.kind === "price_above";
    if (!snapshot && !isPriceRule) continue;
    let observed: number | null = null;
    let breached = false;
    let detail = "";

    switch (rule.kind) {
      case "max_single_weight": {
        if (!snapshot) continue;
        if (rule.ticker) {
          observed = equityByTicker.get(rule.ticker)?.weightPct ?? 0;
          breached = observed > rule.threshold;
          detail = `${rule.ticker} 当前仓位 ${observed}%（上限 ${rule.threshold}%）`;
        } else {
          observed = round2(snapshot.exposure.top1WeightPct);
          const topTicker = snapshot.exposure.underlyingExposures[0]?.ticker ?? "最大持仓";
          breached = observed > rule.threshold;
          detail = `最大单票 ${topTicker} 占比 ${observed}%（上限 ${rule.threshold}%）`;
        }
        break;
      }
      case "max_underlying_weight": {
        if (!snapshot) continue;
        if (rule.ticker) {
          observed = round2(underlyingByTicker.get(rule.ticker)?.weightPct ?? 0);
          breached = observed > rule.threshold;
          detail = `${rule.ticker} 底层聚合占比 ${observed}%（上限 ${rule.threshold}%）`;
        } else {
          observed = round2(snapshot.exposure.top1WeightPct);
          breached = observed > rule.threshold;
          detail = `单底层最大聚合占比 ${observed}%（上限 ${rule.threshold}%）`;
        }
        break;
      }
      case "min_cash_pct": {
        if (!snapshot) continue;
        observed = round2(snapshot.exposure.cashWeightPct);
        breached = observed < rule.threshold;
        detail = `现金占比 ${observed}%（下限 ${rule.threshold}%）`;
        break;
      }
      case "min_margin_excess": {
        if (!snapshot) continue;
        observed = snapshot.margin ? round2(snapshot.margin.excessLiquidity) : null;
        breached = observed !== null && observed < rule.threshold;
        detail =
          observed !== null
            ? `保证金安全缓冲 $${Math.round(observed).toLocaleString("en-US")}（下限 $${Math.round(rule.threshold).toLocaleString("en-US")}）`
            : "暂无保证金数据";
        break;
      }
      case "max_option_notional_pct": {
        if (!snapshot) continue;
        observed = round2(snapshot.exposure.factorExposures.option_notional_pct ?? 0);
        breached = observed > rule.threshold;
        detail = `期权名义杠杆占比 ${observed}%（上限 ${rule.threshold}%）`;
        break;
      }
      case "price_below": {
        const ticker = rule.ticker ? normalizeSymbolTicker(rule.ticker) : "";
        const rawPrice =
          (ticker ? equityByTicker.get(ticker)?.price : undefined) ??
          (ticker ? externalPricesByTicker?.[ticker] : undefined);
        observed = rawPrice !== undefined && rawPrice !== null ? round2(rawPrice) : null;
        breached = observed !== null && observed <= rule.threshold;
        detail =
          observed !== null
            ? `${ticker} 当前参考价 $${observed}（跌破红线 $${rule.threshold}）`
            : `${ticker || "标的"} 暂无最新参考价`;
        break;
      }
      case "price_above": {
        const ticker = rule.ticker ? normalizeSymbolTicker(rule.ticker) : "";
        const rawPrice =
          (ticker ? equityByTicker.get(ticker)?.price : undefined) ??
          (ticker ? externalPricesByTicker?.[ticker] : undefined);
        observed = rawPrice !== undefined && rawPrice !== null ? round2(rawPrice) : null;
        breached = observed !== null && observed >= rule.threshold;
        detail =
          observed !== null
            ? `${ticker} 当前参考价 $${observed}（突破目标价 $${rule.threshold}）`
            : `${ticker || "标的"} 暂无最新参考价`;
        break;
      }
      default:
        continue;
    }

    const nextState: "ok" | "breached" = breached ? "breached" : "ok";
    results.push({
      ruleId: rule.ruleId,
      previousState: rule.lastState,
      nextState,
      newlyBreached: rule.lastState !== "breached" && nextState === "breached",
      observedValue: observed,
      detail,
    });
  }

  return results;
}

export function evaluateMacroGuardrails(
  macroPack: MacroValuationPack | null,
  guardrails: readonly UserRiskGuardrail[],
): GuardrailEvaluationResult[] {
  const results: GuardrailEvaluationResult[] = [];
  if (!macroPack) return results;
  const d = macroPack.discountAnchors;

  for (const rule of guardrails) {
    if (!rule.enabled || !isMacroGuardrailKind(rule.kind)) continue;
    let observed: number | null = null;
    let breached = false;
    let detail = "";

    switch (rule.kind) {
      case "macro_curve_10y_2y_below": {
        observed = d.curveSlope10y2yBps !== null ? round2(d.curveSlope10y2yBps) : null;
        breached = observed !== null && observed < rule.threshold;
        detail =
          observed !== null
            ? `美债 10Y-2Y 利差当前 ${observed}bps（警戒线 < ${rule.threshold}bps）`
            : "美债 10Y-2Y 利差暂缺";
        break;
      }
      case "macro_curve_10y_3m_below": {
        observed = d.curveSlope10y3mBps !== null ? round2(d.curveSlope10y3mBps) : null;
        breached = observed !== null && observed < rule.threshold;
        detail =
          observed !== null
            ? `美债 10Y-3M 利差当前 ${observed}bps（警戒线 < ${rule.threshold}bps）`
            : "美债 10Y-3M 利差暂缺";
        break;
      }
      case "macro_hy_oas_above": {
        observed = d.hyOasBps !== null ? round2(d.hyOasBps) : null;
        breached = observed !== null && observed >= rule.threshold;
        detail =
          observed !== null
            ? `高收益信用利差 HY OAS 当前 ${observed}bps（警戒线 ≥ ${rule.threshold}bps）`
            : "HY OAS 数据暂缺";
        break;
      }
      case "macro_real_10y_above": {
        observed = d.realRate10y !== null ? round2(d.realRate10y * 100) : null;
        breached = observed !== null && observed >= rule.threshold;
        detail =
          observed !== null
            ? `10Y TIPS 实际利率当前 ${observed}%（警戒线 ≥ ${rule.threshold}%）`
            : "10Y 实际利率数据暂缺";
        break;
      }
      default:
        continue;
    }

    const nextState: "ok" | "breached" = breached ? "breached" : "ok";
    results.push({
      ruleId: rule.ruleId,
      previousState: rule.lastState,
      nextState,
      newlyBreached: rule.lastState !== "breached" && nextState === "breached",
      observedValue: observed,
      detail,
    });
  }

  return results;
}
