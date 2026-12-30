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

const slowdown = "yield_curve_inversion_recession";
const funding = "credit_spread_widening_repricing";
const rates = "rates_up_vol_spike";
const scenarios: Record<MacroSignalCategory, AttributedStressScenarioId> = {
  yield_curve: slowdown,
  growth_labor: slowdown,
  inflation: rates,
  real_rates: rates,
  credit_stress: funding,
  liquidity: funding,
  volatility_positioning: "market_pullback_15",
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

function describeHolding(group: Holding): string {
  const { legs, pnl, value } = group;
  const options = legs.filter((p) => p.optionDetails);
  if (options.length) {
    const optionKinds = new Set(options.map((p) =>
      `${p.quantity < 0 ? "卖出" : "买入"}${p.optionDetails!.optionType === "put" ? "看跌" : "看涨"}期权`));
    return `${legs.length > options.length ? "合并现货与" : ""}${[...optionKinds].join("、")}`;
  }
  const asset = legs[0]!;
  if (value < 0) return "空头";
  if (value > 0) {
    const model = asset.assetType === "etf" ? "ETF 按股票近似" :
      asset.assetType === "other" ? "按股票近似" :
      asset.assetType === "bond" ? "债券" :
      asset.assetType === "crypto" ? "数字资产" : asset.sector ?? "股票";
    return `${model}，假设变动 ${signed(pnl / value * 100)}%`;
  }
  return "多空合并";
}

function holdingImpacts(
  rows: { position: PortfolioPosition; pnl: number }[],
  equity: number,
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
        note: `净市值占比 ${weightPct}% · 净值贡献 ${contribution(points)}。${describeHolding(group)}`,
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
  const scenario = category === "real_rates" && nominal10yShock === "down" ? slowdown : scenarios[category];
  const fallback = (reason: string): Impact => ({
    brief: reason,
    whatItMeans: "",
    portfolioImpact: reason,
    valuationImpact: "",
    affectedHoldings: [],
  });

  const dashboard = context.portfolioDashboard;
  if (!context.hasPortfolioAccess || dashboard?.configured === false) {
    const tickers = context.watchlist?.slice(0, 5).join("、");
    return fallback(`未接入授权持仓。${tickers ? `自选股 ${tickers}。` : ""}`);
  }
  const snapshot = dashboard?.snapshot;
  if (!dashboard || !snapshot || snapshot.status !== "ready") return fallback("持仓暂不可用。");
  if (dashboard.accounts.some((a) => a.isPaper)) {
    return fallback("持仓包含模拟账户。");
  }
  const unknownFx = !snapshot.fxFallbackCurrencies && (
    snapshot.positions.some((p) => p.currency !== snapshot.baseCurrency)
    || dashboard.accounts.some((a) => a.primaryCurrency !== snapshot.baseCurrency ||
      [...a.cashBalances, ...a.marginLoans ?? []].some((b) => b.currency !== snapshot.baseCurrency))
  );
  if (unknownFx || snapshot.fxFallbackCurrencies?.length || snapshot.positions.some((p) =>
    p.currency !== snapshot.baseCurrency && (!Number.isFinite(p.fxRateToBase) || p.fxRateToBase <= 0)
  )) return fallback("部分币种缺少汇率。");
  if (dashboard.partialFailures.some((failure) => failure.scope !== "orders" && failure.scope !== "transactions")) {
    return fallback("账户或持仓数据不完整。");
  }
  if (dashboard.cache?.stale || dashboard.cache?.lastSyncError || dashboard.accounts.some((a) => a.isStale)) {
    return fallback("持仓数据已过期或同步失败。");
  }
  if (!snapshot.positions.some((p) => !p.cashEquivalent && p.assetType !== "cash")) {
    return fallback("没有可测算的非现金持仓。");
  }
  const equity = snapshot.margin?.equity ?? snapshot.exposure.netEquity;
  if (!Number.isFinite(equity) || equity <= 0 || snapshot.exposure.netEquity <= 0) {
    return fallback("组合净值不可用。");
  }
  if (snapshot.positions.some((p) => !p.cashEquivalent && p.assetType !== "cash" && (
    !Number.isFinite(p.estimatedBaseMarketValue) || !Number.isFinite(p.price) ||
    (p.assetType === "option" && !p.optionDetails?.notionalValue)
  ))) return fallback("部分持仓缺少报价或期权敞口。");

  const specialFund = snapshot.positions.find((p) => !p.cashEquivalent && p.assetType === "etf" &&
    /bond|treasury|fixed income|leveraged|inverse|ultra(short|pro)|[23]x|债券|杠杆|反向/i.test(p.description ?? ""));
  if (specialFund) {
    return fallback(`${specialFund.ticker} 暂不支持组合压力测试。`);
  }

  const attribution = computePortfolioStressAttribution(snapshot, scenario);
  if (!attribution || !Number.isFinite(attribution.result.estimatedPnl)) return fallback("持仓信息不足。");
  const { positions, result } = attribution;
  const holdings = holdingImpacts(positions, equity);
  const loss = holdings.find((h) => h.contributionPctPoints < 0);
  const gain = holdings.find((h) => h.contributionPctPoints > 0);
  const drivers = [loss, gain].flatMap((holding) =>
    holding ? [`${holding.ticker} 净值贡献 ${contribution(holding.contributionPctPoints)}`] : []);
  const change = `${signed(result.estimatedDrawdownPct)}%`;
  const calculation = `${result.label}，组合净值变动约 ${change}`;
  const brief = [`压力测试 · ${calculation}`, ...drivers].join(" · ");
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
  const optionNote = !options ? "" : scenario === rates
    ? "，期权价格假设 +12%" : "，期权按固定敏感度估算";
  const assumptions = scenario === rates ? "权益基准 −8% / 债券 −6%" :
    scenario === funding ? "权益基准 −14% / 债券 −2.5%" : null;
  const portfolioImpact = [
    `假设情景 · ${calculation}（${money(result.estimatedPnl, snapshot.baseCurrency)}）。`,
    `现金占比 ${snapshot.exposure.cashWeightPct}%${margin !== null ? `，情景下保证金占用约 ${margin}%` : ""}。`,
    `\n${hasSourceDates ? "持仓数据最早截至" : "持仓拉取时间"} ${stamp}。`,
    `${assumptions ? `假设${assumptions}，` : ""}按资产类别和估算敏感度测算${optionNote}。`,
    holdings.length > top.length ? `测算含全部 ${holdings.length} 个标的，展示 ${top.length} 个。` : "",
  ].join("");
  return { brief, whatItMeans: "", portfolioImpact, valuationImpact: "", affectedHoldings: top };
}
