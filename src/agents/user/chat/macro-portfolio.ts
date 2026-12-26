import type { MacroSignalCategory } from "../../../foundation/macro/index.ts";
import {
  computePortfolioStressAttribution,
  type AttributedStressScenarioId,
  type PortfolioDashboardResponse,
  type PortfolioPosition,
} from "../portfolio-risk/index.ts";
import type { MacroSignalCardHoldingImpact } from "./contract.ts";

export type MacroPortfolioContext = {
  portfolioDashboard?: PortfolioDashboardResponse | null;
  hasPortfolioAccess?: boolean;
  watchlist?: readonly string[];
};

type StressCase = {
  scenario: AttributedStressScenarioId;
  hypothesis: string;
  channel: string;
  check: string;
};

const slowdown = "yield_curve_inversion_recession";
const funding = "credit_spread_widening_repricing";
const rates = "rates_up_vol_spike";
const cases: Record<MacroSignalCategory, StressCase> = {
  yield_curve: {
    scenario: slowdown,
    hypothesis: "若增长转弱，股市跌 20%、债券涨 6%",
    channel: "期限利差变化可能反映增长或政策预期变化，单看曲线还不能确认衰退。",
    check: "看失业率和高收益债利差。如果两者同步上升，需重新核对周期股的盈利假设。",
  },
  growth_labor: {
    scenario: slowdown,
    hypothesis: "若需求收缩，股市跌 20%、债券涨 6%",
    channel: "就业走弱可能压低消费和企业订单，进而影响盈利。",
    check: "看初请失业金人数和后续就业修正，再核对企业订单及收入指引。",
  },
  inflation: {
    scenario: rates,
    hypothesis: "若利率再升 100 个基点且波动加大",
    channel: "通胀持续偏高可能推迟降息，也可能挤压难以提价的企业利润。",
    check: "看下一次核心通胀和实际利率是否一起回落，再核对持仓公司的毛利率和提价能力。",
  },
  real_rates: {
    scenario: rates,
    hypothesis: "若利率再升 100 个基点且波动加大",
    channel: "利率上行时，远期现金流折算到今天的价值会下降，融资成本也可能上升。",
    check: "看实际利率是否回落，再核对估值依赖远期盈利的公司和即将再融资的债务。",
  },
  credit_stress: {
    scenario: funding,
    hypothesis: "若高收益债利差再扩大 220 个基点",
    channel: "信用利差扩大意味着风险融资更贵，短期内需要借新还旧的企业压力更大。",
    check: "看信用利差是否继续扩大，并核对企业一年内到期债务与可用现金。",
  },
  liquidity: {
    scenario: funding,
    hypothesis: "若资金紧张传导至信用市场，利差扩大 220 个基点",
    channel: "短期资金变贵可能传导至企业融资，实际程度要看信用市场的反应。",
    check: "看隔夜融资利差是否回落，以及高收益债利差是否同步扩大。",
  },
  volatility_positioning: {
    scenario: "market_pullback_15",
    hypothesis: "若波动加剧并伴随大盘回落 15%",
    channel: "波动上升会放大集中持仓和杠杆的风险，但不决定市场涨跌方向。",
    check: "看波动率能否回落、信用利差是否跟涨，并核对期权到期日和保证金余量。",
  },
};
const fallingRates: StressCase = {
  scenario: slowdown,
  hypothesis: "若利率急跌源于避险，股市跌 20%、债券涨 6%",
  channel: "长端利率下跌可能缓和估值压力，也可能反映增长担忧。这里检验后一种可能。",
  check: "如果信用利差稳定、就业未转弱，避险解释就较弱。若两者同时恶化，重点核对盈利预期。",
};

function signed(value: number): string {
  const n = Number(value.toFixed(2));
  if (value && !n) return value > 0 ? "上涨不足 0.01" : "下跌不足 0.01";
  return n > 0 ? `+${n}` : String(n);
}

function contribution(points: number) {
  return `${signed(points)} 个百分点`;
}

