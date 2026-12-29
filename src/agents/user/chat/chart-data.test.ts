import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import type { MacroSeriesDetailResponse, MacroValuationPack } from "../../../foundation/macro/index.ts";
import type { ResearchPublicationDetail, ValuationScreen } from "../../research/contract.ts";
import type { PortfolioDashboardResponse } from "../portfolio-risk/contract.ts";
import { insightSurface } from "./a2ui.ts";
import { portfolioData, rateData, seriesData, valuationData } from "./chart-data.ts";
import { canCompose } from "./guard.ts";
import { compatible, visualSurface, type VisualData } from "./visual-spec.ts";
import type { ChartSnapshot, GuardVerdict, InsightCard, UserAgentStateResponse } from "./contract.ts";
import { adaptUserAgentSseEventForClient, adaptUserAgentStateForClient } from "./macro-impact.ts";
import { TurnResearchContext } from "./research-context.ts";
import { evaluateRiskGuardrails, normalizeGuardrailInput } from "./simulator.ts";

const day = "2026-12-10";
const capabilities = {
  supportsA2UI: true,
  supportsCharts: true,
  supportsMacroSignalCard: true,
  supportsPrivateResearch: true,
  supportsCompanionV1: true,
  hasPortfolioAccess: true,
};
const intent: GuardVerdict = { allowed: true, category: "portfolio_risk", reason: "", visual: true };
function portfolio() {
  return {
    configured: true,
    accounts: [],
    partialFailures: [],
    connections: [],
    cache: { stale: false },
    snapshot: {
      asOf: day,
      status: "ready",
      baseCurrency: "USD",
      positions: [{ ticker: "AA", weightPct: 40 }],
      stressTests: [],
      exposure: {
        netEquity: 10000,
        top1WeightPct: 40,
        cashWeightPct: 10,
        cashTotal: 1000,
        shortExposure: 0,
        underlyingExposures: [4000, 2000, 1400, 800, 500, 300].map((combinedValue, i) => ({
          ticker: "AA" + i,
          combinedValue,
          weightPct: combinedValue / 100,
        })),
      },
    },
  } as unknown as PortfolioDashboardResponse;
}
const getPortfolio = (db: PortfolioDashboardResponse) => portfolioData(db, [], [])[0];
function oldSnapshot(): ChartSnapshot {
  return {
    intent: "allocation",
    asOf: day,
    title: "持仓分布",
    widgets: [
      {
        component: "AllocationRing",
        data: {
          rows: [
            { label: "AA", weight: 40 },
            { label: "BB", weight: 60 },
          ],
        },
      },
    ],
  };
}
test("single facts, definitions, opt-outs, and declined or delegated questions do not show charts even if the classifier errs", () => {
  for (const text of [
    "只用文字总结我的持仓分布",
    "一张图都不要，分点说明我目前资金分布的特点。",
    "不要给我图表，对比一下仓位",
    "我的现金占比是多少？",
    "解释一下什么是仓位集中度",
    "10 年美债收益率今天是多少？",
    "比较后只答数字。",
    "Just the number, no chart",
  ]) {
    assert.equal(canCompose(intent, text, []), false);
  }
  assert.equal(canCompose({ ...intent, allowed: false }, "比较", []), false);
  assert.equal(canCompose({ ...intent, visual: false }, "给出各期数据", []), false);
  assert.equal(canCompose({ ...intent, visual: undefined }, "给出各期数据", []), false);
  assert.equal(
    canCompose({ ...intent, research: { scope: "industry", topic: "行业" } }, "行业核查", []),
    false,
  );
  for (const q of [
    "各只股票分别占我净资产多少？",
    "对照股市急跌与利率上升，各会损失多少？",
    "我的红线还有多少余量？",
    "过去三个月国债利差变化如何？",
    "过去一年的美国失业率",
    "两家公司的毛利率趋势和最近四季的表格",
    "新产品的各地区续费收入分布",
    "比较三种订单的单位利润",
    "过去八个季度，两家公司的营业利润率差距是扩大了还是缩小了？最近四季两家各是多少？",
    "去年各季度的研发费用是多少？",
    "最近两年的获客成本起伏大吗？最低点是多少？",
  ]) {
    assert.equal(canCompose(intent, q, []), true, q);
  }
});

