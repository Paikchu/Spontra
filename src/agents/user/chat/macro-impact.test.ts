import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ValuationResponse } from "../../company/valuation/contract.ts";
import {
  MACRO_SERIES_CATALOG,
  buildMacroValuationPack,
  computeMacroPointMetrics,
  defaultMacroHarnessConfig,
  evaluateMacroRegimeAndAnomalies,
  hydrateMacroValuationPack,
  synthesizeDerivedMacroSeries,
  type MacroSeriesRow,
} from "../../market/macro/index.ts";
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
  adaptUserAgentSseEventForLegacyClient,
  adaptUserAgentStateForLegacyClient,
  adaptUserBriefingsForLegacyClient,
  buildMacroSignalDedupKeys,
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

    // Null macroPack edge case returns empty array safely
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

    // Bond-only portfolio should gain +6% under yield_curve_inversion_recession flight-to-quality
    const bondOnly = computePortfolioMacroStressTests({
      positions: [snap.positions[2]!],
      exposure: { ...snap.exposure, netEquity: 10_000 },
      margin: { ...snap.margin!, equity: 10_000 },
      marketContext: { macroRegime: null, macroAsOf: null, liquidityRegime: null, yieldCurveInverted: true },
    });
    assert.equal(bondOnly[0]?.estimatedDrawdownPct, 6);
  });

  it("personalizes MacroSignalCard and 3 Dots bubbles for both portfolio-connected and watchlist-only users", async () => {
    const { evalRes, pack } = await buildInvertedMacroFixture();
    const ycSignal = evalRes.signals.find((s) => s.category === "yield_curve")!;
    assert.ok(ycSignal);

    const snap = samplePortfolioSnapshot();
    const dashboard: PortfolioDashboardResponse = {
      schemaVersion: "user-portfolio-dashboard.v1",
      configured: true,
      retrievedAt: "2026-11-12T16:00:00Z",
      baseCurrency: "USD",
      fxNote: "",
      partialFailures: [],
      connections: [],
      accounts: [],
      snapshot: snap,
      recentOrders: [],
      transactions: [],
      transactionsTotalCount: 0,
      diagnosis: null,
      diagnosisHistory: [],
      marketContext: {
        macroRegime: evalRes.regime,
        macroAsOf: "2026-11-12",
        liquidityRegime: evalRes.liquidityRegime,
        yieldCurveInverted: true,
        curveSlope10y2yBps: pack.discountAnchors.curveSlope10y2yBps,
        curveSlope10y3mBps: pack.discountAnchors.curveSlope10y3mBps,
      },
    };

    const mockValuation = {
      availability: "ready",
      outdated: false,
      priceGuide: { status: "available", position: "above", gapToBase: 0.145 },
      report: {
        model: {
          macroStressTests: [
            {
              id: "yield_curve_inversion_recession",
              labelEn: "Yield Curve Inversion Recession",
              labelZh: "收益率倒挂衰退传导",
              rfDeltaBps: -85,
              erpDeltaBps: 160,
              growthDeltaBps: -90,
              stressedWacc: 0.108,
              stressedPerShare: 152,
              changePercent: -13.1,
            },
          ],
        },
      },
    } as unknown as ValuationResponse;

    const delivered = buildPersonalizedMacroSignalDelivery({
      signal: ycSignal,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      portfolioDashboard: dashboard,
      companyValuations: [{ ticker: "ALPHA", valuation: mockValuation }],
      watchlist: ["ALPHA"],
    });

    assert.equal(delivered.card.kind, "macro_signal");
    assert.equal(delivered.card.target.kind, "macro_stage");
    assert.equal(delivered.bubbles.length, 3);
    assert.match(delivered.bubbles[0]!.text, /说明了什么/);
    assert.match(delivered.bubbles[1]!.text, /现金占比 10%/);
    assert.match(delivered.bubbles[2]!.text, /ALPHA.*-13\.1%/);
    assert.equal(delivered.card.affectedHoldings[0]?.ticker, "ALPHA");
    assert.equal(delivered.card.affectedHoldings[0]?.stressDrawdownPct, -13.1);

    // Watchlist-only user without brokerage portfolio
    const watchlistOnly = buildPersonalizedMacroSignalDelivery({
      signal: ycSignal,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      portfolioDashboard: null,
      companyValuations: [{ ticker: "ALPHA", valuation: mockValuation }],
      watchlist: ["ALPHA"],
    });
    assert.equal(watchlistOnly.bubbles.length, 3);
    assert.match(watchlistOnly.card.portfolioImpact, /未绑定实盘持仓/);
    assert.equal(watchlistOnly.card.affectedHoldings[0]?.ticker, "ALPHA");

    // Compact system prompt macro digest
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
    assert.equal(ctx.yieldCurveInverted, true);
    assert.ok(ctx.yieldCurveHeadlineZh && ctx.yieldCurveHeadlineZh.length > 5);
    assert.ok(ctx.yieldCurveWhatItMeansZh && ctx.yieldCurveWhatItMeansZh.length > 10);
    assert.ok(ctx.yieldCurvePortfolioImpactZh && ctx.yieldCurvePortfolioImpactZh.length > 10);
    assert.ok(ctx.yieldCurveValuationImpactZh && ctx.yieldCurveValuationImpactZh.length > 10);
    assert.ok((ctx.activeMacroSignals?.length ?? 0) >= 2);

    const legacyDigest = formatCompactMacroSystemContext(legacySummary, legacyPack);
    assert.match(legacyDigest, /美债收益率曲线状态：deeply_inverted/);
    assert.match(legacyDigest, /当前活跃宏观监测信号/);
  });

  it("exposes valuation macroAnchors/macroStressTests in read_company_research, auto-emits MacroSignalCard on read_macro_monitor(all), and evaluates macro guardrails in get_portfolio_snapshot", async () => {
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

    const baseDrivers = {
      modelType: "fcff" as const,
      revenue0: 10_000,
      path: {
        revenueGrowth: [0.12, 0.1, 0.09, 0.08, 0.07],
        operatingMargin: [0.25, 0.25, 0.26, 0.26, 0.26],
        taxRate: [0.21, 0.21, 0.21, 0.21, 0.21],
        salesToCapital: [2.2, 2.2, 2.2, 2.2, 2.2],
      },
      terminalGrowth: 0.03,
      terminalRoic: 0.18,
    };
    const makeScenarioResult = (perShare: number) => ({
      perShare,
      equityValue: perShare * 102,
      enterpriseValue: perShare * 102 - 500,
      pvExplicit: perShare * 35,
      pvTerminal: perShare * 67,
      terminalShare: 0.65,
      yearly: [
        { year: 1, revenue: 11200, nopat: 2212, reinvestment: 545, cashFlow: 1667, discountFactor: 0.913, presentValue: 1522 },
      ],
      notes: [],
    });
    const realModel = {
      calculatorVersion: "valuation.calc.v14",
      modelType: "fcff" as const,
      currency: "USD",
      discountRate: {
        value: 0.095,
        basis: "wacc" as const,
        components: {
          riskFree: 0.0425,
          beta: 1.15,
          equityRiskPremium: pack.discountAnchors.impliedErp,
          costOfEquity: 0.10,
          costOfDebt: 0.058,
          taxRate: 0.21,
          equityWeight: 0.88,
        },
        rationale: "Anchored to live MacroValuationPack",
        sourceRefs: [],
      },
      shares: { base: 100, dilutionReserve: 2, economic: 102, basis: "diluted" },
      bridge: { nonOperatingAssets: 1000, debtAndClaims: 500, nonOperatingEquityAdjustment: 0, notes: [] },
      scenarios: {
        bear: { narrative: "Bear", probability: 0.25, triggers: [], invalidation: [], evidenceIds: [], drivers: { ...baseDrivers, terminalGrowth: 0.02 }, result: makeScenarioResult(140) },
        base: { narrative: "Base", probability: 0.5, triggers: [], invalidation: [], evidenceIds: [], drivers: baseDrivers, result: makeScenarioResult(175) },
        bull: { narrative: "Bull", probability: 0.25, triggers: [], invalidation: [], evidenceIds: [], drivers: { ...baseDrivers, terminalGrowth: 0.035 }, result: makeScenarioResult(210) },
      },
      range: { low: 140, base: 175, high: 210, expected: 175, price: 200, marginOfSafety: -0.143, downsideCoverage: 0.7, expectedUpside: -0.125, baseUpside: -0.125 },
      sensitivities: [],
      implied: null,
      limitations: [],
      gates: [{ key: "macro_yield_curve_inversion", status: "flag" as const, detail: "US Treasury curve inverted", value: -40, limit: 0 }],
      macroAnchors: {
        snapshotId: "snap_inv_1",
        asOf: "2026-11-12",
        regime: evalRes.regime,
        materialAnchorHash: pack.materialAnchorHash,
        riskFree10y: 0.0425,
        realRate10y: 0.0235,
        breakeven10y: 0.019,
        impliedErp: pack.discountAnchors.impliedErp,
        erpSource: "deterministic_macro" as const,
        igOasBps: 120,
        bbbOasBps: 160,
        hyOasBps: 470,
        longRunNominalGrowth: 0.044,
        terminalGrowthCeiling: 0.049,
        effectiveCostOfDebtAnchor: 0.0585,
        waccSpreadSignal: "widening" as const,
        curveSlope10y2yBps: -40,
        curveSlope10y3mBps: -70,
        yieldCurveStatus: "deeply_inverted",
        yieldCurveInverted: true,
        curveInversionDays: 12,
        yieldCurveSummaryZh: "美债收益率曲线深度倒挂",
        yieldCurveValuationImpactZh: "折现率与风险溢价抬升",
      },
      macroStressTests: [
        {
          id: "yield_curve_inversion_recession",
          labelEn: "Yield Curve Inversion Recession",
          labelZh: "收益率倒挂衰退传导",
          rfDeltaBps: -85,
          erpDeltaBps: 160,
          growthDeltaBps: -90,
          stressedWacc: 0.105,
          stressedPerShare: 152,
          changePercent: -13.1,
        },
      ],
    };

    const storedValuationPub = {
      schemaVersion: "valuation.v1",
      ticker: "ALPHA",
      cik: "0000000001",
      companyName: "Alpha Corp",
      currency: "USD",
      researchAsOf: "2026-11-12",
      financialPeriodEnd: "2026-09-30",
      generatedAt: "2026-11-12T12:00:00Z",
      methodVersion: "v15",
      calculatorVersion: realModel.calculatorVersion,
      baseInputFingerprint: "fp1",
      evidenceSetHash: "eh1",
      reportStatus: "ready",
      verdict: "supported",
      weightedScore: 78,
      confidence: "high",
      dimensions: [
        "businessQuality",
        "growthExecution",
        "valuationSafety",
        "mispricingCatalysts",
        "financialResilience",
      ].map((key) => ({
        key,
        score: 8,
        confidence: "high",
        rationale: "Solid",
        supportingEvidenceIds: [],
        counterEvidenceIds: [],
        gaps: [],
        nextCheck: "Next quarter",
      })),
      quote: { price: 200, currency: "USD", priceDate: "2026-11-12", source: "yahoo", sourceUrl: "", fetchedAt: "2026-11-12T12:00:00Z", usable: true, limitations: [] },
      model: realModel,
      facts: [],
      diagnostics: [],
      distributions: [],
      sections: { summary: "Alpha 现金流稳健但受周期折现率影响。", thesis: "核心论点", expectationsGap: "", catalysts: [], counterEvidence: [], nextChecks: [], modelNotes: "" },
      evidence: [],
      gaps: [],
      versionId: "ver_alpha_1",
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
            if (sql.includes("FROM valuation_current")) {
              return {
                version_id: "ver_alpha_1",
                latest_attempt_json: null,
                request_generation: 1,
                last_fingerprint: "fp1",
                updated_at: "2026-11-12T12:00:00Z",
              };
            }
            if (sql.includes("FROM valuation_versions")) {
              return {
                version_id: "ver_alpha_1",
                generated_at: "2026-11-12T12:00:00Z",
                research_as_of: "2026-11-12",
                report_status: "ready",
                payload_json: JSON.stringify(storedValuationPub),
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
    const snap = samplePortfolioSnapshot();
    const mockDash: PortfolioDashboardResponse = {
      schemaVersion: "user-portfolio-dashboard.v1",
      configured: true,
      retrievedAt: "2026-11-12T16:00:00Z",
      baseCurrency: "USD",
      fxNote: "",
      partialFailures: [],
      connections: [],
      accounts: [],
      snapshot: snap,
      recentOrders: [],
      transactions: [],
      transactionsTotalCount: 0,
      diagnosis: null,
      diagnosisHistory: [],
      marketContext: { macroRegime: evalRes.regime, macroAsOf: "2026-11-12", liquidityRegime: evalRes.liquidityRegime, yieldCurveInverted: true },
    };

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
    const companyJson = JSON.parse(await readCompany.execute({ ticker: "ALPHA", sections: ["valuation"] }));
    assert.equal(companyJson.valuation.asOf, "2026-11-12");
    assert.match(companyJson.valuation.summary, /Alpha 现金流稳健/);
    assert.equal(companyJson.valuation.discountRate.value, 0.095);
    assert.equal(companyJson.valuation.macroAnchors.yieldCurveInverted, true);
    assert.ok(companyJson.valuation.macroStressTests.some((s: { id: string }) => s.id === "yield_curve_inversion_recession"));
    assert.ok(companyJson.valuation.sanityGates.some((g: { key: string }) => g.key === "macro_yield_curve_inversion"));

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

    // 1. Notable signal fan-out
    const r1 = await dispatchMacroSignalEvents(
      { DB: mockDb, PORTFOLIO_OWNER_EMAIL: "owner@example.com" },
      { snapshotId: "snap_1", asOf: "2026-11-12", signals: [ycSignal], yieldCurveAnalysis: evalRes.yieldCurveAnalysis, valuationPack: pack, resolveStub: mockResolveStub },
    );
    assert.equal(r1.dispatched, 2);
    assert.equal(r1.triggered, 2);
    const dedup = buildMacroSignalDedupKeys(ycSignal, "2026-11-12");
    assert.equal(receivedEvents[0]?.event.kind, "macro_signal");
    assert.equal(receivedEvents[0]?.event.eventKey, dedup.eventKey);

    // 2. Normal telemetry sync with NO notable signals still dispatches macro_sync so custom macro guardrails run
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

    // 3. Legacy iOS compatibility adapter downgrades macro_signal -> report_link and macro_stage -> market_report(macro)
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

    const adapted = adaptUserAgentStateForLegacyClient(state);
    assert.equal(adapted.items[0]?.cards[0]?.kind, "report_link");
    assert.equal(adapted.items[0]?.bubbles.length, 3);
    assert.equal(adapted.briefings[0]?.target.kind, "market_report");
    if (adapted.briefings[0]?.target.kind === "market_report") {
      assert.equal(adapted.briefings[0].target.researchKind, "macro");
    }

    const adaptedSse = adaptUserAgentSseEventForLegacyClient({
      type: "card",
      operationId: "op1",
      card: delivered.card,
    });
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

    // 1. Primary (YC persisting) is on cooldown -> secondary (credit fresh) MUST be selected
    const ycDedup = buildMacroSignalDedupKeys(ycPersisting, asOf);
    const selectedSecondary = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditFresh, realFresh],
      asOf,
      isDelivered: (d) => d.asOfDeliveryKey === ycDedup.asOfDeliveryKey,
      isPersistOnCooldown: (d) => d.cooldownKey === ycDedup.cooldownKey,
    });
    assert.equal(selectedSecondary.length, 1);
    assert.equal(selectedSecondary[0]?.signal.signalId, creditFresh.signalId);

    // 2. Both top-2 signals are undelivered fresh transitions -> both delivered, 3rd signal stays capped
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

    // 3. Primary persisting on 72h cooldown, secondary persisting never delivered -> secondary delivered
    const creditPersisting = { ...creditBase, severity: "alert" as const, transition: "persisting" as const };
    const selectedPersistFallback = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditPersisting],
      asOf,
      isDelivered: () => false,
      isPersistOnCooldown: (d) => d.cooldownKey === ycDedup.cooldownKey,
    });
    assert.equal(selectedPersistFallback.length, 1);
    assert.equal(selectedPersistFallback[0]?.signal.signalId, creditPersisting.signalId);

    // 4. All top-2 already delivered -> returns empty array
    const creditDedup = buildMacroSignalDedupKeys(creditFresh, asOf);
    const deliveredKeys = new Set([ycDedup.asOfDeliveryKey, creditDedup.asOfDeliveryKey]);
    const selectedNone = selectPendingMacroSignalsForSync({
      signals: [ycPersisting, creditFresh, realFresh],
      asOf,
      isDelivered: (d) => deliveredKeys.has(d.asOfDeliveryKey),
      isPersistOnCooldown: () => false,
    });
    assert.deepEqual(selectedNone, []);

    // 5. Same-severity fresh secondary alert ranks ahead of persisting alert so it is not shadowed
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

    // 6. Legacy valuationPack missing curveSlope10y3mBps still trips macro_curve_10y_3m_below guardrail after hydration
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

    // 7. Legacy client adaptation rewrites macro_stage report_link cards and standalone briefings
    const adaptedState = adaptUserAgentStateForLegacyClient({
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
    });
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