function money(pnl: number, currency: string) {
  const amount = Math.abs(pnl).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${pnl < 0 ? "−" : pnl > 0 ? "+" : ""}${currency === "USD" ? "$" : currency + " "}${amount}`;
}

type Holding = { ticker: string; value: number; pnl: number; legs: PortfolioPosition[] };

function describeHolding(group: Holding, scenario: AttributedStressScenarioId): string {
  const { legs, pnl, value } = group;
  const options = legs.filter((p) => p.optionDetails);
  if (options.length) {
    const optionKinds = new Set(options.map((p) =>
      `${p.quantity < 0 ? "卖出" : "买入"}${p.optionDetails!.optionType === "put" ? "看跌" : "看涨"}期权`));
    return `${legs.length > options.length ? "合并现货与" : ""}${[...optionKinds].join("、")}`;
  }
  const asset = legs[0]!;
  if (asset.assetType === "bond") {
    return scenario === slowdown ? "按债券上涨测算" : "按债券价格承压测算";
  }
  if (value < 0) return "空头，价格下跌时可能抵消损失";
  if (asset.assetType === "crypto") return "数字资产，按高波动情景测算";
  if (value > 0) {
    const model = asset.assetType === "etf" ? "ETF 按股票近似" :
      asset.assetType === "other" ? "按股票近似" : asset.sector ?? "股票";
    return `${model}，假设变动 ${signed(pnl / value * 100)}%`;
  }
  return "多空合并";
}

function holdingImpacts(
  rows: { position: PortfolioPosition; pnl: number }[],
  equity: number,
  scenario: AttributedStressScenarioId,
): Array<MacroSignalCardHoldingImpact & { contributionPctPoints: number }> {
  const groups = new Map<string, Holding>();
  for (const { position, pnl } of rows) {
    const ticker = (position.optionDetails?.underlyingTicker || position.ticker).trim().toUpperCase();
    const group = groups.get(ticker) ?? { ticker, value: 0, pnl: 0, legs: [] as PortfolioPosition[] };
    group.value += position.estimatedBaseMarketValue;
    group.pnl += pnl;
    group.legs.push(position);
    groups.set(ticker, group);
  }

  return [...groups.values()]
    .filter((group) => Math.abs(group.pnl) >= 0.005)
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl) || a.ticker.localeCompare(b.ticker))
    .map((group) => {
      const link = group.legs.find((p) => p.researchLink?.covered)?.researchLink;
      const weightPct = Number((group.value / equity * 100).toFixed(2));
      const points = group.pnl / equity * 100;
      const simpleLong = group.legs.every((p) => p.assetType !== "option" && p.estimatedBaseMarketValue > 0);
      return {
        ticker: group.ticker,
        weightPct,
        pricePosition: link?.pricePosition ?? null,
        gapToBasePct: link?.gapToBasePct ?? null,
        stressDrawdownPct: simpleLong ? Number((group.pnl / group.value * 100).toFixed(2)) : null,
        contributionPctPoints: points,
        note: `净市值占比 ${weightPct}% · 净值贡献 ${contribution(points)}。${describeHolding(group, scenario)}`,
      };
    });
}

type Impact = {
  brief: string;
  whatItMeans: string;
  portfolioImpact: string;
  valuationImpact: string;
  affectedHoldings: MacroSignalCardHoldingImpact[];
};

export function analyzeMacroPortfolio(
  category: MacroSignalCategory,
  context: MacroPortfolioContext,
  nominal10yShock?: "up" | "down" | null,
): Impact {
  const stress = category === "real_rates" && nominal10yShock === "down" ? fallingRates : cases[category];
  const fallback = (reason: string): Impact => ({
    brief: `${reason}${stress.channel}`,
    whatItMeans: stress.channel,
    portfolioImpact: reason,
    valuationImpact: stress.check,
    affectedHoldings: [],
  });

  const dashboard = context.portfolioDashboard;
  if (!context.hasPortfolioAccess || dashboard?.configured === false) {
    const tickers = context.watchlist?.slice(0, 5).join("、");
    return fallback(`未接入授权持仓，未测算组合影响。${tickers ? `自选股 ${tickers} 仅作关注参考。` : ""}`);
  }
  const snapshot = dashboard?.snapshot;
  if (!dashboard || !snapshot || snapshot.status !== "ready") return fallback("持仓暂不可用，未测算组合影响。");
  if (dashboard.accounts.some((a) => a.isPaper)) {
    return fallback("快照包含模拟账户，暂不合并估算实盘盈亏。");
  }
  const unknownFx = !snapshot.fxFallbackCurrencies && (
    snapshot.positions.some((p) => p.currency !== snapshot.baseCurrency)
    || dashboard.accounts.some((a) => a.primaryCurrency !== snapshot.baseCurrency ||
      [...a.cashBalances, ...a.marginLoans ?? []].some((b) => b.currency !== snapshot.baseCurrency))
  );
  if (unknownFx || snapshot.fxFallbackCurrencies?.length || snapshot.positions.some((p) =>
    p.currency !== snapshot.baseCurrency && (!Number.isFinite(p.fxRateToBase) || p.fxRateToBase <= 0)
  )) return fallback("部分币种缺少可靠汇率，暂不估算组合盈亏。");
  if (dashboard.partialFailures.some((failure) => failure.scope !== "orders" && failure.scope !== "transactions")) {
    return fallback("账户或持仓数据不完整，暂不估算组合盈亏。");
  }
  if (dashboard.cache?.stale || dashboard.cache?.lastSyncError || dashboard.accounts.some((a) => a.isStale)) {
    return fallback("持仓数据已过期或同步失败，请刷新后重新测算。");
  }
  if (!snapshot.positions.some((p) => !p.cashEquivalent && p.assetType !== "cash")) {
    return fallback("没有可测算的非现金持仓。");
  }
  const equity = snapshot.margin?.equity ?? snapshot.exposure.netEquity;
  if (!Number.isFinite(equity) || equity <= 0 || snapshot.exposure.netEquity <= 0) {
    return fallback("组合净值不足以计算可靠的持仓占比，未测算盈亏。");
  }
  if (snapshot.positions.some((p) => !p.cashEquivalent && p.assetType !== "cash" && (
    !Number.isFinite(p.estimatedBaseMarketValue) || !Number.isFinite(p.price) ||
    (p.assetType === "option" && !p.optionDetails?.notionalValue)
  ))) return fallback("部分持仓缺少报价或期权敞口，暂不估算组合盈亏。");

  const specialFund = snapshot.positions.find((p) => !p.cashEquivalent && p.assetType === "etf" &&
    /bond|treasury|fixed income|leveraged|inverse|ultra(short|pro)|[23]x|债券|杠杆|反向/i.test(p.description ?? ""));
  if (specialFund) {
    return fallback(`${specialFund.ticker} 可能是债券、杠杆或反向 ETF，需要单独核对底层资产，暂不估算全组合盈亏。`);
  }

  const attribution = computePortfolioStressAttribution(snapshot, stress.scenario);
  if (!attribution || !Number.isFinite(attribution.result.estimatedPnl)) return fallback("持仓信息不足，未测算组合盈亏。");
  const { positions, result } = attribution;
  const holdings = holdingImpacts(positions, equity, stress.scenario);
  const loss = holdings.find((h) => h.contributionPctPoints < 0);
  const gain = holdings.find((h) => h.contributionPctPoints > 0);
  const drivers = [
    loss && `${loss.ticker} 拖累最大（${contribution(loss.contributionPctPoints)}）`,
    gain && `${gain.ticker} ${loss ? "可抵消部分损失" : "贡献最大"}（${contribution(gain.contributionPctPoints)}）`,
  ].filter(Boolean).join("，");
  const change = `${signed(result.estimatedDrawdownPct)}%`;
  const brief = `压力测试 · ${stress.hypothesis}，组合净值变动约 ${change}。${drivers ? `${drivers}。` : ""}`;
  const top = holdings.slice(0, 4);
  // Keep both the largest loss and the largest offset visible on the four-row card.
  for (const driver of [loss, gain]) {
    if (driver && !top.includes(driver)) top[3] = driver;
  }

  const dates = dashboard.accounts.flatMap((a) => a.positionsAsOf ? [Date.parse(a.positionsAsOf)] : []).filter(Number.isFinite);
  const hasSourceDates = dates.length > 0 && dates.length === dashboard.accounts.length;
  const time = new Date(hasSourceDates ? Math.min(...dates) : snapshot.asOf);
  const stamp = Number.isFinite(time.getTime()) ? `${time.toISOString().slice(0, 16).replace("T", " ")} UTC` : "时间未知";
  const margin = result.marginUtilizationAfterShock;
  const options = positions.some(({ position }) => position.assetType === "option");
  const optionNote = !options ? "" : stress.scenario === rates
    ? "，期权仅假设价格上涨 12%" : "，期权按固定敏感度粗估";

  const assumptions = stress.scenario === rates ? "股市基准跌 8%、债券跌 6%" :
    stress.scenario === funding ? "股市基准跌 14%、债券跌 2.5%" : null;
  const portfolioImpact = [
    `假设情景 · ${stress.hypothesis}，组合净值变动约 ${change}（${money(result.estimatedPnl, snapshot.baseCurrency)}）。`,
    `现金占比 ${snapshot.exposure.cashWeightPct}%${margin !== null ? `，情景下保证金占用约 ${margin}%` : ""}。`,
    `\n${hasSourceDates ? "持仓数据最早截至" : "持仓拉取时间"} ${stamp}。`,
    `${assumptions ? `假设${assumptions}，` : ""}按资产类别和估算敏感度测算${optionNote}，不代表实际或预测盈亏。`,
    holdings.length > top.length ? `列出主要影响，组合合计包含全部 ${holdings.length} 个有影响的标的。` : "",
  ].join("");
  const focus = loss ?? gain;
  const focusPositions = focus && positions.filter(({ position }) =>
    (position.optionDetails?.underlyingTicker || position.ticker).toUpperCase() === focus.ticker);
  let next = stress.check;
  if (focus && focusPositions?.length) {
    const name = focus.ticker;
    const item = focusPositions[0]!.position;
    if (focusPositions.some(({ position }) => position.assetType === "option")) {
      next = `先看 ${name} 期权的到期日、行权价和波动率，合约敏感度会随行情变化。` + next;
    } else if (item.assetType === "bond") {
      next = `核对 ${name} 的久期和信用等级，实际债价变动可能偏离统一假设。` + next;
    } else if (item.assetType === "etf") {
      next = `先看 ${name} 的底层资产和行业集中度，当前按股票近似测算。` + next;
    } else if (item.assetType === "equity" && loss) {
      next = `重点核对 ${name}。` + next;
    }
  }
  const driver = focus?.stressDrawdownPct != null && focus.weightPct !== null
    ? `${focus.ticker} 占净值 ${focus.weightPct}%，假设价格变动 ${signed(focus.stressDrawdownPct)}%，对组合的影响为 ${contribution(focus.contributionPctPoints)}。`
    : "";
  return { brief, whatItMeans: stress.channel + driver, portfolioImpact, valuationImpact: next, affectedHoldings: top };
}
