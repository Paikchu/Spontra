import {
  downsampleSeriesPoints,
  type MacroSeriesDetailResponse,
  type MacroValuationPack,
} from "../../../foundation/macro/index.ts";
import type { ResearchPublicationDetail } from "../../research/contract.ts";
import type { PortfolioDashboardResponse, PortfolioRiskSnapshot } from "../portfolio-risk/contract.ts";
import type { RebalanceSimulationResult, UserRiskGuardrail } from "./contract.ts";
import type { GuardrailEvaluationResult } from "./simulator.ts";
import { validData, type VisualData, type VisualRow } from "./visual-spec.ts";

const finite = Number.isFinite;
const ticker = /^[A-Z0-9][A-Z0-9./ _-]{0,21}$/i;
const currency = /^[A-Z]{3}$/;
const pct = (name: string) => ({ name, unit: "%" });
const precise = (v: number) => Number(v.toPrecision(10));

function day(value: string) {
  if (typeof value !== "string") return null;
  const date = value.slice(0, 10);
  const ms = Date.parse(date);
  return finite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? date : null;
}

function distribution(snapshot: PortfolioRiskSnapshot): VisualData | undefined {
  const { netEquity, underlyingExposures, cashWeightPct, shortExposure, cashTotal } = snapshot.exposure;
  if (!underlyingExposures?.length || ![cashWeightPct, cashTotal, shortExposure].every(finite)) return;
  const assets = underlyingExposures
    .map((item) => ({
      label: item.ticker,
      weight: Number(((100 * item.combinedValue) / netEquity).toFixed(4)),
    }))
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  if (
    assets.some((row) => !row.label || !ticker.test(row.label) || !finite(row.weight)) ||
    new Set(assets.map((row) => row.label)).size !== assets.length
  )
    return;

  // A complete partition is a property of the verified data. Never normalize
  // a short or leveraged book to a positive 100% or lose the sign of cash.
  const sum = assets.reduce((total, row) => total + row.weight, cashWeightPct);
  const whole =
    shortExposure === 0 &&
    cashTotal >= 0 &&
    cashWeightPct >= 0 &&
    assets.every((item) => item.weight >= 0) &&
    Math.abs(sum - 100) < 0.02;
  const rows = assets.slice(0, 4);
  if (whole && assets.length > rows.length) {
    rows.push({ label: "其他持仓", weight: precise(assets.slice(4).reduce((s, v) => s + v.weight, 0)) });
  }
  if (cashWeightPct !== 0) rows.push({ label: "现金", weight: cashWeightPct });
  if (rows.every((r) => r.weight === 0)) return;
  return {
    title: whole ? "持仓分布" : "主要持仓敞口",
    axis: "category",
    key: "标的",
    columns: [pct("占净资产")],
    rows: rows.map((row) => ({ label: row.label, values: [row.weight] })),
    ...(whole ? { partition: true } : {}),
  };
}

const shocks = new Map([
  ["market_pullback_15", "大盘回调 15%"],
  ["growth_tech_25", "成长股回撤 25%"],
  ["systemic_crash_30", "系统性冲击 30%"],
  ["rates_up_vol_spike", "利率升 100 基点、波动放大"],
]);

function stress(snapshot: PortfolioRiskSnapshot): VisualData | undefined {
  if (!currency.test(snapshot.baseCurrency)) return;
  const rows = (snapshot.stressTests ?? [])
    .flatMap((s) => {
      const label = shocks.get(s.scenarioId);
      return label && finite(s.estimatedDrawdownPct) && finite(s.estimatedPnl)
        ? [{ label, values: [s.estimatedDrawdownPct, s.estimatedPnl] }]
        : [];
    })
    .sort((a, b) => a.values[0]! - b.values[0]!);
  return {
    title: "组合压力测试",
    axis: "category",
    key: "情景",
    columns: [pct("组合变动"), { name: "损益", unit: snapshot.baseCurrency }],
    rows,
  };
}

