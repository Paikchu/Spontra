import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import { decideMacroCronSyncAction } from "./collect.ts";
import {
  YIELD_CURVE_INVERSION_RECESSION_SHOCK,
  buildMacroSnapshotHighlights,
  buildMacroValuationPack,
  computeDeterministicErpPct,
  computeMacroMaterialityDiff,
  computeMacroPointMetrics,
  evaluateMacroRegimeAndAnomalies,
  synthesizeDerivedMacroSeries,
} from "./compute.ts";
import type { MacroSeriesRow, MacroSnapshotSummary } from "./contract.ts";
import {
  MACRO_SIGNAL_MONITORS,
  evaluateMacroSignalMonitors,
  hydrateMacroSignalsFromSnapshot,
  selectNotableMacroSignals,
  toMacroSignalSummary,
  type MacroSignalMonitor,
} from "./monitors.ts";
import { parseNyFedPrimaryDealerPoints } from "./providers/nyfed.ts";
import { parseTreasuryCurveCsv } from "./providers/treasury-curve.ts";
import { parseTreasury10yAuctionRows } from "./providers/treasury-fiscal.ts";
import type { ProviderPoint } from "./providers/types.ts";
import { hydrateMacroValuationPack } from "./snapshot.ts";
import { summaryFacts } from "./observations.ts";
import {
  defaultMacroHarnessConfig,
  downsampleSeriesPoints,
  filterChangedMacroPoints,
  listMacroSeriesRows,
  readLatestMacroSnapshotRecord,
  readMacroHarnessConfig,
  readMacroSeriesPointsBatch,
} from "./store.ts";

function makeDates(count: number, startIso = "2026-10-01"): string[] {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
  );
}

function makeMonthlyDates(count: number, startYear = 2025, startMonth = 1): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const totalMonth = startMonth - 1 + i;
    const year = startYear + Math.floor(totalMonth / 12);
    const month = (totalMonth % 12) + 1;
    out.push(`${year}-${String(month).padStart(2, "0")}-01`);
  }
  return out;
}

function buildRowsFromPoints(pointsBySeriesId: Map<string, ProviderPoint[]>): MacroSeriesRow[] {
  const derived = synthesizeDerivedMacroSeries(pointsBySeriesId);
  for (const [k, v] of derived.entries()) {
    pointsBySeriesId.set(k, v);
  }
  return MACRO_SERIES_CATALOG.map((def) => {
    const pts = pointsBySeriesId.get(def.seriesId) ?? [];
    const m = computeMacroPointMetrics(pts);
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
      status: pts.length ? "ok" : "pending",
      lastError: null,
      updatedAt: "2026-12-12T00:00:00Z",
    };
  });
}

function assertObservationOnly(result: unknown) {
  assert.doesNotMatch(JSON.stringify(result),
    /whatItMeans|portfolioImpact|valuationImpact|portfolioStance|valuationChannels|预写|legacy commentary|去杠杆|建议仓位|避险|cash buffer|deleveraging risk/i);
}

function rateSignal(changeBps: number | null, realYield: number | null, harness = defaultMacroHarnessConfig(), previousSummary?: MacroSnapshotSummary) {
  const pts = new Map<string, ProviderPoint[]>();
  if (changeBps !== null) {
    pts.set("macro_us_ust_10y", [
      { date: "2026-10-01", value: 4.25 },
      { date: "2026-10-06", value: 4.25 + changeBps / 100 },
    ]);
  }
  if (realYield !== null) pts.set("macro_us_tips_10y_real", [{ date: "2026-10-06", value: realYield }]);
  const rows = buildRowsFromPoints(pts);
  const result = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: "2026-10-06", previousSummary });
  const signal = result.signals.find((s) => s.category === "real_rates");
  assert.ok(signal);
  return signal;
}

describe("10Y nominal yield moves and real yield levels", () => {
  it("treats a large reversal as a fresh event even within the same severity", () => {
    const prior = { signals: [rateSignal(45, 1.8)] } as MacroSnapshotSummary;
    assert.equal(rateSignal(-45, 1.8, undefined, prior).transition, "new");
    assert.equal(rateSignal(46, 1.8, undefined, prior).transition, "persisting");
  });

  it("preserves the signed move before display rounding, including sub-threshold changes and missing values", () => {
    for (const [change, shock] of [[-50.4, "down"], [-10, null], [0, null], [35.2, "up"], [null, null]] as const) {
      const signal = rateSignal(change, 2.4);
      assert.equal(signal.nominal10yChangeBps, change);
      assert.equal(signal.nominal10yShock, shock);
      assert.equal(toMacroSignalSummary(signal).nominal10yChangeBps, change);
      assert.equal(toMacroSignalSummary(signal).nominal10yShock, shock);
    }
  });

  it("retains the alert boundaries and signed observations without investment interpretations", () => {
    for (const direction of [-1, 1]) {
      assert.equal(rateSignal(direction * 34, 1.8).severity, "normal");
      assert.equal(rateSignal(direction * 35, 1.8).severity, "alert");
      assert.equal(rateSignal(direction * 49, 1.8).severity, "alert");
      assert.equal(rateSignal(direction * 50, 1.8).severity, "critical");
    }
    const down = rateSignal(-50, 1.8);
    assert.match(down.titleZh, /名义收益率.*下跌 50/);
    assert.match(down.titleEn, /nominal yield fell 50/i);
    assert.match(down.summaryZh, /-50bps/);
    assert.match(down.summaryEn, /-50bps/);
    assertObservationOnly(down);
    assertObservationOnly(toMacroSignalSummary(down));
    assert.equal(down.metrics[2]?.value, "-50bps");

    const up = rateSignal(50, 1.8);
    assert.match(up.titleZh, /名义收益率.*上涨 50/);
    assert.match(up.titleEn, /nominal yield rose 50/i);
    assert.match(up.summaryZh, /\+50bps/);
    assert.match(up.summaryEn, /\+50bps/);
    assertObservationOnly(up);
    assert.equal(up.metrics[2]?.value, "+50bps");
    assert.equal(down.signalId, up.signalId);
    assert.notEqual(down.invalidationConditionZh, up.invalidationConditionZh);
    assert.notEqual(down.invalidationConditionEn, up.invalidationConditionEn);
  });

  it("distinguishes a simultaneous high real yield from a nominal move and honors configured thresholds", () => {
    const harness = defaultMacroHarnessConfig();
    harness.anomalyTrigger.realRate10yThresholdPct = 2.4;
    harness.anomalyTrigger.ust10y5dChangeBpsThreshold = 45;
    for (const direction of [-1, 1]) {
      const both = rateSignal(direction * 45, 2.4, harness);
      assert.equal(both.severity, "alert");
      assert.equal(both.nominal10yShock, direction === -1 ? "down" : "up");
      assert.match(both.titleZh, /45.*实际利率.*2\.40%/);
      assert.match(both.titleEn, /45.*real yield.*2\.40%/i);
      assert.match(both.summaryZh, /实际利率.*2\.40%/);
      assert.match(both.summaryEn, /Real.*2\.40%/);
      assert.match(both.invalidationConditionZh!, /45.*2\.40%/);
      assert.match(both.invalidationConditionEn!, /45.*2\.40%/);
      assert.equal(rateSignal(direction * 44, 2.1, harness).severity, "normal");
      assert.equal(rateSignal(direction * 44, 2.4, harness).nominal10yShock, null);
    }
    const high = rateSignal(-10, 2.4, harness);
    assert.match(high.titleZh, /实际利率.*2\.40%/);
    assert.doesNotMatch(high.titleZh, /名义收益率/);
    assert.match(high.invalidationConditionZh!, /2\.40%/);
  });

  it("does not infer high real yields or a nominal shock from an unavailable series", () => {
    const nominalOnly = rateSignal(-40, null);
    assert.equal(nominalOnly.severity, "alert");
    assert.match(nominalOnly.titleZh, /下跌 40/);
    assert.doesNotMatch(nominalOnly.titleZh, /实际利率/);
    assert.doesNotMatch(nominalOnly.summaryZh, /高位/);
    assert.equal(nominalOnly.metrics[0]?.value, "—");
    const realOnly = rateSignal(null, 2.6);
    assert.equal(realOnly.severity, "critical");
    assert.match(realOnly.titleZh, /实际利率.*2\.60%/);
    assert.doesNotMatch(realOnly.titleZh, /名义收益率/);
    assert.doesNotMatch(realOnly.invalidationConditionZh!, /5 日/);
    assert.equal(rateSignal(null, 2).severity, "watch");
  });
});

