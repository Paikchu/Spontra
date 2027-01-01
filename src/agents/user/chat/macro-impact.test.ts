import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MACRO_SERIES_CATALOG,
  buildMacroValuationPack,
  computeMacroPointMetrics,
  defaultMacroHarnessConfig,
  evaluateMacroRegimeAndAnomalies,
  hydrateMacroValuationPack,
  synthesizeDerivedMacroSeries,
  type MacroSeriesRow,
} from "../../../foundation/macro/index.ts";
import {
  computePortfolioMacroStressTests,
  computeStressTests,
  readPortfolioMarketContext,
  type PortfolioDashboardResponse,
  type PortfolioRiskSnapshot,
} from "../portfolio-risk/index.ts";
import type { UserAgentCard, UserAgentStateResponse, UserProactiveEventInput } from "./contract.ts";
import { dispatchMacroSignalEvents } from "./events.ts";
import {
  adaptUserAgentSseEventForClient,
  adaptUserAgentStateForClient,
  adaptUserBriefingsForLegacyClient,
  buildMacroSignalDedupKeys,
  buildMacroGuardrailDelivery,
  buildPersonalizedMacroSignalDelivery,
  formatCompactMacroSystemContext,
  selectPendingMacroSignalsForSync,
} from "./macro-impact.ts";
import {
  evaluateMacroGuardrails,
  evaluateRiskGuardrails,
  normalizeGuardrailInput,
  simulatePortfolioRebalance,
} from "./simulator.ts";
import { analyzeMacroPortfolio } from "./macro-portfolio.ts";
import { buildUserAgentTools } from "./tools.ts";

async function buildInvertedMacroFixture() {
  const dates = Array.from({ length: 12 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
  const pts = new Map<string, Array<{ date: string; value: number }>>([
    ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 4.95 }))],
    ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.65 }))],
    ["macro_us_ust_5y", dates.map((d) => ({ date: d, value: 4.42 }))],
    ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.25 }))],
    ["macro_us_ust_30y", dates.map((d) => ({ date: d, value: 4.45 }))],
    ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 2.35 }))],
    ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 470 }))],
    ["macro_us_vix_proxy", dates.map((d) => ({ date: d, value: 21 }))],
  ]);
  const derived = synthesizeDerivedMacroSeries(pts);
  for (const [k, v] of derived.entries()) pts.set(k, v);
  const rows: MacroSeriesRow[] = MACRO_SERIES_CATALOG.map((def) => {
    const list = pts.get(def.seriesId) ?? [];
    const m = computeMacroPointMetrics(list);
    return {
      seriesId: def.seriesId,
      pillar: def.pillar,
      tier: def.tier,
      titleEn: def.titleEn,
      titleZh: def.titleZh,
      unit: def.unit,
      frequency: def.frequency,
      sourceName: def.sourceName,
      sourceSeriesCode: def.sourceSeriesCode,
      sourceUrl: def.sourceUrl,
      isDerived: Boolean(def.isDerived),
      enabled: true,
      latestDate: m.latestDate,
      latestValue: m.latestValue,
      prevValue: m.prevValue,
      deltaAbs: m.deltaAbs,
      deltaPct: m.deltaPct,
      zScore3y: m.zScore3y,
      pctRank3y: m.pctRank3y,
      status: list.length ? "ok" : "pending",
      lastError: null,
      updatedAt: "2026-11-12T00:00:00Z",
    };
  });
  const harness = defaultMacroHarnessConfig();
  const evalRes = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: "2026-11-12" });
  const { pack } = await buildMacroValuationPack({
    snapshotId: "snap_inv_1",
    asOf: "2026-11-12",
    ledgerHash: "h_inv",
    regime: evalRes.regime,
    regimeConfidence: evalRes.regimeConfidence,
    rows,
    harness,
    yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
    signals: evalRes.signals,
  });
  return { evalRes, pack };
}