function limits(
  rules: readonly UserRiskGuardrail[],
  evaluations: readonly GuardrailEvaluationResult[],
): VisualData {
  const byId = new Map(evaluations.map((v) => [v.ruleId, v]));
  const rows: VisualRow[] = [];
  for (const rule of rules) {
    const value = byId.get(rule.ruleId)?.observedValue;
    if (
      !rule.enabled ||
      value == null ||
      !finite(value) ||
      !finite(rule.threshold) ||
      rule.threshold < 0 ||
      rule.unit !== "pct" ||
      (rule.ticker && !ticker.test(rule.ticker))
    )
      continue;
    const floor = rule.kind === "min_cash_pct";
    const label = floor
      ? "现金"
      : rule.kind === "max_single_weight"
        ? rule.ticker || "单票权重"
        : rule.kind === "max_underlying_weight"
          ? (rule.ticker || "标的") + "合并敞口"
          : rule.kind === "max_option_notional_pct"
            ? "期权名义敞口"
            : null;
    if (!label) continue;
    const room = floor ? value - rule.threshold : rule.threshold - value;
    rows.push({ label: label + (floor ? "下限" : "上限"), values: [value, rule.threshold, precise(room)] });
  }
  rows.sort((a, b) => a.values[2]! - b.values[2]!);
  for (const row of rows) {
    if (rows.some((other) => other !== row && other.label === row.label))
      row.label += " " + row.values[1] + "%";
  }
  return {
    title: rows.length > 6 ? "余量最小的六项红线" : "风控红线",
    key: "规则",
    axis: "category",
    columns: [pct("当前"), pct("阈值"), { name: "余量", unit: "百分点" }],
    rows: rows.slice(0, 6),
  };
}

export function usablePortfolio(dashboard: PortfolioDashboardResponse | null) {
  const snap = dashboard?.snapshot;
  return !!(
    dashboard?.configured &&
    snap?.status === "ready" &&
    snap.positions.length &&
    finite(snap.exposure.netEquity) &&
    snap.exposure.netEquity > 0 &&
    day(snap.asOf) &&
    !dashboard.cache?.stale &&
    !dashboard.accounts.some((a) => a.isStale) &&
    !dashboard.connections.some((c) => c.disabled) &&
    !snap.fxFallbackCurrencies?.length &&
    !dashboard.partialFailures.some((f) => !["orders", "transactions"].includes(f.scope))
  );
}

export function portfolioData(
  dashboard: PortfolioDashboardResponse | null,
  rules: readonly UserRiskGuardrail[],
  evaluations: readonly GuardrailEvaluationResult[],
  rulesOnly = false,
): VisualData[] {
  if (!usablePortfolio(dashboard)) return [];
  const snap = dashboard!.snapshot!;
  const sources: (VisualData | undefined)[] = rulesOnly ? [] : [distribution(snap), stress(snap)];
  if (!rulesOnly && currency.test(snap.baseCurrency)) {
    const positions = snap.positions
      .filter((p) => !p.cashEquivalent && finite(p.estimatedBaseMarketValue))
      .sort((a, b) => Math.abs(b.estimatedBaseMarketValue) - Math.abs(a.estimatedBaseMarketValue));
    if (positions.length && positions.every((p) => ticker.test(p.displaySymbol || p.ticker))) {
      sources.push({
        title: positions.length > 6 ? "市值最大的六项持仓" : "持仓市值与浮盈亏",
        axis: "category",
        key: "标的",
        columns: [{ name: "市值", unit: snap.baseCurrency }, pct("浮盈亏")],
        rows: positions
          .slice(0, 6)
          .map((p) => ({
            label: p.displaySymbol || p.ticker,
            values: [p.estimatedBaseMarketValue, finite(p.unrealizedPnlPct) ? p.unrealizedPnlPct : null],
          })),
      });
    }
  }
  if (rules.length) sources.push(limits(rules, evaluations));
  return sources.filter((v): v is VisualData => !!v && validData(v));
}

