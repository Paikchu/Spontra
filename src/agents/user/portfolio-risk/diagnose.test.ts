import assert from "node:assert/strict";
import test from "node:test";
import type { PortfolioMarketContext, PortfolioRiskSnapshot } from "./contract.ts";
import {
  AiConsentRequiredError,
  PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT,
  buildPortfolioDiagnosisPayload,
  generatePortfolioAiDiagnosis,
} from "./diagnose.ts";

test("portfolio diagnosis prompt uses measured macro readings rather than pre-classified regimes", () => {
  assert.doesNotMatch(PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT, /宏观体制|流动性体制|活跃宏观预警信号/);
  assert.match(PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT, /macroReadings/);
  assert.match(PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT, /宏观与流动性观测指标/);
  assert.match(PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT, /关联与不确定性/);
});

test("buildPortfolioDiagnosisPayload omits macroRegime and liquidityRegime while keeping objective observations", () => {
  const snapshot: PortfolioRiskSnapshot = {
    schemaVersion: "user-portfolio-risk.v1",
    snapshotId: "snap-1",
    userId: "user-1",
    asOf: "2026-12-31T00:00:00Z",
    baseCurrency: "USD",
    status: "ready",
    positions: [
      {
        positionId: "pos-1",
        accountId: "acc-1",
        accountName: "Brokerage",
        brokerageName: "Test",
        ticker: "AAPL",
        displaySymbol: "AAPL",
        description: "Apple Inc.",
        assetType: "equity",
        cashEquivalent: false,
        quantity: 10,
        price: 200,
        costBasis: 150,
        currency: "USD",
        fxRateToBase: 1,
        marketValue: 2000,
        estimatedBaseMarketValue: 2000,
        unrealizedPnl: 500,
        unrealizedPnlPct: 33.3,
        weightPct: 100,
        sector: "Technology",
        beta: 1.1,
        optionDetails: null,
        researchLink: null,
      },
    ],
    exposure: {
      netEquity: 2000,
      grossExposure: 2000,
      netExposure: 2000,
      longExposure: 2000,
      shortExposure: 0,
      cashTotal: 0,
      cashWeightPct: 0,
      optionPremiumValue: 0,
      optionNotional: 0,
      top1WeightPct: 100,
      top5WeightPct: 100,
      hhi: 10000,
      sectorWeights: { Technology: 100 },
      assetClassWeights: { equity: 100 },
      currencyWeights: { USD: 100 },
      factorExposures: { portfolio_beta: 1.1 },
      underlyingExposures: [],
    },
    margin: null,
    stressTests: [],
    fxFallbackCurrencies: [],
  };

  const marketContext: PortfolioMarketContext = {
    macroRegime: "stagflation",
    macroAsOf: "2026-12-30",
    liquidityRegime: "deleveraging_stress",
    macroReadings: [
      { seriesId: "macro_us_real_gdp_qoq", titleZh: "美国实际 GDP 环比折年率", value: 1.8, unit: "%", asOf: "2026-09-30" },
    ],
    yieldCurveStatus: "inverted_partial",
    yieldCurveInverted: true,
    curveSlope10y2yBps: -25,
    curveSlope10y3mBps: 10,
    curveInversionDays: 12,
    yieldCurveHeadlineZh: "美债收益率曲线倒挂（10Y-2Y -25bps）",
    activeMacroSignals: [
      {
        signalId: "sig-1",
        category: "yield_curve",
        severity: "alert",
        transition: "persisting",
        titleZh: "美债收益率曲线倒挂（10Y-2Y -25bps）",
        summaryZh: "10Y-2Y -25bps",
      },
    ],
    macroStressTests: [
      {
        scenarioId: "yield_curve_inversion_recession",
        label: "权益 −20% / 债券 +6%（美债曲线当前倒挂）",
        estimatedDrawdownPct: -20,
        estimatedPnl: -400,
        marginUtilizationAfterShock: null,
      },
    ],
  };

  const payload = buildPortfolioDiagnosisPayload(snapshot, marketContext);
  assert.equal("macroRegime" in payload.marketContext, false);
  assert.equal("liquidityRegime" in payload.marketContext, false);
  assert.deepEqual(payload.marketContext, {
    macroAsOf: "2026-12-30",
    macroReadings: marketContext.macroReadings,
    yieldCurveStatus: "inverted_partial",
    yieldCurveInverted: true,
    curveSlope10y2yBps: -25,
    curveSlope10y3mBps: 10,
    curveInversionDays: 12,
    yieldCurveHeadlineZh: "美债收益率曲线倒挂（10Y-2Y -25bps）",
    activeMacroSignals: marketContext.activeMacroSignals,
    macroStressTests: marketContext.macroStressTests,
  });
});

test("generatePortfolioAiDiagnosis fails closed when userId lacks active AI consent", async () => {
  let fetchCalled = false;
  await assert.rejects(
    () =>
      generatePortfolioAiDiagnosis({
        env: {} as Parameters<typeof generatePortfolioAiDiagnosis>[0]["env"],
        userId: "usr_no_consent",
        snapshot: {
          schemaVersion: "user-portfolio-risk.v1",
          snapshotId: "snap-2",
          userId: "usr_no_consent",
          asOf: "2027-01-02T00:00:00Z",
          baseCurrency: "USD",
          status: "ready",
          positions: [],
          exposure: {
            netEquity: 1000,
            grossExposure: 1000,
            netExposure: 1000,
            longExposure: 1000,
            shortExposure: 0,
            cashTotal: 0,
            cashWeightPct: 0,
            optionPremiumValue: 0,
            optionNotional: 0,
            top1WeightPct: 0,
            top5WeightPct: 0,
            hhi: 0,
            sectorWeights: {},
            assetClassWeights: {},
            currencyWeights: {},
            factorExposures: {},
            underlyingExposures: [],
          },
          margin: null,
          stressTests: [],
          fxFallbackCurrencies: [],
        },
        marketContext: {
          macroAsOf: "2027-01-02",
          macroRegime: null,
          liquidityRegime: null,
        },
        fetcher: async () => {
          fetchCalled = true;
          throw new Error("should not call fetch");
        },
      }),
    AiConsentRequiredError,
  );
  assert.equal(fetchCalled, false);
});