function samplePortfolioSnapshot(): PortfolioRiskSnapshot {
  return {
    schemaVersion: "user-portfolio-risk.v1",
    snapshotId: "snap_p1",
    userId: "owner",
    baseCurrency: "USD",
    asOf: "2026-11-12T16:00:00Z",
    status: "ready",
    positions: [
      {
        positionId: "p1",
        accountId: "a1",
        accountName: "Margin",
        brokerageName: "BrokerX",
        ticker: "ALPHA",
        displaySymbol: "ALPHA",
        description: "Alpha Semi",
        assetType: "equity",
        quantity: 300,
        price: 200,
        costBasis: 150,
        marketValue: 60_000,
        estimatedBaseMarketValue: 60_000,
        unrealizedPnl: 15_000,
        unrealizedPnlPct: 33.3,
        weightPct: 60,
        currency: "USD",
        fxRateToBase: 1,
        sector: "Semiconductors",
        beta: 1.5,
        cashEquivalent: false,
        optionDetails: null,
        researchLink: {
          covered: true,
          valuationVerdict: "supported",
          valuationStatus: "ready",
          pricePosition: "above",
          gapToBasePct: 14.5,
          fairValueLow: 155,
          fairValueBase: 175,
          fairValueHigh: 195,
          latestFilingForm: "10-Q",
          latestFilingDate: "2026-11-01",
          recentEventTitle: null,
        },
      },
      {
        positionId: "p2",
        accountId: "a1",
        accountName: "Margin",
        brokerageName: "BrokerX",
        ticker: "UTIL",
        displaySymbol: "UTIL",
        description: "Defensive Utilities",
        assetType: "equity",
        quantity: 200,
        price: 100,
        costBasis: 95,
        marketValue: 20_000,
        estimatedBaseMarketValue: 20_000,
        unrealizedPnl: 1_000,
        unrealizedPnlPct: 5.2,
        weightPct: 20,
        currency: "USD",
        fxRateToBase: 1,
        sector: "Utilities",
        beta: 0.75,
        cashEquivalent: false,
        optionDetails: null,
        researchLink: null,
      },
      {
        positionId: "p3",
        accountId: "a1",
        accountName: "Margin",
        brokerageName: "BrokerX",
        ticker: "BOND",
        displaySymbol: "BOND",
        description: "Long Treasury ETF",
        assetType: "bond",
        quantity: 100,
        price: 100,
        costBasis: 100,
        marketValue: 10_000,
        estimatedBaseMarketValue: 10_000,
        unrealizedPnl: 0,
        unrealizedPnlPct: 0,
        weightPct: 10,
        currency: "USD",
        fxRateToBase: 1,
        sector: "Fixed Income",
        beta: 0.2,
        cashEquivalent: false,
        optionDetails: null,
        researchLink: null,
      },
    ],
    exposure: {
      netEquity: 100_000,
      grossExposure: 90_000,
      netExposure: 90_000,
      longExposure: 90_000,
      shortExposure: 0,
      cashTotal: 10_000,
      cashWeightPct: 10,
      optionPremiumValue: 0,
      optionNotional: 0,
      top1WeightPct: 60,
      top5WeightPct: 90,
      hhi: 4100,
      sectorWeights: { Semiconductors: 60, Utilities: 20, "Fixed Income": 10 },
      assetClassWeights: { equity: 80, bond: 10, cash: 10 },
      currencyWeights: { USD: 100 },
      factorExposures: { portfolio_beta: 1.25, gross_leverage_ratio: 0.9 },
      underlyingExposures: [
        {
          ticker: "ALPHA",
          equityValue: 60_000,
          optionMarketValue: 0,
          optionNotionalExposure: 0,
          combinedValue: 60_000,
          weightPct: 60,
          covered: true,
        },
        {
          ticker: "UTIL",
          equityValue: 20_000,
          optionMarketValue: 0,
          optionNotionalExposure: 0,
          combinedValue: 20_000,
          weightPct: 20,
          covered: false,
        },
      ],
    },
    margin: {
      equity: 100_000,
      marginDebt: 0,
      buyingPower: 200_000,
      maintenanceRequirement: 22_500,
      excessLiquidity: 77_500,
      leverageRatio: 0.9,
      basis: "estimated_reg_t",
      status: "healthy",
    },
    stressTests: [],
  };
}

function dashboardFixture(): PortfolioDashboardResponse {
  return {
    schemaVersion: "user-portfolio-dashboard.v1",
    configured: true,
    retrievedAt: "2026-11-12T16:00:00Z",
    baseCurrency: "USD",
    fxNote: "",
    partialFailures: [],
    connections: [],
    accounts: [],
    snapshot: samplePortfolioSnapshot(),
    recentOrders: [],
    transactions: [],
    transactionsTotalCount: 0,
    diagnosis: null,
    diagnosisHistory: [],
    marketContext: { macroRegime: null, macroAsOf: "2026-11-12", liquidityRegime: null },
  };
}