export function simulationData(sim: RebalanceSimulationResult): VisualData[] {
  const { before, after } = sim;
  const cols = [pct("试算前"), pct("试算后")];
  const position: VisualData = {
    title: "调仓前后",
    key: "指标",
    axis: "category",
    columns: cols,
    rows: [
      { label: "最大单票权重", values: [before.top1WeightPct, after.top1WeightPct] },
      { label: "现金占比", values: [before.cashWeightPct, after.cashWeightPct] },
      { label: "前五持仓", values: [before.top5WeightPct, after.top5WeightPct] },
    ],
  };
  const scenarios: VisualData = {
    title: "调仓压力测试",
    key: "情景",
    axis: "category",
    columns: cols,
    rows: sim.stressComparison.flatMap((s) => {
      const label = shocks.get(s.scenarioId);
      return label ? [{ label, values: [s.beforeDrawdownPct, s.afterDrawdownPct] }] : [];
    }),
  };
  return [position, scenarios].filter(validData);
}

export function seriesData(detail: MacroSeriesDetailResponse | null): VisualData | undefined {
  if (!detail || !detail.series.enabled || detail.series.status !== "ok") return;
  const { points, series } = detail;
  if (
    points.length < 3 ||
    points.at(-1)?.date !== series.latestDate ||
    points.some(
      (p, i) => day(p.date) !== p.date || !finite(p.value) || (i > 0 && p.date <= points[i - 1]!.date),
    )
  )
    return;
  const unit = series.unit === "bps" ? "基点" : series.unit === "pp" ? "个百分点" : series.unit;
  const data: VisualData = {
    title: series.titleZh,
    axis: "time",
    key: "日期",
    columns: [{ name: "数值", unit }],
    rows: downsampleSeriesPoints(points, 48).map((p) => ({ label: p.date, values: [p.value] })),
  };
  return validData(data) ? data : undefined;
}

const tenors = ["3m", "6m", "1y", "2y", "5y", "10y", "20y", "30y"] as const;
export function rateData(pack: MacroValuationPack) {
  const curve = pack.discountAnchors?.yieldCurve;
  if (!day(pack.asOf) || !curve?.length) return;
  const rates = new Map(curve.map((p) => [p.tenor, p.yieldPct]));
  if (rates.size !== curve.length) return;
  const data: VisualData = {
    title: "美债收益率曲线",
    key: "期限",
    axis: "ordered",
    columns: [pct("收益率")],
    rows: tenors.flatMap((t) => {
      const value = rates.get(t);
      return value != null && finite(value)
        ? [{ label: t.replace("y", "年").replace("m", "月"), values: [value] }]
        : [];
    }),
  };
  if (data.rows.length < 3 || !validData(data)) return;
  const ten = rates.get("10y");
  const spreads = (["2y", "3m"] as const).flatMap((short) => {
    const rate = rates.get(short);
    if (ten == null || rate == null || !finite(ten) || !finite(rate)) return [];
    return [{ long: "10y", short, longMinusShortBps: precise((ten - rate) * 100), inverted: ten < rate }];
  });
  return { data, spreads };
}

export function valuationData(detail: ResearchPublicationDetail | null): VisualData[] {
  const view = detail?.valuationView;
  if (
    !detail?.isCurrent ||
    detail.skillId !== "valuation" ||
    !ticker.test(detail.ticker) ||
    view?.state !== "ready" ||
    !view.quote ||
    !view.comparison ||
    view.currency !== view.quote.currency ||
    !currency.test(view.currency) ||
    !day(view.quote.day)
  )
    return [];
  const { bear, base, bull } = view.prices;
  const { price } = view.quote;
  if (![price, bear, base, bull].every(finite) || !(price > 0 && bear >= 0 && base > bear && bull > base))
    return [];
  const data: VisualData[] = [
    {
      title: detail.ticker + " 估值区间",
      axis: "category",
      key: "情景",
      columns: [{ name: "每股价格", unit: view.currency }],
      rows: [
        { label: "保守", values: [bear] },
        { label: "基准", values: [base] },
        { label: "乐观", values: [bull] },
        { label: "收盘价", values: [price] },
      ],
    },
  ];
  const { metric, reference, required, unit } = view.comparison;
  if (metric && unit === "percent" && required != null && [required, reference].every(finite)) {
    data.push({
      title: detail.ticker + " " + metric,
      key: "情景",
      axis: "category",
      columns: [pct("增速")],
      rows: [
        { label: "股价隐含", values: [precise(required * 100)] },
        { label: "基准假设", values: [precise(reference * 100)] },
      ],
    });
  }
  return data.filter(validData);
}