test("cash plus the tail reconcile to 100%, but shorts, leverage and partial coverage never use a ring", () => {
  const dash = portfolio();
  const chart = getPortfolio(dash)!;
  assert.ok(compatible("DonutChart", chart));
  assert.deepEqual(
    chart.rows.map((r) => r.values[0]),
    [40, 20, 14, 8, 8, 10],
  );
  assert.equal(chart.rows[4]?.label, "其他持仓");
  dash.snapshot!.exposure.underlyingExposures[0]!.combinedValue = -4000;
  assert.equal(compatible("DonutChart", getPortfolio(dash)!), false);
  assert.ok(compatible("BarChart", getPortfolio(dash)!));
  dash.snapshot!.exposure.cashWeightPct = -10;
  assert.equal(compatible("DonutChart", getPortfolio(dash)!), false);
  assert.ok(compatible("BarChart", getPortfolio(dash)!));
  dash.cache!.stale = true;
  assert.equal(getPortfolio(dash), undefined);
  dash.cache!.stale = false;
  dash.snapshot!.fxFallbackCurrencies = ["EUR"];
  assert.equal(getPortfolio(dash), undefined);
  dash.snapshot!.fxFallbackCurrencies = [];
  dash.snapshot!.exposure.netEquity = 0;
  assert.equal(getPortfolio(dash), undefined);
  dash.snapshot!.exposure.netEquity = 10000;
  dash.partialFailures.push({ scope: "positions", accountId: null, accountName: null, message: "partial" });
  assert.equal(getPortfolio(dash), undefined);
  assert.equal(
    portfolioData(portfolio(), [], []).some((d) => d.title === "组合压力测试"),
    false,
  );
});

test("guardrails use fresh observations, signed room, and no identifiers ", () => {
  const dash = portfolio();
  const rules = [
    normalizeGuardrailInput({ kind: "min_cash_pct", threshold: 15 }, day),
    ...[80, 40, 32, 52, 20].map((n) =>
      normalizeGuardrailInput({ kind: "max_single_weight", threshold: n }, day),
    ),
  ];
  const before = structuredClone(rules);
  const [result] = portfolioData(dash, rules, evaluateRiskGuardrails(dash.snapshot, rules), true);
  assert.equal(result!.rows.length, 6);
  assert.deepEqual(
    result!.rows.map((r) => r.values[2]),
    [-20, -8, -5, 0, 12, 40],
  );
  assert.doesNotMatch(JSON.stringify(result), /ruleId|accountId/);
  assert.deepEqual(before, rules);
  assert.deepEqual(portfolioData(dash, rules, [], true), []);
});

test("time series preserve extrema and end dates, reject unavailable data and respect the payload limit", () => {
  const points = Array.from({ length: 200 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    value: i === 71 ? -24 : i === 177 ? 82 : 0,
  }));
  const detail = {
    series: {
      status: "ok",
      enabled: true,
      titleZh: "利差",
      unit: "bps",
      sourceName: "测试",
      latestDate: points.at(-1)!.date,
    },
    points,
  } as MacroSeriesDetailResponse;
  const data = seriesData(detail)!;
  assert.ok(data.rows.length <= 48);
  assert.equal(data.rows[0]?.label, points[0]?.date);
  assert.equal(data.rows.at(-1)?.label, points.at(-1)?.date);
  assert.deepEqual(
    data.rows.filter((p) => p.values[0] !== 0).map((p) => p.values[0]),
    [-24, 82],
  );
  const project = (data: VisualData) =>
    visualSurface("viz_a", { requiresPortfolio: false, blocks: [{ component: "LineChart", data }] });
  assert.ok(project(data));
  assert.equal(project({ ...data, title: "x".repeat(9000) }), undefined);
  detail.series.status = "stale";
  assert.equal(seriesData(detail), undefined);
  detail.series.status = "ok";
  detail.series.latestDate = "2021-01-01";
  assert.equal(seriesData(detail), undefined);
  detail.series.latestDate = points.at(-1)!.date;
  points[0]!.value = Infinity;
  assert.equal(seriesData(detail), undefined);
});

test("yield spreads keep long-minus-short order even when inverted", () => {
  const pack = {
    asOf: day,
    discountAnchors: {
      yieldCurve: [
        { tenor: "10y", yieldPct: 3.7 },
        { tenor: "2y", yieldPct: 4.1 },
        { tenor: "3m", yieldPct: 4.2 },
      ],
    },
  } as MacroValuationPack;
  const chart = rateData(pack)!;
  assert.deepEqual(
    chart.data.rows.map((r) => r.label),
    ["3月", "2年", "10年"],
  );
  assert.deepEqual(chart.spreads, [
    { long: "10y", short: "2y", longMinusShortBps: -40, inverted: true },
    { long: "10y", short: "3m", longMinusShortBps: -50, inverted: true },
  ]);
  pack.discountAnchors.yieldCurve[0]!.yieldPct = 4.2;
  const positive = rateData(pack)!;
  assert.deepEqual(positive.spreads, [
    { long: "10y", short: "2y", longMinusShortBps: 10, inverted: false },
    { long: "10y", short: "3m", longMinusShortBps: 0, inverted: false },
  ]);
  assert.ok(!JSON.stringify(positive.data).includes("inverted"));
  pack.discountAnchors.yieldCurve.pop();
  assert.equal(rateData(pack), undefined);
});