describe("UserAgent macro impact, guardrails, portfolio macro stress & valuation inversion gate", () => {
  it("evaluates macro guardrails independently without portfolio guardrail evaluation clobbering them", async () => {
    const { pack } = await buildInvertedMacroFixture();
    const snap = samplePortfolioSnapshot();
    const nowIso = "2026-11-12T17:00:00Z";

    const rCurve2y = normalizeGuardrailInput({ kind: "macro_curve_10y_2y_below", threshold: 0 }, nowIso);
    const rCurve3m = normalizeGuardrailInput({ kind: "macro_curve_10y_3m_below", threshold: -10 }, nowIso);
    const rHy = normalizeGuardrailInput({ kind: "macro_hy_oas_above", threshold: 450 }, nowIso);
    const rReal = normalizeGuardrailInput({ kind: "macro_real_10y_above", threshold: 2.25 }, nowIso);
    const rCash = normalizeGuardrailInput({ kind: "min_cash_pct", threshold: 15 }, nowIso);

    assert.equal(rCurve2y.unit, "bps");
    assert.equal(rReal.unit, "pct");

    const portfolioEvals = evaluateRiskGuardrails(snap, [rCurve2y, rCurve3m, rHy, rReal, rCash]);
    assert.equal(portfolioEvals.length, 1);
    assert.equal(portfolioEvals[0]?.ruleId, rCash.ruleId);

    const macroEvals = evaluateMacroGuardrails(pack, [rCurve2y, rCurve3m, rHy, rReal, rCash]);
    assert.equal(macroEvals.length, 4);
    for (const ev of macroEvals) {
      assert.equal(ev.nextState, "breached", `Expected ${ev.detail} to breach`);
      assert.equal(ev.newlyBreached, true);
    }

    assert.deepEqual(evaluateMacroGuardrails(null, [rCurve2y]), []);
  });

  it("computes portfolio macro stress tests (bonds hedge recession shock) while preserving 4 baseline stress tests", () => {
    const snap = samplePortfolioSnapshot();
    const baseline = computeStressTests({
      positions: snap.positions,
      exposure: snap.exposure,
      margin: snap.margin!,
    });
    assert.equal(baseline.length, 4);

    const macroStress = computePortfolioMacroStressTests({
      positions: snap.positions,
      exposure: snap.exposure,
      margin: snap.margin,
      marketContext: {
        macroRegime: "neutral_transition",
        macroAsOf: "2026-11-12",
        liquidityRegime: "neutral_mixed",
        yieldCurveInverted: true,
      },
    });
    assert.equal(macroStress.length, 2);
    const invRecession = macroStress.find((s) => s.scenarioId === "yield_curve_inversion_recession");
    assert.ok(invRecession);
    assert.match(invRecession.label, /当前倒挂/);
    assert.ok(invRecession.estimatedPnl < 0);

    const bondOnly = computePortfolioMacroStressTests({
      positions: [snap.positions[2]!],
      exposure: { ...snap.exposure, netEquity: 10_000 },
      margin: { ...snap.margin!, equity: 10_000 },
      marketContext: { macroRegime: null, macroAsOf: null, liquidityRegime: null, yieldCurveInverted: true },
    });
    assert.equal(bondOnly[0]?.estimatedDrawdownPct, 6);
  });

  it("shows portfolio drivers directly in the briefing and separates watchlists from holdings", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const ycSignal = evalRes.signals.find((s) => s.category === "yield_curve")!;
    assert.ok(ycSignal);

    const dashboard = dashboardFixture();
    const delivered = buildPersonalizedMacroSignalDelivery({
      signal: ycSignal,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      portfolioDashboard: dashboard,
      hasPortfolioAccess: true,
      watchlist: ["ALPHA"],
    });

    assert.equal(delivered.card.kind, "macro_signal");
    assert.equal(delivered.card.target.kind, "macro_stage");
    assert.equal(delivered.bubbles.length, 1);
    assert.equal(delivered.bubbles[0]!.text, delivered.briefingSummary);
    assert.match(delivered.briefingSummary, /压力测试.*-22.26%.*ALPHA.*-20.7 个百分点.*BOND.*0.6 个百分点/);
    assert.match(delivered.card.portfolioImpact, /现金占比 10%/);
    assert.match(delivered.card.portfolioImpact, /22,260/);
    assert.match(delivered.card.portfolioImpact, /2026-11-12 16:00 UTC/);
    assert.equal(delivered.card.valuationImpact, "");
    assert.equal(delivered.card.whatItMeans, "");
    assert.match(delivered.card.affectedHoldings[0]!.note, /60%.*-20.7 个百分点.*-34.5%/);
    assert.doesNotMatch(JSON.stringify(delivered), /重点核对|需重新核对|风险融资更贵|可抵消部分损失/);
    assert.deepEqual(delivered.card.affectedHoldings.map((h) => [h.ticker, h.stressDrawdownPct]), [
      ["ALPHA", -34.5], ["UTIL", -10.8], ["BOND", 6],
    ]);
    assert.equal(delivered.card.affectedHoldings[0]?.gapToBasePct, 14.5);
    assert.equal(delivered.card.affectedHoldings[1]?.gapToBasePct, null);

    const watchlistOnly = buildPersonalizedMacroSignalDelivery({
      signal: ycSignal,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      portfolioDashboard: null,
      watchlist: ["ALPHA"],
    });
    assert.equal(watchlistOnly.bubbles.length, 1);
    assert.match(watchlistOnly.card.portfolioImpact, /未接入授权持仓.*自选股 ALPHA/);
    assert.equal(watchlistOnly.card.affectedHoldings.length, 0);
    assert.equal(watchlistOnly.card.valuationImpact, "");
    assert.equal(watchlistOnly.card.whatItMeans, "");
    assert.equal(watchlistOnly.briefingSummary, "未接入授权持仓。自选股 ALPHA。");

    const digest = formatCompactMacroSystemContext(
      {
        snapshotId: "snap_inv_1",
        ledgerHash: "h_inv",
        materialAnchorHash: pack.materialAnchorHash,
        asOf: "2026-11-12",
        regime: evalRes.regime,
        regimeConfidence: evalRes.regimeConfidence,
        liquidityRegime: evalRes.liquidityRegime,
        pillarScores: evalRes.pillarScores,
        yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
        signals: evalRes.signals,
        anomalies: evalRes.anomalies,
        highlights: [],
        stageReportId: null,
        stageVersion: null,
        createdAt: "2026-11-12T00:00:00Z",
      },
      pack,
    );
    assert.match(digest, /10Y-2Y -40bps/);
    assert.match(digest, /已倒挂 12 个交易日/);
  });

  it("uses observations rather than legacy interpretations in new cards, prompts and agent context", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const legacy = "旧版解读样本";
    const signal = {
      ...evalRes.signals.find((s) => s.category === "yield_curve")!,
      titleZh: legacy, summaryZh: legacy, whatItMeansZh: legacy, portfolioImpactZh: legacy, valuationImpactZh: legacy,
    };
    const delivery = buildPersonalizedMacroSignalDelivery({ signal });
    assert.match(delivery.card.title, /10Y-2Y.*-40/);
    assert.doesNotMatch(JSON.stringify(delivery), new RegExp(legacy));
    const digest = formatCompactMacroSystemContext({
      ...evalRes, snapshotId: pack.snapshotId, asOf: pack.asOf, ledgerHash: "old", materialAnchorHash: pack.materialAnchorHash,
      yieldCurveAnalysis: { ...evalRes.yieldCurveAnalysis!, headlineZh: legacy }, signals: [signal],
      highlights: [], stageReportId: null, stageVersion: null, createdAt: "2026-11-12T00:00:00Z",
    }, pack);
    assert.match(digest, /10Y-2Y.*-40/);
    assert.doesNotMatch(digest, new RegExp(legacy));
  });

  it("selects the scenario from the trigger, including the direction of rate moves", () => {
    const context = { portfolioDashboard: dashboardFixture(), hasPortfolioAccess: true };
    const run = (category: Parameters<typeof analyzeMacroPortfolio>[0], direction?: "up" | "down") =>
      analyzeMacroPortfolio(category, context, direction);
    assert.match(run("real_rates", "up").brief, /利率 \+100bp.*-9%/);
    assert.match(run("inflation").brief, /利率 \+100bp.*-9%/);
    assert.match(run("real_rates", "down").brief, /权益 −20%.*债券 \+6%.*-22.26%/);
    assert.doesNotMatch(run("real_rates", "down").portfolioImpact, /\+100bp|急跌源于避险/);
    assert.match(run("growth_labor").brief, /权益 −20%.*-22.26%/);
    assert.match(run("credit_stress").brief, /高收益债利差 \+220bp.*-15.09%/);
    assert.match(run("liquidity").brief, /高收益债利差 \+220bp.*-15.09%/);
    assert.match(run("volatility_positioning").brief, /大盘 −15%.*-16.05%/);
    assert.match(run("yield_curve").brief, /权益 −20%.*-22.26%/);
    for (const category of ["real_rates", "inflation", "growth_labor", "credit_stress",
      "liquidity", "volatility_positioning", "yield_curve"] as const) {
      const result = run(category);
      assert.equal(result.valuationImpact, "");
      assert.equal(result.whatItMeans, "");
      assert.doesNotMatch(JSON.stringify(result), /可能|应该|重点核对|增长转弱|避险|传导|建议/);
    }
  });

  it("ranks by net P&L across accounts and derivatives, includes small offsets and counts positions beyond the top four", () => {
    const dashboard = dashboardFixture();
    const snapshot = dashboard.snapshot!;
    const [large, smaller, bond] = snapshot.positions;
    const defensive = { ...large!, sector: "Utilities", beta: 0.75, estimatedBaseMarketValue: 30000 };
    const volatile = { ...smaller!, sector: null, beta: 2, estimatedBaseMarketValue: 20000 };
    snapshot.positions = [
      defensive,
      ...["ONE", "TWO", "THREE"].map((ticker) => ({ ...defensive, ticker, estimatedBaseMarketValue: 11000 })),
      volatile,
      { ...volatile, accountId: "second", estimatedBaseMarketValue: 2000 },
      {
        ...volatile, ticker: "contract", assetType: "option", estimatedBaseMarketValue: 1000,
        optionDetails: { underlyingTicker: volatile.ticker, optionType: "put", notionalValue: -5000,
          strikePrice: 50, expirationDate: "2027-03-19", multiplier: 100 },
      },
      { ...bond!, estimatedBaseMarketValue: 1000 },
    ];
    const result = analyzeMacroPortfolio("growth_labor", { portfolioDashboard: dashboard, hasPortfolioAccess: true });
    assert.equal(result.affectedHoldings.length, 4);
    assert.equal(result.affectedHoldings[0]?.ticker, volatile.ticker);
    assert.equal(result.affectedHoldings[0]?.contributionPctPoints, -7.8);
    assert.equal(result.affectedHoldings[0]?.stressDrawdownPct, null);
    assert.match(result.affectedHoldings[0]!.note, /23%.*合并现货与买入看跌期权/);
    assert.equal(result.affectedHoldings[3]?.ticker, bond!.ticker);
    assert.match(result.brief, /-14.54%.*UTIL.*BOND/);
    assert.match(result.portfolioImpact, /14,544.*[\s\S]*全部 6 个/);
    assert.doesNotMatch(JSON.stringify(result), /BrokerX|second|Margin/);
  });

  it("never substitutes watchlists, errors, stale, incomplete or simulated accounts for an authorized live portfolio", () => {
    const unavailable = (update: (dash: PortfolioDashboardResponse) => void, expected: RegExp, access = true) => {
      const dashboard = dashboardFixture();
      update(dashboard);
      const result = analyzeMacroPortfolio("inflation", {
        portfolioDashboard: dashboard, hasPortfolioAccess: access, watchlist: ["WATCH"],
      });
      assert.deepEqual(result.affectedHoldings, []);
      assert.match(result.brief, expected);
      assert.doesNotMatch(JSON.stringify(result), /ALPHA|UTIL|BOND|BrokerX|secret|组合净值变动/);
    };
    unavailable(() => {}, /自选股 WATCH/, false);
    unavailable((d) => { d.snapshot = null; }, /不可用/);
    unavailable((d) => { d.snapshot!.positions = []; }, /非现金/);
    unavailable((d) => { d.snapshot!.margin!.equity = 0; }, /净值/);
    unavailable((d) => { d.snapshot!.positions[0]!.price = null; }, /报价/);
    unavailable((d) => { d.snapshot!.positions[0]!.currency = "KRW"; }, /汇率/);
    unavailable((d) => { d.snapshot!.fxFallbackCurrencies = ["KRW"]; }, /汇率/);
    unavailable((d) => { d.cache = { source: "stale-cache", stale: true, lastSyncError: "secret",
      refreshing: true, syncedAt: null, expiresAt: null, ageSeconds: 900 }; }, /过期/);
    unavailable((d) => { d.accounts = [{ isPaper: true } as PortfolioDashboardResponse["accounts"][number]]; }, /模拟/);
    unavailable((d) => { d.partialFailures = [{ scope: "positions", accountId: null, accountName: null, message: "secret" }]; }, /不完整/);
  });

  it("adds grouped holdings analysis to personal guardrails, even without a public alert", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const rules = [
      normalizeGuardrailInput({ kind: "macro_curve_10y_2y_below", threshold: 0 }, pack.asOf),
      normalizeGuardrailInput({ kind: "macro_curve_10y_3m_below", threshold: 0 }, pack.asOf),
      normalizeGuardrailInput({ kind: "macro_hy_oas_above", threshold: 400 }, pack.asOf),
      normalizeGuardrailInput({ kind: "macro_real_10y_above", threshold: 2 }, pack.asOf),
    ];
    const breaches = evaluateMacroGuardrails(pack, rules).map((ev, i) => ({
      detail: ev.detail, rule: { ...rules[i]!, lastObservedValue: ev.observedValue },
    }));
    const context = { portfolioDashboard: dashboardFixture(), hasPortfolioAccess: true };
    const delivery = buildMacroGuardrailDelivery(breaches, { asOf: pack.asOf }, context);
    assert.equal(delivery.cards.length, 3);
    assert.equal(delivery.cards[0]!.metrics.length, 2);
    assert.equal(delivery.cards[0]!.metrics[1]!.value, "-70bp");
    assert.match(delivery.summary, /10Y-2Y.*压力测试.*ALPHA.*共触发 4/);
    assert.match(delivery.cards[1]!.portfolioImpact, /高收益债/);
    assert.match(delivery.cards[2]!.portfolioImpact, /利率 \+100bp/);
    for (const card of delivery.cards) {
      assert.equal(card.whatItMeans, "");
      assert.equal(card.valuationImpact, "");
    }
    const combined = buildMacroGuardrailDelivery(breaches, pack, context, evalRes.signals);
    assert.equal(combined.cards.length, 3);
    assert.equal(combined.cards[0]!.signalId, "sig_yield_curve_inversion");
    assert.equal(combined.cards[0]!.severity, "critical");
    const early = buildMacroGuardrailDelivery(breaches, pack, context, [evalRes.signals[0]!]);
    const credit = evalRes.signals.find((s) => s.category === "credit_stress")!;
    assert.deepEqual(buildMacroSignalDedupKeys(early.cards[1]!, pack.asOf), buildMacroSignalDedupKeys(credit, pack.asOf));
  });

  it("includes yield_curve_inversion_recession first in simulatePortfolioRebalance when inverted", () => {
    const snap = samplePortfolioSnapshot();
    const sim = simulatePortfolioRebalance(
      snap,
      [{ ticker: "ALPHA", action: "trim_pct", value: 40 }],
      {
        macroRegime: "neutral_transition",
        macroAsOf: "2026-11-12",
        liquidityRegime: "neutral_mixed",
        yieldCurveInverted: true,
        yieldCurveStatus: "deeply_inverted",
      },
    );
    assert.equal(sim.stressComparison[0]?.scenarioId, "yield_curve_inversion_recession");
    assert.ok(sim.stressComparison[0]!.afterDrawdownPct > sim.stressComparison[0]!.beforeDrawdownPct);
    assert.ok(sim.stressComparison[0]!.deltaPnl > 0);
  });

  it("hydrates legacy D1 macro_snapshots for readPortfolioMarketContext & formatCompactMacroSystemContext", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const legacyPack = {
      ...pack,
      discountAnchors: { ...pack.discountAnchors, yieldCurveAnalysis: undefined },
      activeSignals: undefined,
    };
    const legacySummary = {
      snapshotId: "snap_legacy_d1",
      ledgerHash: "h_leg",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: "2026-11-12",
      regime: evalRes.regime,
      regimeConfidence: evalRes.regimeConfidence,
      liquidityRegime: evalRes.liquidityRegime,
      pillarScores: evalRes.pillarScores,
      anomalies: evalRes.anomalies,
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-11-12T00:00:00Z",
    };

    const mockDb = {
      prepare() {
        return {
          bind() { return this; },
          async first() {
            return {
              snapshot_id: "snap_legacy_d1",
              ledger_hash: "h_leg",
              material_anchor_hash: pack.materialAnchorHash,
              as_of: "2026-11-12",
              regime: evalRes.regime,
              regime_confidence: evalRes.regimeConfidence,
              valuation_pack_json: JSON.stringify(legacyPack),
              summary_json: JSON.stringify(legacySummary),
              r2_key: "macro/snapshots/snap_legacy_d1.json",
              stage_report_id: null,
              stage_version: null,
              stage_r2_key: null,
              created_at: "2026-11-12T00:00:00Z",
            };
          },
        };
      },
    } as unknown as D1Database;

    const ctx = await readPortfolioMarketContext(mockDb);
    assert.deepEqual(ctx.macroReadings, []);
    assert.equal(ctx.yieldCurveInverted, true);
    assert.ok(ctx.yieldCurveHeadlineZh && ctx.yieldCurveHeadlineZh.length > 5);
    assert.equal("yieldCurveWhatItMeansZh" in ctx, false);
    assert.equal("yieldCurvePortfolioImpactZh" in ctx, false);
    assert.equal("yieldCurveValuationImpactZh" in ctx, false);
    assert.doesNotMatch(JSON.stringify(ctx.activeMacroSignals), /whatItMeansZh|portfolioImpactZh|valuationImpactZh|portfolioStance/);
    assert.ok((ctx.activeMacroSignals?.length ?? 0) >= 2);

    const legacyDigest = formatCompactMacroSystemContext(legacySummary, legacyPack);
    assert.match(legacyDigest, /美债收益率曲线状态：deeply_inverted/);
    assert.match(legacyDigest, /当前活跃宏观监测信号/);

    const highlights = [
      { seriesId: "macro_liq_sofr_iorb_spread", latestValue: 0, titleZh: "SOFR − IORB 融资利差", unit: "bps", latestDate: "2026-11-12" },
      { seriesId: "macro_us_core_pce_yoy", latestValue: null, titleZh: "核心 PCE 物价同比", unit: "%", latestDate: null },
      { seriesId: "macro_us_real_gdp_qoq", latestValue: 2.5, titleZh: "美国实际 GDP 环比折年率", unit: "%", latestDate: "2026-09-30" },
    ];
    Object.assign(legacySummary, { highlights });
    assert.deepEqual((await readPortfolioMarketContext(mockDb)).macroReadings, [
      { seriesId: "macro_us_real_gdp_qoq", value: 2.5, titleZh: "美国实际 GDP 环比折年率", unit: "%", asOf: "2026-09-30" },
      { seriesId: "macro_liq_sofr_iorb_spread", value: 0, titleZh: "SOFR − IORB 融资利差", unit: "bps", asOf: "2026-11-12" },
    ]);
  });

  it("returns unavailable when no verified company valuation exists in read_company_research, auto-emits MacroSignalCard on read_macro_monitor(all), and evaluates macro guardrails in get_portfolio_snapshot", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const legacyPack = {
      ...pack,
      discountAnchors: { ...pack.discountAnchors, yieldCurveAnalysis: undefined },
      activeSignals: undefined,
    };
    const legacySummary = {
      snapshotId: "snap_legacy_tool",
      ledgerHash: "h_tool",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: "2026-11-12",
      regime: evalRes.regime,
      regimeConfidence: evalRes.regimeConfidence,
      liquidityRegime: evalRes.liquidityRegime,
      pillarScores: evalRes.pillarScores,
      anomalies: evalRes.anomalies,
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-11-12T00:00:00Z",
    };

    const mockDb = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM macro_snapshots")) {
              return {
                snapshot_id: "snap_legacy_tool",
                ledger_hash: "h_tool",
                material_anchor_hash: pack.materialAnchorHash,
                as_of: "2026-11-12",
                regime: evalRes.regime,
                regime_confidence: evalRes.regimeConfidence,
                valuation_pack_json: JSON.stringify(legacyPack),
                summary_json: JSON.stringify(legacySummary),
                r2_key: "macro/snapshots/snap_legacy_tool.json",
                stage_report_id: null,
                stage_version: null,
                stage_r2_key: null,
                created_at: "2026-11-12T00:00:00Z",
              };
            }
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;

    const emittedCards: UserAgentCard[] = [];
    const macroRule = normalizeGuardrailInput({ kind: "macro_curve_10y_2y_below", threshold: 0 }, "2026-11-12T00:00:00Z");
    const mockDash = dashboardFixture();
    mockDash.marketContext = { macroRegime: evalRes.regime, macroAsOf: "2026-11-12", liquidityRegime: evalRes.liquidityRegime, yieldCurveInverted: true };

    const tools = buildUserAgentTools({
      env: { DB: mockDb } as never,
      userHash: "h1",
      hasPortfolioAccess: true,
      watchlist: ["ALPHA"],
      operationId: "op1",
      readGuardrails: () => [macroRule],
      upsertGuardrail: () => undefined,
      deleteGuardrail: () => false,
      emitCard: (c) => emittedCards.push(c),
      onToolProgress: () => undefined,
      getCachedPortfolio: async () => mockDash,
    });

    const readCompany = tools.find((t) => t.name === "read_company_research")!;
    const companyJson = JSON.parse(await readCompany.execute({ ticker: "ALPHA" }));
    assert.equal(companyJson.ticker, "ALPHA");
    assert.equal(companyJson.valuation, null);
    assert.equal(companyJson.valuationStatus, "unavailable");

    const readMacro = tools.find((t) => t.name === "read_macro_monitor")!;
    const macroJson = JSON.parse(await readMacro.execute({ focus: "all" }));
    assert.equal(macroJson.available, true);
    assert.equal(macroJson.yieldCurveAnalysis.isInverted, true);
    assert.equal(emittedCards.length, 1);
    assert.equal(emittedCards[0]?.kind, "macro_signal");
    if (emittedCards[0]?.kind === "macro_signal") {
      assert.equal(emittedCards[0].target.kind, "macro_stage");
      if (emittedCards[0].target.kind === "macro_stage") {
        assert.equal(emittedCards[0].target.seriesId, null);
      }
    }

    // Signal cards stay in chat, but the agent must not link users to the retired iOS destination.
    const attach = tools.find((t) => t.name === "attach_report_card")!;
    const obsolete = JSON.parse(await attach.execute({
      kind: "macro_stage", badge: "宏观", title: "利差", summary: "查看数据",
    }));
    assert.ok(obsolete.error);
    assert.equal(emittedCards.length, 1);

    const getPortfolio = tools.find((t) => t.name === "get_portfolio_snapshot")!;
    const portfolioJson = JSON.parse(await getPortfolio.execute({}));
    assert.equal(portfolioJson.guardrails[0].evaluation.nextState, "breached");
  });

  it("fans out macro_signal and macro_sync events via dispatchMacroSignalEvents and adapts legacy iOS clients safely", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const ycSignal = evalRes.signals.find((s) => s.category === "yield_curve")!;

    const receivedEvents: Array<{ userId: string; event: UserProactiveEventInput }> = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async all() {
            if (sql.includes("FROM user_agent_subscribers")) {
              return {
                results: [
                  { user_sub: "u_owner", email: "owner@example.com", display_name: "Owner", has_portfolio_access: 1 },
                  { user_sub: "u_guest", email: "guest@example.com", display_name: "Guest", has_portfolio_access: 0 },
                ],
              };
            }
            if (sql.includes("FROM app_profile_watchlist")) {
              return { results: [{ profile_id: "u_guest", ticker: "ALPHA" }] };
            }
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;

    const mockResolveStub = async () => ({
      ingestProactiveEvent: async (caller: { userId: string }, event: UserProactiveEventInput) => {
        receivedEvents.push({ userId: caller.userId, event });
        return { accepted: true };
      },
    }) as never;

    const r1 = await dispatchMacroSignalEvents(
      { DB: mockDb, PORTFOLIO_OWNER_EMAIL: "owner@example.com" },
      { snapshotId: "snap_1", asOf: "2026-11-12", signals: [ycSignal], yieldCurveAnalysis: evalRes.yieldCurveAnalysis, valuationPack: pack, resolveStub: mockResolveStub },
    );
    assert.equal(r1.dispatched, 2);
    assert.equal(r1.triggered, 2);
    const dedup = buildMacroSignalDedupKeys(ycSignal, "2026-11-12");
    assert.equal(receivedEvents[0]?.event.kind, "macro_signal");
    assert.equal(receivedEvents[0]?.event.eventKey, dedup.eventKey);

    const syncEvents: Array<{ userId: string; event: UserProactiveEventInput }> = [];
    const mockSyncResolveStub = async () => ({
      ingestProactiveEvent: async (caller: { userId: string }, event: UserProactiveEventInput) => {
        syncEvents.push({ userId: caller.userId, event });
        return { accepted: true };
      },
    }) as never;
    const r2 = await dispatchMacroSignalEvents(
      { DB: mockDb, PORTFOLIO_OWNER_EMAIL: "owner@example.com" },
      { snapshotId: "snap_2", asOf: "2026-11-13", signals: [], yieldCurveAnalysis: null, valuationPack: pack, resolveStub: mockSyncResolveStub },
    );
    assert.equal(r2.dispatched, 2);
    assert.equal(syncEvents[0]?.event.kind, "macro_sync");
    assert.equal(syncEvents[0]?.event.eventKey, "macro-sync:snap_2");

    const delivered = buildPersonalizedMacroSignalDelivery({ signal: ycSignal, yieldCurveAnalysis: evalRes.yieldCurveAnalysis });
    const state: UserAgentStateResponse = {
      schemaVersion: "user-agent-state.v1",
      userId: "u1",
      displayName: "U1",
      hasPortfolioAccess: false,
      lastSeq: 1,
      activeOperationId: null,
      items: [
        {
          seq: 1,
          itemId: "m1",
          clientMessageId: null,
          role: "assistant",
          origin: "proactive_event",
          status: "completed",
          bubbles: delivered.bubbles,
          cards: [delivered.card],
          toolSteps: [],
          attachments: [],
          createdAt: "2026-11-12T00:00:00Z",
        },
      ],
      briefings: [
        {
          briefingId: "b1",
          eventKey: dedup.eventKey,
          category: "macro_signal",
          severity: "high",
          title: delivered.briefingTitle,
          summary: delivered.briefingSummary,
          ticker: null,
          target: delivered.card.target,
          threadItemId: "m1",
          readAt: null,
          dismissedAt: null,
          createdAt: "2026-11-12T00:00:00Z",
        },
      ],
      unreadBriefingsCount: 1,
      guardrails: [],
      syncedAt: "2026-11-12T00:00:00Z",
    };

    const adapted = adaptUserAgentStateForClient(state, {
      supportsMacroSignalCard: false,
      supportsPrivateResearch: false,
      supportsA2UI: false,
      supportsCompanionV1: false,
    });
    assert.equal(adapted.items[0]?.cards[0]?.kind, "report_link");
    assert.deepEqual(adapted.items[0]?.bubbles, delivered.bubbles);
    assert.equal(adapted.briefings[0]?.target.kind, "market_report");
    if (adapted.briefings[0]?.target.kind === "market_report") {
      assert.equal(adapted.briefings[0].target.researchKind, "macro");
    }

    const adaptedSse = adaptUserAgentSseEventForClient(
      {
        type: "card",
        operationId: "op1",
        card: delivered.card,
      },
      {
        supportsMacroSignalCard: false,
        supportsCompanionV1: false,
        supportsPrivateResearch: false, supportsA2UI: false, hasPortfolioAccess: false,
      },
    );
    assert.notEqual(adaptedSse, null);
    assert.ok(adaptedSse);
    assert.equal(adaptedSse.type, "card");
    if (adaptedSse.type === "card") {
      assert.equal(adaptedSse.card.kind, "report_link");
    }
  });

  it("delivers undelivered secondary macro alert without letting an already-delivered primary alert shadow it", async () => {
    const { evalRes } = await buildInvertedMacroFixture();
    const ycBase = evalRes.signals.find((s) => s.category === "yield_curve")!;
    const creditBase = evalRes.signals.find((s) => s.category === "credit_stress")!;
    const realBase = evalRes.signals.find((s) => s.category === "real_rates")!;
    assert.ok(ycBase && creditBase && realBase);

    const asOf = "2026-11-12";
    const ycPersisting = { ...ycBase, severity: "critical" as const, transition: "persisting" as const };
    const creditFresh = { ...creditBase, severity: "alert" as const, transition: "new" as const };
    const realFresh = { ...realBase, severity: "alert" as const, transition: "new" as const };

    const ycDedup = buildMacroSignalDedupKeys(ycPersisting, asOf);
    const selectedSecondary = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditFresh, realFresh],
      asOf,
      isDelivered: (d) => d.asOfDeliveryKey === ycDedup.asOfDeliveryKey,
      isPersistOnCooldown: (d) => d.cooldownKey === ycDedup.cooldownKey,
    });
    assert.equal(selectedSecondary.length, 1);
    assert.equal(selectedSecondary[0]?.signal.signalId, creditFresh.signalId);

    const ycFresh = { ...ycBase, severity: "critical" as const, transition: "new" as const };
    const selectedBothFresh = selectPendingMacroSignalsForSync({
      signals: [ycFresh, creditFresh, realFresh],
      asOf,
      isDelivered: () => false,
      isPersistOnCooldown: () => false,
    });
    assert.deepEqual(
      selectedBothFresh.map((x) => x.signal.signalId),
      [ycFresh.signalId, creditFresh.signalId],
    );

    const creditPersisting = { ...creditBase, severity: "alert" as const, transition: "persisting" as const };
    const selectedPersistFallback = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditPersisting],
      asOf,
      isDelivered: () => false,
      isPersistOnCooldown: (d) => d.cooldownKey === ycDedup.cooldownKey,
    });
    assert.equal(selectedPersistFallback.length, 1);
    assert.equal(selectedPersistFallback[0]?.signal.signalId, creditPersisting.signalId);

    const creditDedup = buildMacroSignalDedupKeys(creditFresh, asOf);
    const deliveredKeys = new Set([ycDedup.asOfDeliveryKey, creditDedup.asOfDeliveryKey]);
    const selectedNone = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditFresh, realFresh],
      asOf,
      isDelivered: (d) => deliveredKeys.has(d.asOfDeliveryKey),
      isPersistOnCooldown: () => false,
    });
    assert.deepEqual(selectedNone, []);

    const creditPersistDedup = buildMacroSignalDedupKeys(creditPersisting, asOf);
    const deliveredPersisting = new Set([ycDedup.asOfDeliveryKey, creditPersistDedup.asOfDeliveryKey]);
    const selectedFreshOverPersist = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditPersisting, realFresh],
      asOf,
      isDelivered: (d) => deliveredPersisting.has(d.asOfDeliveryKey),
      isPersistOnCooldown: () => false,
    });
    assert.equal(selectedFreshOverPersist.length, 1);
    assert.equal(selectedFreshOverPersist[0]?.signal.signalId, realFresh.signalId);

    const { pack } = await buildInvertedMacroFixture();
    const legacyPackNo3m = {
      ...pack,
      discountAnchors: {
        ...pack.discountAnchors,
        curveSlope10y2yBps: 10,
        curveSlope10y3mBps: null,
        yieldCurveAnalysis: undefined,
      },
      activeSignals: undefined,
    };
    const hydratedForGuardrail = hydrateMacroValuationPack({ pack: legacyPackNo3m, asOf });
    assert.equal(hydratedForGuardrail.discountAnchors.curveSlope10y3mBps, -70);
    const rule3m = normalizeGuardrailInput(
      {
        kind: "macro_curve_10y_3m_below",
        threshold: 0,
        label: "10Y-3M 倒挂预警",
      },
      `${asOf}T12:00:00Z`,
    );
    assert.equal(rule3m.updatedAt, `${asOf}T12:00:00Z`);
    const gr3m = evaluateMacroGuardrails(hydratedForGuardrail, [rule3m]);
    assert.equal(gr3m[0]?.newlyBreached, true);
    assert.equal(gr3m[0]?.observedValue, -70);

    const adaptedState = adaptUserAgentStateForClient(
      {
        schemaVersion: "user-agent-state.v1",
        userId: "u1",
        displayName: "U1",
        hasPortfolioAccess: false,
        lastSeq: 1,
        activeOperationId: null,
        items: [
          {
            seq: 1,
            itemId: "i1",
            clientMessageId: null,
            role: "assistant",
            origin: "proactive_event",
            status: "completed",
            bubbles: [],
            cards: [
              {
                kind: "report_link",
                cardId: "rl1",
                badge: "宏观",
                title: "利差预警",
                summary: "摘要",
                ticker: null,
                publishedAt: "2026-11-12",
                target: { kind: "macro_stage", focusTab: "yield_curve", seriesId: "macro_us_curve_10y_2y", signalId: "sig1" },
              },
            ],
            toolSteps: [],
            attachments: [],
            createdAt: "2026-11-12T00:00:00Z",
          },
        ],
        briefings: [
          {
            briefingId: "b1",
            eventKey: "e1",
            category: "macro_signal",
            severity: "high",
            title: "曲线倒挂",
            summary: "摘要",
            ticker: null,
            target: { kind: "macro_stage", focusTab: "yield_curve", seriesId: null, signalId: "sig1" },
            threadItemId: "i1",
            readAt: null,
            dismissedAt: null,
            createdAt: "2026-11-12T00:00:00Z",
          },
        ],
        unreadBriefingsCount: 1,
        guardrails: [],
        syncedAt: "2026-11-12T00:00:00Z",
      },
      {
        supportsMacroSignalCard: false,
        supportsPrivateResearch: false,
        supportsA2UI: false,
        supportsCompanionV1: false,
      },
    );
    const adaptedCard = adaptedState.items[0]!.cards[0]!;
    assert.equal(adaptedCard.kind, "report_link");
    assert.equal(adaptedCard.target.kind, "market_report");
    assert.equal(adaptedState.briefings[0]!.target.kind, "market_report");
    const soloBriefings = adaptUserBriefingsForLegacyClient([
      {
        briefingId: "b2",
        eventKey: "e2",
        category: "macro_signal",
        severity: "high",
        title: "信用利差",
        summary: "摘要",
        ticker: null,
        target: { kind: "macro_stage", signalId: "hy_oas" },
        threadItemId: null,
        readAt: null,
        dismissedAt: null,
        createdAt: "2026-11-12T00:00:00Z",
      },
    ]);
    assert.equal(soloBriefings[0]!.target.kind, "market_report");
  });
});