describe("macro multi-signal monitor engine & yield curve inversion", () => {
  it("classifies a normal steep Treasury curve cleanly without false inversion alerts", async () => {
    const dates = makeDates(20);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 3.8 }))],
      ["macro_us_ust_6m", dates.map((d) => ({ date: d, value: 3.9 }))],
      ["macro_us_ust_1y", dates.map((d) => ({ date: d, value: 3.95 }))],
      ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.05 }))],
      ["macro_us_ust_5y", dates.map((d) => ({ date: d, value: 4.25 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.55 }))],
      ["macro_us_ust_20y", dates.map((d) => ({ date: d, value: 4.75 }))],
      ["macro_us_ust_30y", dates.map((d) => ({ date: d, value: 4.85 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 1.75 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 320 }))],
      ["macro_us_vix_proxy", dates.map((d) => ({ date: d, value: 15.5 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const res = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: dates.at(-1)! });

    assert.ok(res.yieldCurveAnalysis);
    assert.equal(res.yieldCurveAnalysis.status, "normal");
    assert.equal(res.yieldCurveAnalysis.isInverted, false);
    assert.equal(res.yieldCurveAnalysis.inversionDurationDays, 0);

    const ycSignal = res.signals.find((s) => s.category === "yield_curve");
    assert.ok(ycSignal);
    assert.equal(ycSignal.severity, "normal");
    assert.equal(selectNotableMacroSignals(res.signals).length, 0);

    const { pack } = await buildMacroValuationPack({
      snapshotId: "snap_normal",
      asOf: dates.at(-1)!,
      ledgerHash: "hash_normal",
      regime: res.regime,
      regimeConfidence: res.regimeConfidence,
      rows,
      harness,
      yieldCurveAnalysis: res.yieldCurveAnalysis,
      signals: res.signals,
    });
    assert.equal(pack.discountAnchors.yieldCurve.length, 8);
    assert.equal(pack.discountAnchors.curveSlope10y2yBps, 50);
    assert.equal(pack.discountAnchors.curveSlope10y3mBps, 75);
    assert.equal(pack.discountAnchors.curveSlope30y2yBps, 80);
    assert.equal(pack.discountAnchors.curveSlope2y3mBps, 25);
    assert.ok(pack.stressShocks.some((s) => s.id === "yield_curve_inversion_recession"));
    const probSum = pack.scenarioBridge.upside.probability + pack.scenarioBridge.base.probability + pack.scenarioBridge.downside.probability;
    assert.ok(Math.abs(probSum - 1.0) < 1e-6);
  });

  it("detects deep broad yield curve inversion, consecutive inverted days, ERP uplift, and anomaly triggers", async () => {
    const dates = makeDates(25);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.1 : 4.98 }))],
      ["macro_us_ust_2y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.2 : 4.72 }))],
      ["macro_us_ust_5y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.35 : 4.45 }))],
      ["macro_us_ust_10y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.5 : 4.3 }))],
      ["macro_us_ust_30y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.75 : 4.48 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 1.9 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 360 }))],
      ["macro_us_vix_proxy", dates.map((d) => ({ date: d, value: 18 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const res = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: dates.at(-1)! });

    assert.ok(res.yieldCurveAnalysis);
    assert.equal(res.yieldCurveAnalysis.status, "deeply_inverted");
    assert.equal(res.yieldCurveAnalysis.isInverted, true);
    assert.equal(res.yieldCurveAnalysis.inversionDurationDays, 15);
    assert.equal(res.yieldCurveAnalysis.inversionDepthBps, -68);
    assert.match(res.pillarScores.rates.headlineZh, /倒挂/);

    const ycSignal = res.signals.find((s) => s.category === "yield_curve");
    assert.ok(ycSignal);
    assert.equal(ycSignal.severity, "critical");
    assert.equal(ycSignal.active, true);
    assert.match(ycSignal.titleZh, /倒挂.*-68bps/);
    assert.match(ycSignal.summaryZh, /连续倒挂.*15/);
    assertObservationOnly(res);

    assert.ok(selectNotableMacroSignals(res.signals).some((s) => s.category === "yield_curve"));
    assert.ok(res.anomalies.some((a) => a.seriesId === "macro_us_curve_10y_2y" && a.severity === "trigger"));
    assert.ok(res.anomalies.some((a) => a.seriesId === "macro_us_curve_10y_3m" && a.severity === "trigger"));

    const erpNormal = computeDeterministicErpPct({
      hyOasBps: 360,
      realRate10yPct: 1.9,
      vixLevel: 18,
      curveSlope10y2yBps: 40,
      curveSlope10y3mBps: 55,
    });
    const erpInverted = computeDeterministicErpPct({
      hyOasBps: 360,
      realRate10yPct: 1.9,
      vixLevel: 18,
      curveSlope10y2yBps: -42,
      curveSlope10y3mBps: -68,
    });
    assert.ok(erpInverted > erpNormal + 0.35, `Expected inverted ERP (${erpInverted}) > normal ERP (${erpNormal})`);
  });

  it("detects bull-steepening un-inversion transition and triggers materiality gate on curve inversion flip", async () => {
    const dates = makeDates(20);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d, i) => ({ date: d, value: i < 18 ? 4.85 : 4.05 }))],
      ["macro_us_ust_2y", dates.map((d, i) => ({ date: d, value: i < 18 ? 4.65 : 3.95 }))],
      ["macro_us_ust_10y", dates.map((d, i) => ({ date: d, value: i < 18 ? 4.35 : 4.18 }))],
      ["macro_us_ust_30y", dates.map((d, i) => ({ date: d, value: i < 18 ? 4.5 : 4.4 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 380 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 1.7 }))],
      ["macro_us_vix_proxy", dates.map((d) => ({ date: d, value: 19 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();

    const prevSummary = {
      snapshotId: "prev",
      ledgerHash: "h0",
      materialAnchorHash: "m0",
      asOf: dates[17]!,
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      yieldCurveAnalysis: {
        status: "inverted_broad",
        isInverted: true,
        justInverted: false,
        justUninverted: false,
        inversionDepthBps: -50,
        inversionDurationDays: 18,
        curveDynamics: "bear_flattening",
        spreads: [],
        headlineZh: "",
        headlineEn: "",
      },
      anomalies: [],
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-18T00:00:00Z",
    } satisfies MacroSnapshotSummary;

    const res = evaluateMacroRegimeAndAnomalies(rows, pts, harness, {
      previousSummary: prevSummary,
      asOf: dates.at(-1)!,
    });

    assert.equal(res.yieldCurveAnalysis?.status, "bull_steepening_uninvert");
    assert.equal(res.yieldCurveAnalysis?.justUninverted, true);
    assert.equal(res.yieldCurveAnalysis?.curveDynamics, "bull_steepening");

    const ycSignal = res.signals.find((s) => s.category === "yield_curve");
    assert.equal(ycSignal?.transition, "uninverted");
    assert.equal(ycSignal?.severity, "alert");
    assert.ok(selectNotableMacroSignals(res.signals).some((s) => s.signalId === ycSignal?.signalId));

    const { pack: nextPack } = await buildMacroValuationPack({
      snapshotId: "snap_uninvert",
      asOf: dates.at(-1)!,
      ledgerHash: "h1",
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      rows,
      harness,
      yieldCurveAnalysis: res.yieldCurveAnalysis,
      signals: res.signals,
    });
    const legacyInvertedPack = {
      ...nextPack,
      discountAnchors: {
        ...nextPack.discountAnchors,
        curveSlope10y2yBps: -15,
        curveSlope10y3mBps: -25,
        yieldCurveAnalysis: undefined,
      },
    };
    const diff = computeMacroMaterialityDiff(legacyInvertedPack, nextPack, harness.materialityGate);
    assert.equal(diff.isMaterial, true);
    assert.equal(diff.curveInversionFlipped, true);
    assert.ok(diff.reasons.some((r) => r.includes("yield curve inversion state flipped")));
  });

  it("synthesizes Sahm Rule indicator and fires multi-macro monitors (Sahm, credit, real rates, liquidity) plus custom pluggable monitors", () => {
    const monthly = makeMonthlyDates(16);
    const unrateValues = [3.8, 3.8, 3.8, 3.8, 3.8, 3.8, 3.8, 3.8, 3.8, 3.9, 4.0, 4.1, 4.2, 4.4, 4.5, 4.6];
    const daily = makeDates(35);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_unemployment_rate", monthly.map((d, i) => ({ date: d, value: unrateValues[i]! }))],
      ["macro_us_real_gdp_qoq", [{ date: "2026-09-01", value: 0.9 }]],
      ["macro_us_ust_2y", daily.map((d) => ({ date: d, value: 4.2 }))],
      ["macro_us_ust_10y", daily.map((d) => ({ date: d, value: 4.5 }))],
      ["macro_us_tips_10y_real", daily.map((d) => ({ date: d, value: 2.45 }))],
      ["macro_us_hy_oas", daily.map((d, i) => ({ date: d, value: i < 30 ? 390 : 535 }))],
      ["macro_policy_fed_assets", daily.map((d, i) => ({ date: d, value: i < 5 ? 7.2 : 7.0 }))],
      ["macro_liq_tga_balance", daily.map((d) => ({ date: d, value: 750 }))],
      ["macro_liq_on_rrp", daily.map((d) => ({ date: d, value: 250 }))],
      ["macro_policy_sofr", daily.map((d) => ({ date: d, value: 4.54 }))],
      ["macro_liq_iorb", daily.map((d) => ({ date: d, value: 4.4 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const sahmSeries = pts.get("macro_us_sahm_indicator");
    assert.ok(sahmSeries && sahmSeries.length > 0);
    assert.ok(sahmSeries.at(-1)!.value >= 0.5, `Expected Sahm >= 0.5, got ${sahmSeries.at(-1)!.value}`);

    const customMonitor: MacroSignalMonitor = {
      monitorKey: "custom_commodity_shock",
      category: "inflation",
      pillar: "fx_commodities",
      evaluate: (ctx) => ({
        signalId: "sig_custom_test",
        monitorKey: "custom_commodity_shock",
        category: "inflation",
        pillar: "fx_commodities",
        severity: "alert",
        active: true,
        transition: "new",
        asOf: ctx.asOf,
        titleZh: "自定义能源价格冲击监测",
        titleEn: "Custom Energy Shock",
        summaryZh: "测试可扩展插件监控",
        summaryEn: "Custom pluggable monitor test",
        metrics: [],
        relatedSeriesIds: [],
      }),
    };

    const byId = new Map(rows.map((r) => [r.seriesId, r]));
    const { signals } = evaluateMacroSignalMonitors(
      {
        asOf: daily.at(-1)!,
        rows,
        byId,
        pointsBySeriesId: pts,
        harness: defaultMacroHarnessConfig(),
      },
      [...MACRO_SIGNAL_MONITORS, customMonitor],
    );

    assert.ok(signals.some((s) => s.monitorKey === "labor_growth_inflection" && s.severity === "critical"));
    assert.ok(signals.some((s) => s.monitorKey === "credit_spread_stress" && s.severity === "critical"));
    assert.ok(signals.some((s) => s.monitorKey === "real_rate_pressure" && s.severity === "alert"));
    assert.ok(signals.some((s) => s.monitorKey === "usd_liquidity_plumbing" && s.severity === "critical"));
    assert.ok(signals.some((s) => s.monitorKey === "custom_commodity_shock"));
  });

  it("handles empty inputs gracefully without throwing", () => {
    const emptyPts = new Map<string, ProviderPoint[]>();
    const derived = synthesizeDerivedMacroSeries(emptyPts);
    assert.equal(derived.size, 0);

    const evaluated = evaluateMacroSignalMonitors({
      asOf: "2026-12-12",
      rows: [],
      byId: new Map(),
      pointsBySeriesId: emptyPts,
      harness: defaultMacroHarnessConfig(),
    });
    assert.equal(evaluated.yieldCurveAnalysis, null);
    assert.deepEqual(evaluated.signals, []);
  });

  it("parses US Treasury CSV safely without turning blank cells into 0% yields (preventing false deep inversions)", () => {
    const csv = [
      "\uFEFFDate,1 Mo,3 Mo,6 Mo,1 Yr,2 Yr,5 Yr,10 Yr,20 Yr,30 Yr",
      "4/1/2026,4.25,4.30,4.28,4.15,4.10,4.20,,4.65,4.72",
      "04/02/2026,4.24,4.31,N/A,4.16,4.12,4.22,4.45,4.66,4.74",
      "04/03/2026,4.23,4.29,4.27,4.14,4.08,4.18,4.42,.,4.70",
    ].join("\n");

    const buckets = new Map<string, ProviderPoint[]>([
      ["3m", []],
      ["6m", []],
      ["1y", []],
      ["2y", []],
      ["5y", []],
      ["10y", []],
      ["20y", []],
      ["30y", []],
    ]);
    const ok = parseTreasuryCurveCsv(csv, buckets);
    assert.equal(ok, true);
    assert.equal(buckets.get("10y")?.length, 2);
    assert.equal(buckets.get("10y")?.some((p) => p.value === 0), false);
    assert.equal(buckets.get("6m")?.length, 2);
    assert.equal(buckets.get("20y")?.length, 2);
    assert.equal(buckets.get("1y")?.[0]?.date, "2026-04-01");
    assert.equal(buckets.get("1y")?.[0]?.value, 4.15);
  });

  it("expires un-inversion alert after >10 positive trading days and avoids repeating transition='uninverted' on day 2", () => {
    const dates = makeDates(35);
    const ptsExpired = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.9 : 3.9 }))],
      ["macro_us_ust_2y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.7 : 4.0 }))],
      ["macro_us_ust_10y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.35 : 4.4 }))],
      ["macro_us_ust_30y", dates.map((d, i) => ({ date: d, value: i < 10 ? 4.55 : 4.65 }))],
    ]);
    const rowsExpired = buildRowsFromPoints(ptsExpired);
    const harness = defaultMacroHarnessConfig();
    const resExpired = evaluateMacroRegimeAndAnomalies(rowsExpired, ptsExpired, harness, { asOf: dates.at(-1)! });
    assert.equal(resExpired.yieldCurveAnalysis?.status, "normal");
    assert.equal(resExpired.yieldCurveAnalysis?.justUninverted, false);
    assert.equal(selectNotableMacroSignals(resExpired.signals).length, 0);

    const datesDay2 = makeDates(15);
    const ptsDay2 = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", datesDay2.map((d, i) => ({ date: d, value: i < 13 ? 4.85 : 4.05 }))],
      ["macro_us_ust_2y", datesDay2.map((d, i) => ({ date: d, value: i < 13 ? 4.65 : 3.95 }))],
      ["macro_us_ust_10y", datesDay2.map((d, i) => ({ date: d, value: i < 13 ? 4.35 : 4.2 }))],
      ["macro_us_ust_30y", datesDay2.map((d, i) => ({ date: d, value: i < 13 ? 4.5 : 4.45 }))],
    ]);
    const rowsDay2 = buildRowsFromPoints(ptsDay2);
    const prevUninvertSummary = {
      snapshotId: "prev_u",
      ledgerHash: "hu",
      materialAnchorHash: "mu",
      asOf: datesDay2[13]!,
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      yieldCurveAnalysis: {
        status: "bull_steepening_uninvert",
        isInverted: false,
        justInverted: false,
        justUninverted: true,
        inversionDepthBps: null,
        inversionDurationDays: 0,
        curveDynamics: "bull_steepening",
        spreads: [],
        headlineZh: "",
        headlineEn: "",
      },
      signals: [
        {
          signalId: "sig_yield_curve_inversion",
          monitorKey: "yield_curve_inversion",
          category: "yield_curve",
          pillar: "rates",
          severity: "alert",
          active: true,
          transition: "uninverted",
          asOf: datesDay2[13]!,
          titleZh: "",
          titleEn: "",
          summaryZh: "",
          summaryEn: "",
          metrics: [],
          relatedSeriesIds: [],
        },
      ],
      anomalies: [],
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-14T00:00:00Z",
    } satisfies MacroSnapshotSummary;

    const resDay2 = evaluateMacroRegimeAndAnomalies(rowsDay2, ptsDay2, harness, {
      previousSummary: prevUninvertSummary,
      asOf: datesDay2.at(-1)!,
    });
    assert.equal(resDay2.yieldCurveAnalysis?.status, "bull_steepening_uninvert");
    assert.equal(resDay2.yieldCurveAnalysis?.justUninverted, false);
    const ycDay2 = resDay2.signals.find((s) => s.category === "yield_curve");
    assert.equal(ycDay2?.transition, "persisting");
    assert.equal(selectNotableMacroSignals(resDay2.signals).length, 0);
  });

  it("hydrates legacy frozen snapshots lacking yieldCurveAnalysis & signals from valuationPack anchors", async () => {
    const dates = makeDates(6);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 4.95 }))],
      ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.65 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.25 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 470 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 2.35 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const { pack } = await buildMacroValuationPack({
      snapshotId: "snap_old",
      asOf: "2026-10-06",
      ledgerHash: "h_old",
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      rows,
      harness,
    });
    const legacyPack = {
      ...pack,
      discountAnchors: { ...pack.discountAnchors, yieldCurveAnalysis: undefined },
      activeSignals: undefined,
    };

    const hydrated = hydrateMacroSignalsFromSnapshot({
      asOf: "2026-10-06",
      summary: null,
      valuationPack: legacyPack,
    });
    assert.equal(hydrated.yieldCurveAnalysis?.isInverted, true);
    assert.match(hydrated.yieldCurveAnalysis!.headlineZh, /倒挂/);
    assertObservationOnly(hydrated);
    assert.ok(hydrated.signals.some((s) => s.category === "yield_curve" && s.severity === "critical"));
    assert.ok(hydrated.signals.some((s) => s.category === "credit_stress" && s.severity === "alert"));
    assert.ok(hydrated.signals.some((s) => s.category === "real_rates" && s.severity === "alert"));
  });

  it("detects fresh partial yield curve inversion and curve-inversion flips", async () => {
    const dates = makeDates(10);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 4.1 }))],
      ["macro_us_ust_2y", dates.map((d, i) => ({ date: d, value: i < 9 ? 4.15 : 4.4 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.3 }))],
      ["macro_us_ust_30y", dates.map((d) => ({ date: d, value: 4.6 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 330 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 1.75 }))],
      ["macro_us_vix_proxy", dates.map((d) => ({ date: d, value: 16 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const prevNormalSummary = {
      snapshotId: "prev_norm",
      ledgerHash: "hn",
      materialAnchorHash: "mn",
      asOf: dates[8]!,
      regime: "goldilocks",
      regimeConfidence: 0.72,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      yieldCurveAnalysis: {
        status: "normal",
        isInverted: false,
        justInverted: false,
        justUninverted: false,
        inversionDepthBps: null,
        inversionDurationDays: 0,
        curveDynamics: "stable",
        spreads: [],
        headlineZh: "",
        headlineEn: "",
      },
      anomalies: [],
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-09T00:00:00Z",
    } satisfies MacroSnapshotSummary;

    const evalRes = evaluateMacroRegimeAndAnomalies(rows, pts, harness, {
      previousSummary: prevNormalSummary,
      asOf: dates.at(-1)!,
    });
    const ycSignal = evalRes.signals.find((s) => s.category === "yield_curve");
    assert.equal(evalRes.yieldCurveAnalysis?.status, "inverted_partial");
    assert.equal(ycSignal?.severity, "alert");
    assert.equal(ycSignal?.transition, "new");

    const triggerPillars = new Set(evalRes.anomalies.filter((a) => a.severity === "trigger").map((a) => a.pillar));
    assert.equal(triggerPillars.size, 1);

    const { pack } = await buildMacroValuationPack({
      snapshotId: "snap_partial",
      asOf: dates.at(-1)!,
      ledgerHash: "hp",
      regime: evalRes.regime,
      regimeConfidence: evalRes.regimeConfidence,
      rows,
      harness,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      signals: evalRes.signals,
    });
    const prevNormalPack = {
      ...pack,
      discountAnchors: {
        ...pack.discountAnchors,
        curveSlope10y2yBps: 15,
        curveSlope10y3mBps: 20,
        yieldCurveAnalysis: prevNormalSummary.yieldCurveAnalysis,
      },
    };
    const flipDiff = computeMacroMaterialityDiff(prevNormalPack, pack, harness.materialityGate);
    assert.equal(flipDiff.curveInversionFlipped, true);
  });

  it("hydrates legacy D1 valuationPack rows via hydrateMacroValuationPack and merges macro_yield_curve_signal in readMacroHarnessConfig", async () => {
    const dates = makeDates(8);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 4.95 }))],
      ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.65 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.25 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 465 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const { pack } = await buildMacroValuationPack({
      snapshotId: "snap_legacy_d1_pack",
      asOf: "2026-10-08",
      ledgerHash: "h_leg_pack",
      regime: "neutral_transition",
      regimeConfidence: 0.66,
      rows,
      harness,
    });

    const legacyStoredPack = {
      ...pack,
      discountAnchors: { ...pack.discountAnchors, yieldCurveAnalysis: undefined },
      stressShocks: pack.stressShocks.filter((s) => s.id !== YIELD_CURVE_INVERSION_RECESSION_SHOCK.id),
      activeSignals: undefined,
    };
    const legacyStoredSummary = {
      snapshotId: "snap_legacy_d1_pack",
      ledgerHash: "h_leg_pack",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: "2026-10-08",
      regime: "neutral_transition",
      regimeConfidence: 0.66,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      anomalies: [],
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-08T00:00:00Z",
    };

    const legacyHarnessJson = JSON.stringify({
      materialityGate: {
        enabled: true,
        riskFree10yBps: 50,
        impliedErpBps: 50,
        hyOasBps: 100,
        longRunNominalGrowthBps: 40,
        curveSlopeBps: 35,
        invalidateOnRegimeFlip: true,
        invalidateClaimIds: ["macro_valuation_discount_anchor", "macro_rates_curve"],
      },
    });

    const mockDb = {
      async batch() {
        return [];
      },
      prepare(sql: string) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM macro_snapshots")) {
              return {
                snapshot_id: "snap_legacy_d1_pack",
                ledger_hash: "h_leg_pack",
                material_anchor_hash: pack.materialAnchorHash,
                as_of: "2026-10-08",
                regime: "neutral_transition",
                regime_confidence: 0.66,
                valuation_pack_json: JSON.stringify(legacyStoredPack),
                summary_json: JSON.stringify(legacyStoredSummary),
                r2_key: "macro/snapshots/snap_legacy_d1_pack.json",
                stage_report_id: null,
                stage_version: null,
                stage_r2_key: null,
                created_at: "2026-10-08T00:00:00Z",
              };
            }
            if (sql.includes("FROM macro_harness_config")) {
              return { config_json: legacyHarnessJson };
            }
            return null;
          },
        };
      },
    } as unknown as D1Database;

    const latestSnapshot = await readLatestMacroSnapshotRecord(mockDb);
    assert.ok(latestSnapshot);
    const hydratedPack = hydrateMacroValuationPack({
      pack: latestSnapshot.valuationPack,
      summary: latestSnapshot.summary,
      asOf: latestSnapshot.asOf,
    });
    assert.equal(hydratedPack.discountAnchors.yieldCurveAnalysis?.isInverted, true);
    assert.ok((hydratedPack.activeSignals?.length ?? 0) >= 2);
    assert.ok(hydratedPack.activeSignals?.some((s) => s.category === "yield_curve"));
    assert.ok(hydratedPack.activeSignals?.some((s) => s.category === "credit_stress"));
    assert.equal(
      hydratedPack.stressShocks.filter((s) => s.id === YIELD_CURVE_INVERSION_RECESSION_SHOCK.id).length,
      1,
    );

    const hydratedConfig = await readMacroHarnessConfig(mockDb);
    assert.equal(hydratedConfig.materialityGate.invalidateOnCurveInversionFlip, true);
    assert.ok(hydratedConfig.materialityGate.invalidateClaimIds.includes("macro_yield_curve_signal"));
    assert.ok(hydratedConfig.materialityGate.invalidateClaimIds.includes("macro_rates_curve"));

    const modernDb = {
      prepare() {
        return {
          bind() { return this; },
          async first() {
            return {
              config_json: JSON.stringify({
                materialityGate: {
                  invalidateOnCurveInversionFlip: false,
                  invalidateClaimIds: ["macro_rates_curve"],
                },
              }),
            };
          },
        };
      },
    } as unknown as D1Database;
    const modernConfig = await readMacroHarnessConfig(modernDb);
    assert.equal(modernConfig.materialityGate.invalidateOnCurveInversionFlip, false);
    assert.deepEqual(modernConfig.materialityGate.invalidateClaimIds, ["macro_rates_curve"]);
  });

  it("derives missing 10Y-3M / 30Y-2Y / 2Y-3M slopes from legacy yieldCurve tenors and prioritizes fresh alerts in selectNotableMacroSignals", async () => {
    const dates = makeDates(8);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 5.30 }))],
      ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.50 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.60 }))],
      ["macro_us_ust_30y", dates.map((d) => ({ date: d, value: 4.70 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const { pack } = await buildMacroValuationPack({
      snapshotId: "snap_legacy_3m_only",
      asOf: "2026-10-08",
      ledgerHash: "h_leg_3m",
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      rows,
      harness,
    });

    const legacy3mPack = {
      ...pack,
      discountAnchors: {
        ...pack.discountAnchors,
        curveSlope10y2yBps: 10,
        curveSlope10y3mBps: null,
        curveSlope30y2yBps: undefined,
        curveSlope2y3mBps: undefined,
        yieldCurveAnalysis: undefined,
      },
      stressShocks: pack.stressShocks.filter((s) => s.id !== YIELD_CURVE_INVERSION_RECESSION_SHOCK.id),
      activeSignals: undefined,
    };
    const legacySummary: MacroSnapshotSummary = {
      snapshotId: "snap_legacy_3m_only",
      ledgerHash: "h_leg_3m",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: "2026-10-08",
      regime: "neutral_transition",
      regimeConfidence: 0.65,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      anomalies: [],
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-08T00:00:00Z",
    };

    const mockDb = {
      prepare() {
        return {
          bind() { return this; },
          async first() {
            return {
              snapshot_id: "snap_legacy_3m_only",
              ledger_hash: "h_leg_3m",
              material_anchor_hash: pack.materialAnchorHash,
              as_of: "2026-10-08",
              regime: "neutral_transition",
              regime_confidence: 0.65,
              valuation_pack_json: JSON.stringify(legacy3mPack),
              summary_json: JSON.stringify(legacySummary),
              r2_key: "macro/snapshots/snap_legacy_3m_only.json",
              stage_report_id: null,
              stage_version: null,
              stage_r2_key: null,
              created_at: "2026-10-08T00:00:00Z",
            };
          },
        };
      },
    } as unknown as D1Database;

    const latestSnapshot = await readLatestMacroSnapshotRecord(mockDb);
    assert.ok(latestSnapshot);
    const hydratedPack = hydrateMacroValuationPack({
      pack: latestSnapshot.valuationPack,
      summary: latestSnapshot.summary,
      asOf: latestSnapshot.asOf,
    });
    assert.equal(hydratedPack.discountAnchors.curveSlope10y3mBps, -70);
    assert.equal(hydratedPack.discountAnchors.curveSlope30y2yBps, 20);
    assert.equal(hydratedPack.discountAnchors.curveSlope2y3mBps, -80);
    assert.equal(hydratedPack.discountAnchors.yieldCurveAnalysis?.isInverted, true);
    assert.equal(hydratedPack.discountAnchors.yieldCurveAnalysis?.status, "deeply_inverted");
    assert.ok(hydratedPack.stressShocks.some((s) => s.id === YIELD_CURVE_INVERSION_RECESSION_SHOCK.id));

    const evalRes = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: "2026-10-08" });
    const baseSig = evalRes.signals[0]!;
    const persistingCrit1 = { ...baseSig, signalId: "sig_a", category: "yield_curve" as const, severity: "critical" as const, transition: "persisting" as const };
    const persistingCrit2 = { ...baseSig, signalId: "sig_b", category: "credit_stress" as const, severity: "critical" as const, transition: "persisting" as const };
    const freshAlert = { ...baseSig, signalId: "sig_c", category: "growth_labor" as const, severity: "alert" as const, transition: "new" as const };
    const notable = selectNotableMacroSignals([persistingCrit1, persistingCrit2, freshAlert]);
    assert.equal(notable[0]?.signalId, "sig_c");
  });

  it("downsampleSeriesPoints preserves first, last, and local min/max extremes within maxPoints", () => {
    const short = [
      { date: "2026-10-01", value: 10 },
      { date: "2026-10-02", value: -20 },
      { date: "2026-10-03", value: 15 },
    ];
    assert.deepEqual(downsampleSeriesPoints(short, 96), short);

    const raw = Array.from({ length: 300 }, (_, i) => ({
      date: new Date(Date.parse("2026-01-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10),
      value: i === 120 ? -55 : i === 210 ? 92 : 10 + Math.sin(i / 10),
    }));
    const sampled = downsampleSeriesPoints(raw, 60);
    assert.ok(sampled.length <= 60);
    assert.equal(sampled[0]!.date, raw[0]!.date);
    assert.equal(sampled[sampled.length - 1]!.date, raw[raw.length - 1]!.date);
    assert.ok(sampled.some(pt => pt.date === raw[120]!.date && pt.value === -55));
    assert.ok(sampled.some(pt => pt.date === raw[210]!.date && pt.value === 92));
  });

  it("readMacroSeriesPointsBatch auto-widens monthly/quarterly series to 3y on short ranges and excludes future dates", async () => {
    const storedPoints: Array<{ series_id: string; obs_date: string; value: number }> = [
      { series_id: "macro_us_curve_10y_2y", obs_date: "2025-05-01", value: 25 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2026-09-15", value: -15 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2026-10-10", value: -35 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2099-01-01", value: 999 },
      { series_id: "macro_us_real_gdp_qoq", obs_date: "2025-04-01", value: 2.1 },
      { series_id: "macro_us_real_gdp_qoq", obs_date: "2026-04-01", value: 1.8 },
    ];

    const nowMs = Date.parse("2026-10-15T12:00:00Z");
    const mockDb = {
      async batch() {
        return [];
      },
      prepare(sql: string) {
        let binds: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            binds = args;
            return this;
          },
          async run() {
            return { success: true };
          },
          async all<T>() {
            if (sql.includes("WHERE obs_date >= ? AND obs_date <= ?")) {
              const cutoff = String(binds[0]);
              const today = String(binds[1]);
              const rows = storedPoints
                .filter(p => p.obs_date >= cutoff && p.obs_date <= today)
                .sort((a, b) => a.series_id.localeCompare(b.series_id) || a.obs_date.localeCompare(b.obs_date))
                .map(p => ({ series_id: p.series_id, date: p.obs_date, value: p.value }));
              return { results: rows as unknown as T[] };
            }
            if (sql.includes("WHERE series_id IN (")) {
              const today = String(binds[binds.length - 1]);
              const cutoff = String(binds[binds.length - 2]);
              const allowedIds = new Set(binds.slice(0, -2).map(String));
              const rows = storedPoints
                .filter(p => allowedIds.has(p.series_id) && p.obs_date >= cutoff && p.obs_date <= today)
                .sort((a, b) => a.series_id.localeCompare(b.series_id) || a.obs_date.localeCompare(b.obs_date))
                .map(p => ({ series_id: p.series_id, date: p.obs_date, value: p.value }));
              return { results: rows as unknown as T[] };
            }
            return { results: [] as T[] };
          },
        };
      },
    } as unknown as D1Database;

    const batch = await readMacroSeriesPointsBatch(mockDb, "3m", 96, nowMs);
    assert.equal(batch.range, "3m");
    assert.equal(batch.effectiveRangeBySeries.macro_us_curve_10y_2y, "3m");
    assert.equal(batch.effectiveRangeBySeries.macro_us_real_gdp_qoq, "3y");

    const curvePts = batch.pointsBySeries.macro_us_curve_10y_2y ?? [];
    assert.equal(curvePts.length, 2);
    assert.deepEqual(curvePts.map(p => p.date), ["2026-09-15", "2026-10-10"]);

    const gdpPts = batch.pointsBySeries.macro_us_real_gdp_qoq ?? [];
    assert.equal(gdpPts.length, 2);
    assert.deepEqual(gdpPts.map(p => p.date), ["2025-04-01", "2026-04-01"]);
  });

  it("parses NY Fed Primary Dealer Treasury repo rows safely (skipping redacted '*') and routes fixed catalog series", () => {
    const parsed = parseNyFedPrimaryDealerPoints(
      [
        { asofdate: "2026-11-18", value: "3133239" },
        { asofdate: "2026-11-25", value: "*" },
        { asofdate: "2026-12-02", value: "3169341" },
        { asofdate: "2099-01-01", value: "9999999" },
      ],
      "2026-12-13",
    );
    assert.deepEqual(parsed, [
      { date: "2026-11-18", value: 3133.239 },
      { date: "2026-12-02", value: 3169.341 },
    ]);

    const pdRepo = MACRO_SERIES_CATALOG.find(s => s.seriesId === "macro_pos_ofr_pd_repo");
    const scoos = MACRO_SERIES_CATALOG.find(s => s.seriesId === "macro_pos_ofr_scoos_tightening");
    const wti = MACRO_SERIES_CATALOG.find(s => s.seriesId === "macro_cmd_wti_oil");
    assert.equal(pdRepo?.provider, "nyfed");
    assert.equal(pdRepo?.sourceSeriesCode, "PDSORA-UTSETTOT");
    assert.equal(scoos?.sourceSeriesCode, "SCOOS-NET_HF_CREDITTERMS");
    assert.equal(wti?.provider, "fred");
    assert.equal(wti?.providerRef, "DCOILWTICO");
  });

  it("parses Treasury 10Y nominal auctions and derives G3 liquidity & sovereign spreads", () => {
    const parsedAuctions = parseTreasury10yAuctionRows(
      [
        { issue_date: "2026-07-31", inflation_index_security: "Yes", bid_to_cover_ratio: "2.30", indirect_bidder_accepted: "13593850000", comp_accepted: "20863290000" },
        { issue_date: "2026-08-17", inflation_index_security: "No", bid_to_cover_ratio: "2.53", indirect_bidder_accepted: "32087936000", comp_accepted: "41821613600" },
      ],
      "2026-12-14",
    );
    assert.deepEqual(parsedAuctions.btcPoints, [{ date: "2026-08-17", value: 2.53 }]);
    assert.deepEqual(parsedAuctions.indirectPctPoints, [{ date: "2026-08-17", value: 76.73 }]);

    const sampleDates = makeDates(8, "2026-10-21");
    const weeklyDates = Array.from({ length: 8 }, (_, idx) => {
      const d = new Date(Date.parse("2026-10-21T00:00:00Z") + idx * 7 * 86_400_000);
      return d.toISOString().slice(0, 10);
    });
    const pts = new Map<string, ProviderPoint[]>();
    for (const def of MACRO_SERIES_CATALOG) {
      if (def.isDerived) continue;
      if (def.seriesId === "macro_policy_fed_assets") pts.set(def.seriesId, [{ date: "2026-12-09", value: 6.74 }]);
      else if (def.seriesId === "macro_liq_ecb_assets") pts.set(def.seriesId, [{ date: "2026-12-04", value: 5.89 }]);
      else if (def.seriesId === "macro_fx_eurusd") pts.set(def.seriesId, [{ date: "2026-12-04", value: 1.08 }]);
      else if (def.seriesId === "macro_liq_boj_assets") pts.set(def.seriesId, [{ date: "2026-11-01", value: 627.0 }]);
      else if (def.seriesId === "macro_fx_usdjpy") pts.set(def.seriesId, [{ date: "2026-12-09", value: 150.0 }]);
      else if (def.seriesId === "macro_us_ust_10y") pts.set(def.seriesId, [{ date: "2026-11-15", value: 4.8 }, { date: "2026-12-01", value: 4.8 }]);
      else if (def.seriesId === "macro_rates_jp_10y") pts.set(def.seriesId, [{ date: "2026-11-15", value: 2.75 }]);
      else if (def.seriesId === "macro_rates_de_10y") pts.set(def.seriesId, [{ date: "2026-11-15", value: 3.4 }]);
      else if (def.seriesId === "macro_liq_stablecoin_mcap") pts.set(def.seriesId, weeklyDates.map((date, idx) => ({ date, value: 180 + idx })));
      else if (def.seriesId === "macro_us_unemployment_rate") pts.set(def.seriesId, sampleDates.map((date, idx) => ({ date, value: 3.9 + idx * 0.05 })));
      else pts.set(def.seriesId, [{ date: "2026-12-01", value: 4.0 }]);
    }

    const derived = synthesizeDerivedMacroSeries(pts);
    assert.equal(MACRO_SERIES_CATALOG.length, 98);
    assert.equal(derived.size, 14);
    assert.equal(derived.get("macro_liq_g3_cb_assets_usd")?.[0]?.value, 17.281);
    assert.equal(derived.get("macro_rates_us_jp_10y_spread")?.[0]?.value, 205);
    assert.equal(derived.get("macro_rates_us_de_10y_spread")?.[0]?.value, 140);
  });

  it("filters only changed or new macro points within the 780-point retention window", () => {
    const pts: ProviderPoint[] = [
      { date: "2026-12-01", value: 4.1 },
      { date: "2026-12-02", value: 4.2 },
      { date: "2026-12-03", value: 4.35 },
      { date: "2026-12-04", value: 4.4 },
    ];
    assert.deepEqual(filterChangedMacroPoints(pts, undefined, 3), pts.slice(-3));

    const existing = new Map<string, number>([
      ["2026-12-01", 4.1],
      ["2026-12-02", 4.2],
      ["2026-12-03", 4.3],
    ]);
    assert.deepEqual(filterChangedMacroPoints(pts, existing, 780), [
      { date: "2026-12-03", value: 4.35 },
      { date: "2026-12-04", value: 4.4 },
    ]);
  });

  it("enforces cron refresh scheduling, lock/backoff guards, and pending-series backfill", () => {
    const baseMs = Date.parse("2026-12-14T12:00:00Z");
    const makeRun = (overrides: Partial<{ status: string; startedAt: string; completedAt: string | null }>) => ({
      runId: "r1",
      triggerType: "cron",
      status: "completed",
      seriesSynced: 98,
      pointsUpserted: 120,
      anomalies: [],
      snapshotId: "snap1",
      scheduledReportId: null,
      error: null,
      startedAt: "2026-12-14T11:30:00Z",
      completedAt: "2026-12-14T11:31:00Z",
      ...overrides,
    });

    assert.deepEqual(
      decideMacroCronSyncAction({ enabled: false, telemetrySyncIntervalMinutes: 360, recentRuns: [], hasPendingEnabledSeries: true, nowMs: baseMs }),
      { action: "skip", reason: "disabled" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({
        enabled: true,
        telemetrySyncIntervalMinutes: 360,
        recentRuns: [makeRun({ status: "running", startedAt: "2026-12-14T11:55:00Z", completedAt: null })],
        hasPendingEnabledSeries: false,
        nowMs: baseMs,
      }),
      { action: "skip", reason: "already_running" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({
        enabled: true,
        telemetrySyncIntervalMinutes: 360,
        recentRuns: [makeRun({ status: "failed", startedAt: "2026-12-14T11:50:00Z", completedAt: "2026-12-14T11:51:00Z" })],
        hasPendingEnabledSeries: true,
        nowMs: baseMs,
      }),
      { action: "skip", reason: "retry_backoff" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({ enabled: true, telemetrySyncIntervalMinutes: 360, recentRuns: [], hasPendingEnabledSeries: true, nowMs: baseMs }),
      { action: "run", reason: "initial_sync" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({
        enabled: true,
        telemetrySyncIntervalMinutes: 360,
        recentRuns: [makeRun({ completedAt: "2026-12-14T11:30:00Z" })],
        hasPendingEnabledSeries: false,
        nowMs: baseMs,
      }),
      { action: "skip", reason: "interval_not_elapsed" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({
        enabled: true,
        telemetrySyncIntervalMinutes: 360,
        recentRuns: [makeRun({ completedAt: "2026-12-14T11:30:00Z" })],
        hasPendingEnabledSeries: true,
        nowMs: baseMs,
      }),
      { action: "run", reason: "pending_series_backfill" },
    );
    assert.deepEqual(
      decideMacroCronSyncAction({
        enabled: true,
        telemetrySyncIntervalMinutes: 360,
        recentRuns: [makeRun({ completedAt: "2026-12-14T05:59:00Z" })],
        hasPendingEnabledSeries: false,
        nowMs: baseMs,
      }),
      { action: "run", reason: "interval_elapsed" },
    );
  });
});

describe("VIX observations and historic macro records", () => {
  const asOf = "2026-10-06";
  function evaluate(vix: number | null, ratio: number | null, ratioThreshold = 1.02, vixThreshold = 28) {
    const points = new Map<string, ProviderPoint[]>();
    if (vix !== null) points.set("macro_us_vix_proxy", [{ date: asOf, value: vix }]);
    if (ratio !== null) points.set("macro_pos_vix_term_ratio", [{ date: asOf, value: ratio }]);
    const rows = buildRowsFromPoints(points);
    const config = defaultMacroHarnessConfig();
    config.anomalyTrigger.vixTermRatioThreshold = ratioThreshold;
    config.anomalyTrigger.vixThreshold = vixThreshold;
    const result = evaluateMacroRegimeAndAnomalies(rows, points, config, { asOf });
    return { ...result, signal: result.signals.find(s => s.category === "volatility_positioning") };
  }

  it("alerts on VIX levels independently of backwardation and never invents a missing level", () => {
    assert.equal(evaluate(null, null, 0.95, 15).signal, undefined);
    assert.deepEqual(evaluate(null, null, 0.95, 15).anomalies, []);
    for (const [level, severity] of [[21.99, "normal"], [22, "alert"], [28, "critical"]] as const) {
      for (const ratio of [null, 0.95, 0, -1, NaN]) {
        const { signal } = evaluate(level, ratio);
        assert.equal(signal?.severity, severity);
        assert.doesNotMatch(JSON.stringify(signal), /倒挂|backwardation|contango|去杠杆/i);
        assert.equal(signal?.metrics[1]?.value, ratio === 0.95 ? "0.95" : "—");
      }
    }
    assert.equal(evaluate(20, null, 1.02, 20).signal?.severity, "critical");
  });

  it("uses a strict ratio > 1 for backwardation and preserves the measured precision around all thresholds", () => {
    for (const [ratio, severity] of [
      [0.9599, "normal"], [0.96, "watch"], [0.9999, "watch"], [1, "watch"],
      [1.0001, "watch"], [1.0199, "watch"], [1.02, "alert"], [1.0599, "alert"], [1.06, "critical"],
    ] as const) {
      const { signal, pillarScores } = evaluate(null, ratio);
      assert.ok(signal);
      assert.equal(signal.severity, severity);
      assert.equal(signal.titleZh.includes("倒挂"), ratio > 1);
      assert.equal(signal.titleEn.includes("Backwardation"), ratio > 1);
      assert.equal(signal.metrics[1]?.value, String(ratio));
      for (const label of [signal.titleZh, signal.titleEn, signal.summaryZh, signal.summaryEn, pillarScores.positioning.headlineZh]) {
        assert.ok(label.includes(String(ratio)));
      }
      assertObservationOnly(signal);
    }
  });

  it("keeps a low configured threshold actionable without mislabeling the ratio or synthesizing VIX", () => {
    for (const ratio of [0.95, 0.99, 1]) {
      const result = evaluate(null, ratio, 0.95, 15);
      assert.equal(result.signal?.severity, ratio < 0.99 ? "alert" : "critical");
      assert.equal(result.anomalies.length, 1);
      assert.equal(result.anomalies[0]!.seriesId, "macro_pos_vix_term_ratio");
      assert.match(result.anomalies[0]!.reason, /0\.95/);
      assert.doesNotMatch(JSON.stringify(result), /倒挂|inverted|backwardation/i);
    }
  });

  it("keeps a custom Treasury warning separate from the sign of the spread", () => {
    const config = defaultMacroHarnessConfig();
    config.anomalyTrigger.curve10y2yInversionBpsThreshold = 10;
    for (const value of [5, 0, -0.1]) {
      const points = new Map([["macro_us_curve_10y_2y", [{ date: asOf, value }]]]);
      const result = evaluateMacroRegimeAndAnomalies(buildRowsFromPoints(points), points, config, { asOf });
      assert.equal(result.yieldCurveAnalysis?.isInverted, value < 0);
      assert.equal(result.signals[0]?.severity, "alert");
      assert.equal(result.signals[0]?.titleZh.includes("倒挂"), value < 0);
      assert.equal(result.signals[0]?.summaryZh.includes("倒挂"), value < 0);
      assert.ok(result.anomalies.some(a => a.seriesId === "macro_us_curve_10y_2y"));
    }
  });

  it("preserves saved alert state but rebuilds stale curve, signal, scenario and anomaly text on every read path", async () => {
    const points = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_10y", [{ date: asOf, value: 4.2 }]],
      ["macro_us_ust_2y", [{ date: asOf, value: 4.7 }]],
      ["macro_us_vix_proxy", [{ date: asOf, value: 29 }]],
      ["macro_pos_vix_term_ratio", [{ date: asOf, value: 0.9999 }]],
      ["macro_us_hy_oas", [{ date: asOf, value: 530 }]],
      ["macro_liq_sofr_iorb_spread", [{ date: asOf, value: 14 }]],
      ["macro_us_core_pce_yoy", [{ date: asOf, value: 3.8 }]],
      ["macro_us_real_gdp_qoq", [{ date: asOf, value: 0.25 }]],
    ]);
    const rows = buildRowsFromPoints(points);
    const harness = defaultMacroHarnessConfig();
    const result = evaluateMacroRegimeAndAnomalies(rows, points, harness, { asOf });
    assert.equal(result.signals.length, 7);
    assertObservationOnly(result);
    const { pack } = await buildMacroValuationPack({
      snapshotId: "old", asOf, ledgerHash: "abc", rows, harness, ...result,
    });
    const packedAlert = hydrateMacroValuationPack({ pack }).activeSignals?.find(s => s.category === "volatility_positioning");
    assert.match(packedAlert!.titleZh, /0\.9999/);
    assert.doesNotMatch(packedAlert!.titleZh, /倒挂/);
    const legacy = { whatItMeansZh: "预写", portfolioStance: "defensive", valuationImpactEn: "legacy commentary" };
    const curve = { ...result.yieldCurveAnalysis!, ...legacy, headlineZh: "预写" };
    const summary: MacroSnapshotSummary = {
      ...result, snapshotId: pack.snapshotId, asOf, createdAt: asOf, ledgerHash: "abc", materialAnchorHash: pack.materialAnchorHash,
      yieldCurveAnalysis: curve, stageReportId: null, stageVersion: null, highlights: buildMacroSnapshotHighlights(rows),
      anomalies: result.anomalies.map(a => ({ ...a, reason: "legacy commentary" })),
      signals: result.signals.map(s => ({
        ...s, ...legacy, titleZh: "预写", summaryEn: "legacy commentary", transition: "persisting",
        metrics: s.metrics.map(m => m.seriesId === "macro_pos_vix_term_ratio" ? { ...m, value: "1.00" } : m),
      })),
    };
    const oldPack = {
      ...pack,
      activeSignals: pack.activeSignals!.map(s => ({ ...s, metrics: undefined, ...legacy, titleZh: "预写" })),
      discountAnchors: { ...pack.discountAnchors, yieldCurveAnalysis: curve },
      scenarioBridge: { ...pack.scenarioBridge, downside: { ...pack.scenarioBridge.downside, summaryZh: "预写" } },
      stressShocks: pack.stressShocks.map(s => ({ ...s, labelZh: "预写" })),
    };
    const db = { prepare: () => ({ first: async () => ({
      summary_json: JSON.stringify(summary), valuation_pack_json: JSON.stringify(oldPack), as_of: asOf,
    }) }) } as unknown as D1Database;
    const record = await readLatestMacroSnapshotRecord(db);
    assert.ok(record);
    const hydrated = hydrateMacroSignalsFromSnapshot({ asOf, summary, valuationPack: oldPack });
    for (const output of [record, hydrated, hydrateMacroValuationPack({ pack: oldPack }), hydrateMacroValuationPack({ pack: oldPack, summary })]) {
      assertObservationOnly(output);
    }
    for (const signals of [hydrated.signals, record.summary.signals!, record.valuationPack.activeSignals!]) {
      const vol = signals.find(s => s.category === "volatility_positioning")!;
      assert.equal(vol.transition, "persisting");
      assert.equal(vol.severity, "critical");
      assert.match(vol.titleZh, /0\.9999/);
      assert.doesNotMatch(vol.titleZh, /倒挂/);
    }
    assert.equal(summary.signals![0]?.titleZh, "预写");
  });

  it("keeps macro series catalog titles neutral and refreshes legacy titles on read", async () => {
    const banned = /降息定价|套息|垃圾债|回笼总额|离岸流动性|Carry Barometer|Liquidity Drain|Tail Risk Index|Offshore Liquidity|Growth Ratio|\(CTA\)|尾部偏度/;
    for (const def of MACRO_SERIES_CATALOG) {
      assert.doesNotMatch(def.titleZh, banned, `Series ${def.seriesId} titleZh`);
      assert.doesNotMatch(def.titleEn, banned, `Series ${def.seriesId} titleEn`);
    }

    const legacyDb = {
      prepare: () => ({
        all: async () => ({
          results: [
            {
              series_id: "macro_liq_tga_rrp_drain",
              pillar: "liquidity",
              tier: "derived",
              title_en: "TGA + ON RRP Liquidity Drain",
              title_zh: "财政部 TGA + ON RRP 流动性回笼总额",
              unit: "USD Bn",
              frequency: "daily",
              source_name: "Derived (Treasury / NY Fed)",
              source_series_code: "DERIVED_TGA_RRP_DRAIN",
              source_url: "https://fiscaldata.treasury.gov/datasets/daily-treasury-statement/operating-cash-balance",
              is_derived: 1,
              enabled: 1,
              latest_date: "2026-12-30",
              latest_value: 500,
              prev_value: 495,
              delta_abs: 5,
              delta_pct: 1.01,
              z_score_3y: 0.2,
              pct_rank_3y: 55,
              status: "ok",
              last_error: null,
              updated_at: "2026-12-30T00:00:00Z",
            },
          ],
        }),
      }),
    } as unknown as D1Database;

    const [row] = await listMacroSeriesRows(legacyDb);
    assert.equal(row?.titleZh, "财政部 TGA + ON RRP 余额合计");
    assert.equal(row?.titleEn, "TGA + ON RRP Combined Balance");

    const refreshed = summaryFacts({
      snapshotId: "snap_legacy_titles",
      ledgerHash: "h1",
      materialAnchorHash: "m1",
      asOf: "2026-12-30",
      regime: "neutral_transition",
      regimeConfidence: 0.5,
      pillarScores: {} as MacroSnapshotSummary["pillarScores"],
      yieldCurveAnalysis: null,
      signals: [],
      anomalies: [],
      highlights: [
        {
          seriesId: "macro_us_curve_2y_3m",
          titleEn: "2Y-3M Front-End Policy Slope",
          titleZh: "2Y-3M 短端政策降息定价利差",
          latestValue: 12,
          unit: "bps",
          latestDate: "2026-12-30",
          deltaAbs: 1,
          zScore3y: 0.1,
          pillar: "rates",
        },
      ],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-12-30T00:00:00Z",
    });
    assert.equal(refreshed.highlights[0]?.titleZh, "2Y-3M 美债期限利差");
    assert.equal(refreshed.highlights[0]?.titleEn, "2Y-3M Treasury Curve Slope");
  });
});

