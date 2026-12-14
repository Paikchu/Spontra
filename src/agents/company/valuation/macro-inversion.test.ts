import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./index.ts";
import {
  MACRO_SERIES_CATALOG,
  buildMacroValuationPack,
  computeMacroPointMetrics,
  defaultMacroHarnessConfig,
  evaluateMacroRegimeAndAnomalies,
  synthesizeDerivedMacroSeries,
  type MacroSeriesRow,
} from "../../market/macro/index.ts";

describe("company/valuation yield curve inversion & macro signal integration", () => {
  it("populates valuation macroAnchors inversion fields, macro_yield_curve_inversion sanity gate flag, and inversion recession stress test", async () => {
    const { calculateValuation } = await import("./runtime/calculator.ts");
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
      snapshotId: "snap_inv_val",
      asOf: "2026-11-12",
      ledgerHash: "h_inv_val",
      regime: evalRes.regime,
      regimeConfidence: evalRes.regimeConfidence,
      rows,
      harness,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      signals: evalRes.signals,
    });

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

    const result = calculateValuation({
      modelType: "fcff",
      currency: "USD",
      discountRate: {
        value: 0.095,
        basis: "wacc",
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
      shares: { base: 100, dilutionReserve: 2, basis: "diluted" },
      bridge: { nonOperatingAssets: 1000, debtAndClaims: 500, nonOperatingEquityAdjustment: 0, notes: [] },
      scenarios: {
        bear: {
          narrative: "Bear",
          probability: 0.25,
          triggers: [],
          invalidation: [],
          evidenceIds: [],
          drivers: {
            ...baseDrivers,
            path: { ...baseDrivers.path, revenueGrowth: [0.05, 0.04, 0.04, 0.04, 0.04] },
            terminalGrowth: 0.02,
          },
        },
        base: {
          narrative: "Base",
          probability: 0.5,
          triggers: [],
          invalidation: [],
          evidenceIds: [],
          drivers: baseDrivers,
        },
        bull: {
          narrative: "Bull",
          probability: 0.25,
          triggers: [],
          invalidation: [],
          evidenceIds: [],
          drivers: {
            ...baseDrivers,
            path: { ...baseDrivers.path, revenueGrowth: [0.16, 0.14, 0.12, 0.1, 0.09] },
            terminalGrowth: 0.035,
          },
        },
      },
      price: 250,
      context: {
        riskFree: 0.0425,
        macroPack: pack,
      },
    });

    assert.equal(result.macroAnchors?.yieldCurveInverted, true);
    assert.equal(result.macroAnchors?.curveSlope10y2yBps, -40);
    assert.equal(result.macroAnchors?.curveSlope10y3mBps, -70);
    assert.ok(result.macroAnchors?.activeMacroSignals?.length);
    assert.ok(result.gates?.some((g) => g.key === "macro_yield_curve_inversion" && g.status === "flag"));
    const invStress = result.macroStressTests?.find((s) => s.id === "yield_curve_inversion_recession");
    assert.ok(invStress, "Expected yield_curve_inversion_recession stress test on valuation model");
    assert.ok(invStress.changePercent < 0, `Expected inversion recession shock to lower fair value, got ${invStress.changePercent}`);
  });
});