test("expired, historical, out-of-order or incomparable price data never become an actionable-looking price band", () => {
  const screen = {
    currency: "USD",
    method: "折现模型",
    state: "ready",
    prices: { bear: 80, base: 100, bull: 130 },
    quote: { price: 70, currency: "USD", day },
    comparison: { required: null },
  } as ValuationScreen;
  const detail = {
    ticker: "TEST",
    skillId: "valuation",
    isCurrent: true,
    valuationView: screen,
  } as ResearchPublicationDetail;
  const result = valuationData(detail);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.rows[3]?.values[0], 70);
  assert.deepEqual(valuationData({ ...detail, isCurrent: false }), []);
  for (const state of ["historical", "expired", "pending", "failed"] as const) {
    assert.deepEqual(valuationData({ ...detail, valuationView: { ...screen, state } }), []);
  }
  assert.deepEqual(valuationData({ ...detail, valuationView: { ...screen, comparison: null } }), []);
  assert.deepEqual(valuationData({ ...detail, valuationView: { ...screen, currency: "EUR" } }), []);
  screen.prices.bull = 60;
  assert.deepEqual(valuationData(detail), []);
});

test("authorization, capability negotiation and one chart per completed turn apply equally to events and history", () => {
  const snapshot = oldSnapshot();
  const card: InsightCard = { kind: "insight", cardId: "viz_a", snapshot };
  const event = { type: "card" as const, operationId: "op", card };
  const project = (overrides: Partial<typeof capabilities>) =>
    adaptUserAgentSseEventForClient(event, { ...capabilities, ...overrides });
  assert.equal(project({ hasPortfolioAccess: false }), null);
  assert.equal(project({ supportsCharts: false }), null);
  assert.equal(project({ supportsA2UI: false }), null);
  const first = project({});
  assert.ok(first?.type === "card" && first.card.kind === "insight");
  assert.equal(first.card.snapshot, undefined);
  assert.equal(first.card.ui?.createSurface.components[2]?.component, "AllocationRing");
  const state = {
    items: [{ origin: "chat", status: "completed", cards: [card, card] }],
    hasPortfolioAccess: true,
    briefings: [],
  } as unknown as UserAgentStateResponse;
  assert.deepEqual(adaptUserAgentStateForClient(state, capabilities).items[0]!.cards, [first.card]);
  assert.deepEqual(
    adaptUserAgentStateForClient({ ...state, hasPortfolioAccess: false }, capabilities).items[0]!.cards,
    [],
  );
  state.items[0]!.status = "failed";
  assert.deepEqual(adaptUserAgentStateForClient(state, capabilities).items[0]!.cards, []);
  const publicData: ChartSnapshot = {
    ...snapshot,
    intent: "curve",
    widgets: [
      {
        component: "YieldCurve",
        data: {
          points: [
            { tenor: "3m", value: 3 },
            { tenor: "2y", value: 4 },
            { tenor: "10y", value: 5 },
          ],
        },
      },
    ],
  };
  const publicEvent = { ...event, card: { ...card, snapshot: publicData } };
  assert.equal(
    adaptUserAgentSseEventForClient(publicEvent, { ...capabilities, hasPortfolioAccess: false })?.type,
    "card",
  );
});

test("portfolio and macro detail can be restored within a turn but not replayed to another question", () => {
  for (const name of ["read_macro_monitor", "get_portfolio_snapshot"]) {
    const turn = new TurnResearchContext();
    const original = "ephemeral-market-observation";
    const receipt = turn.record(name, "call", original);
    const messages = [
      { role: "toolResult", toolName: name, toolCallId: "call", content: [{ type: "text", text: receipt }] },
    ] as Message[];
    assert.ok(!receipt.includes(original));
    assert.ok(JSON.stringify(turn.restore(messages)).includes(original));
    assert.ok(!JSON.stringify(new TurnResearchContext().restore(messages)).includes(original));
  }
});

test("legacy snapshots on replay project only a title and plots", () => {
  const snapshot = oldSnapshot();
  assert.equal("note" in snapshot, false);
  const old = { ...snapshot, note: "legacy footer" };
  const bare = insightSurface("viz_a", snapshot)!.createSurface;
  assert.deepEqual(bare, insightSurface("viz_a", old)!.createSurface);
  assert.deepEqual(Object.keys(bare.dataModel), ["title", "plot0"]);
  assert.deepEqual(
    bare.components.map((c) => c.id),
    ["root", "title", "plot0"],
  );
  assert.equal(bare.components.filter((c) => c.component === "Text").length, 1);
});
