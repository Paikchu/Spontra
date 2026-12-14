import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MACRO_SERIES_CATALOG } from "./catalog.ts";
import { decideMacroCronSyncAction, evaluateMacroResearchScheduleDecision } from "./collect.ts";
import {
  YIELD_CURVE_INVERSION_RECESSION_SHOCK,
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
  type MacroSignalMonitor,
} from "./monitors.ts";
import { parseNyFedPrimaryDealerPoints } from "./providers/nyfed.ts";
import { parseTreasuryCurveCsv } from "./providers/treasury-curve.ts";
import { parseTreasury10yAuctionRows } from "./providers/treasury-fiscal.ts";
import type { ProviderPoint } from "./providers/types.ts";
import { readLatestMacroValuationPack, type MacroFrozenLedger } from "./snapshot.ts";
import { compileMacroStage } from "./stage/compile.ts";
import { defaultMacroStageSpec } from "./stage/policy.ts";
import {
  defaultMacroHarnessConfig,
  downsampleSeriesPoints,
  filterChangedMacroPoints,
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

    // Derived spreads & 8-tenor par curve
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
    // First 10 days normal, last 15 days deeply inverted (10Y-2Y = -42bps, 10Y-3M = -68bps)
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
    assert.ok(ycSignal.whatItMeansZh.length > 20);
    assert.ok(ycSignal.portfolioImpactZh.length > 20);
    assert.ok(ycSignal.valuationImpactZh.length > 20);

    assert.ok(selectNotableMacroSignals(res.signals).some((s) => s.category === "yield_curve"));
    assert.ok(res.anomalies.some((a) => a.seriesId === "macro_us_curve_10y_2y" && a.severity === "trigger"));
    assert.ok(res.anomalies.some((a) => a.seriesId === "macro_us_curve_10y_3m" && a.severity === "trigger"));

    // ERP uplift check when curve is inverted vs positive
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
    // Inverted for days 0..17, then sharp bull steepening on day 18..19 (2Y drops faster than 10Y, flipping slope > 0)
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
        whatItMeansZh: "",
        whatItMeansEn: "",
        portfolioImpactZh: "",
        portfolioImpactEn: "",
        valuationImpactZh: "",
        valuationImpactEn: "",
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

    // Materiality diff detects flip even from a legacy pack without yieldCurveAnalysis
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
    // Unemployment steady at 3.8% then climbs to 4.4% -> 3m avg rises >= 0.5pp above trailing 12m min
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
        whatItMeansZh: "验证新宏观监控器可以零改动接入。",
        whatItMeansEn: "Verifies pluggable architecture.",
        portfolioImpactZh: "控制能源敏感行业敞口。",
        portfolioImpactEn: "Watch energy-sensitive positions.",
        valuationImpactZh: "压制高耗能行业利润率。",
        valuationImpactEn: "Compresses energy-intensive margins.",
        invalidationConditionZh: "油价回落。",
        invalidationConditionEn: "Oil cools.",
        metrics: [],
        relatedSeriesIds: [],
        valuationChannels: ["earnings_cyclicality"],
        portfolioStance: "cautious",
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

  it("compiles macro stage cleanly and auto-enriches legacy snapshots missing precomputed signals", async () => {
    const dates = makeDates(10);
    const pts = new Map<string, ProviderPoint[]>([
      ["macro_us_ust_3m", dates.map((d) => ({ date: d, value: 4.9 }))],
      ["macro_us_ust_2y", dates.map((d) => ({ date: d, value: 4.65 }))],
      ["macro_us_ust_10y", dates.map((d) => ({ date: d, value: 4.35 }))],
      ["macro_us_ust_30y", dates.map((d) => ({ date: d, value: 4.5 }))],
      ["macro_us_hy_oas", dates.map((d) => ({ date: d, value: 350 }))],
      ["macro_us_tips_10y_real", dates.map((d) => ({ date: d, value: 1.8 }))],
    ]);
    const rows = buildRowsFromPoints(pts);
    const harness = defaultMacroHarnessConfig();
    const evaluated = evaluateMacroRegimeAndAnomalies(rows, pts, harness, { asOf: dates.at(-1)! });
    const { pack, materialityDiff } = await buildMacroValuationPack({
      snapshotId: "snap_legacy",
      asOf: dates.at(-1)!,
      ledgerHash: "h_legacy",
      regime: evaluated.regime,
      regimeConfidence: evaluated.regimeConfidence,
      rows,
      harness,
    });

    // Simulate legacy ledger without summary.signals / summary.yieldCurveAnalysis AND legacy spec without macro_signals block
    const legacyLedger: MacroFrozenLedger = {
      snapshotId: "snap_legacy",
      ledgerHash: "h_legacy",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: dates.at(-1)!,
      summary: {
        snapshotId: "snap_legacy",
        ledgerHash: "h_legacy",
        materialAnchorHash: pack.materialAnchorHash,
        asOf: dates.at(-1)!,
        regime: evaluated.regime,
        regimeConfidence: evaluated.regimeConfidence,
        liquidityRegime: evaluated.liquidityRegime,
        liquiditySummary: evaluated.liquiditySummary,
        pillarScores: evaluated.pillarScores,
        anomalies: evaluated.anomalies,
        highlights: [],
        stageReportId: null,
        stageVersion: null,
        createdAt: "2026-10-10T00:00:00Z",
      },
      valuationPack: pack,
      materialityDiff,
      series: rows,
      recentPoints: Object.fromEntries(pts.entries()),
    };

    const legacySpec = defaultMacroStageSpec("snap_legacy");
    legacySpec.tabs[0]!.blocks = legacySpec.tabs[0]!.blocks.filter((b) => b.type !== "macro_signals");

    const compiled = compileMacroStage({
      lang: "zh",
      mode: "telemetry_only",
      ledger: legacyLedger,
      spec: legacySpec,
    });

    assert.equal(compiled.yieldCurveAnalysis?.isInverted, true);
    assert.ok((compiled.signals?.length ?? 0) > 0);
    assert.equal(compiled.tabs[0]?.blocks[0]?.type, "macro_signals");
    const ycBlock = compiled.tabs[0]?.blocks.find((b) => b.type === "yield_curve");
    assert.ok(ycBlock && ycBlock.type === "yield_curve");
    assert.equal(ycBlock.yieldCurveAnalysis?.isInverted, true);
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
    // 4/1/2026 had a blank 10 Yr cell: MUST NOT produce a 0.00% point
    assert.equal(buckets.get("10y")?.length, 2);
    assert.equal(buckets.get("10y")?.some((p) => p.value === 0), false);
    assert.equal(buckets.get("6m")?.length, 2); // N/A skipped
    assert.equal(buckets.get("20y")?.length, 2); // '.' skipped
    assert.equal(buckets.get("1y")?.[0]?.date, "2026-04-01"); // M/D/YYYY normalized
    assert.equal(buckets.get("1y")?.[0]?.value, 4.15);
  });

  it("expires un-inversion alert after >10 positive trading days and avoids repeating transition='uninverted' on day 2", () => {
    const dates = makeDates(35);
    // Days 0..9 inverted, days 10..34 positive (+40bps) -> 25 positive observations after inversion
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

    // Day 2 of un-inversion (previous snapshot was already bull_steepening_uninvert) -> transition must be 'persisting', not 'uninverted'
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
        whatItMeansZh: "",
        whatItMeansEn: "",
        portfolioImpactZh: "",
        portfolioImpactEn: "",
        valuationImpactZh: "",
        valuationImpactEn: "",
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
          whatItMeansZh: "",
          whatItMeansEn: "",
          portfolioImpactZh: "",
          portfolioImpactEn: "",
          valuationImpactZh: "",
          valuationImpactEn: "",
          invalidationConditionZh: "",
          invalidationConditionEn: "",
          metrics: [],
          relatedSeriesIds: [],
          valuationChannels: [],
          portfolioStance: "cautious",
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
    // Should NOT re-trigger proactive alert on day 2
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
    // Strip new fields to simulate pre-upgrade D1 snapshot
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
    assert.ok(hydrated.yieldCurveAnalysis?.whatItMeansZh.length);
    assert.ok(hydrated.signals.some((s) => s.category === "yield_curve" && s.severity === "critical"));
    assert.ok(hydrated.signals.some((s) => s.category === "credit_stress" && s.severity === "alert"));
    assert.ok(hydrated.signals.some((s) => s.category === "real_rates" && s.severity === "alert"));
  });

  it("schedules macro research on fresh partial yield curve inversion and curve-inversion flips without re-firing on persisting day 2", async () => {
    const dates = makeDates(10);
    // Partial inversion: 10Y-2Y = -10bps, 10Y-3M = +20bps (only 1 pillar triggered: rates)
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
        whatItMeansZh: "",
        whatItMeansEn: "",
        portfolioImpactZh: "",
        portfolioImpactEn: "",
        valuationImpactZh: "",
        valuationImpactEn: "",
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

    const { pack, materialityDiff } = await buildMacroValuationPack({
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

    const summary: MacroSnapshotSummary = {
      snapshotId: "snap_partial",
      ledgerHash: "hp",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: dates.at(-1)!,
      regime: evalRes.regime,
      regimeConfidence: evalRes.regimeConfidence,
      pillarScores: evalRes.pillarScores,
      yieldCurveAnalysis: evalRes.yieldCurveAnalysis,
      signals: evalRes.signals,
      anomalies: evalRes.anomalies,
      highlights: [],
      stageReportId: null,
      stageVersion: null,
      createdAt: "2026-10-10T00:00:00Z",
    };

    const nowMs = Date.parse("2026-10-10T12:00:00Z");
    const published130hAgo = new Date(nowMs - 130 * 3_600_000).toISOString(); // past 120h cooldown, before 168h cadence

    // 1. Fresh partial inversion (alert + new) schedules immediately even with 1 trigger pillar
    const dFresh = evaluateMacroResearchScheduleDecision({
      snapshot: { summary, materialityDiff: { ...materialityDiff, curveInversionFlipped: false, isMaterial: false } },
      harness,
      latestReportPublishedAt: published130hAgo,
      lastScheduledCompletedAt: null,
      nowMs,
    });
    assert.equal(dFresh.shouldSchedule, true);
    assert.match(dFresh.reason ?? "", /Partial US Treasury Curve Inversion/);

    // 2. Curve inversion flip schedules via materialityGate.invalidateOnCurveInversionFlip even if anomalyTrigger is off
    //    AND realistic summary.signals are still present (must report flip reason, not disabled anomaly trigger)
    const dFlip = evaluateMacroResearchScheduleDecision({
      snapshot: { summary, materialityDiff: flipDiff },
      harness: { ...harness, anomalyTrigger: { ...harness.anomalyTrigger, enabled: false } },
      latestReportPublishedAt: published130hAgo,
      lastScheduledCompletedAt: null,
      nowMs,
    });
    assert.equal(dFlip.shouldSchedule, true);
    assert.match(dFlip.reason ?? "", /Yield curve inversion state flipped/);

    // 3. Persisting partial inversion (no flip, before weekly cadence) does NOT re-trigger
    const persistingSummary: MacroSnapshotSummary = {
      ...summary,
      signals: evalRes.signals.map((s) => (s.category === "yield_curve" ? { ...s, transition: "persisting" } : s)),
    };
    const dPersisting = evaluateMacroResearchScheduleDecision({
      snapshot: { summary: persistingSummary, materialityDiff: { ...materialityDiff, curveInversionFlipped: false, isMaterial: false } },
      harness,
      latestReportPublishedAt: published130hAgo,
      lastScheduledCompletedAt: null,
      nowMs,
    });
    assert.equal(dPersisting.shouldSchedule, false);

    // 4. Cooldown still prevents scheduling when a report was published < researchCooldownHours ago
    const published24hAgo = new Date(nowMs - 24 * 3_600_000).toISOString();
    const dCooldown = evaluateMacroResearchScheduleDecision({
      snapshot: { summary, materialityDiff: flipDiff },
      harness,
      latestReportPublishedAt: published24hAgo,
      lastScheduledCompletedAt: null,
      nowMs,
    });
    assert.equal(dCooldown.shouldSchedule, false);
  });

  it("hydrates legacy D1 valuationPack rows in readLatestMacroValuationPack and merges macro_yield_curve_signal in readMacroHarnessConfig", async () => {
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

    // Simulate pre-upgrade D1 snapshot row lacking yieldCurveAnalysis, activeSignals, and inversion stress shock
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

    const hydratedPack = await readLatestMacroValuationPack(mockDb);
    assert.ok(hydratedPack);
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

    // Modern config where admin explicitly turned off curve flip and removed the claim id is preserved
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

    // Simulate pre-upgrade row where 10Y-2Y is positive (+10bps), curveSlope10y3mBps/30y2y/2y3m are null/missing,
    // yet yieldCurve tenors contain 3m=5.30% & 10y=4.60% (deep 10Y-3M inversion of -70bps)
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

    const hydratedPack = await readLatestMacroValuationPack(mockDb);
    assert.ok(hydratedPack);
    assert.equal(hydratedPack.discountAnchors.curveSlope10y3mBps, -70);
    assert.equal(hydratedPack.discountAnchors.curveSlope30y2yBps, 20);
    assert.equal(hydratedPack.discountAnchors.curveSlope2y3mBps, -80);
    assert.equal(hydratedPack.discountAnchors.yieldCurveAnalysis?.isInverted, true);
    assert.equal(hydratedPack.discountAnchors.yieldCurveAnalysis?.status, "deeply_inverted");
    assert.ok(hydratedPack.stressShocks.some((s) => s.id === YIELD_CURVE_INVERSION_RECESSION_SHOCK.id));

    // Legacy R2 ledger compiled via compileMacroStage also gets hydrated stressShocks & yieldCurveAnalysis
    const legacyLedger: MacroFrozenLedger = {
      snapshotId: "snap_legacy_3m_only",
      ledgerHash: "h_leg_3m",
      materialAnchorHash: pack.materialAnchorHash,
      asOf: "2026-10-08",
      summary: legacySummary,
      valuationPack: legacy3mPack,
      materialityDiff: {
        isMaterial: false,
        reasons: [],
        rf10yDeltaBps: null,
        erpDeltaBps: null,
        hyOasDeltaBps: null,
        nominalGrowthDeltaBps: null,
        regimeFlipped: false,
        invalidateClaimIds: [],
      },
      series: [],
      recentPoints: {},
    };
    const stage = compileMacroStage({ lang: "zh", mode: "telemetry_only", ledger: legacyLedger });
    assert.ok(stage.valuationPack);
    assert.equal(stage.valuationPack.discountAnchors.curveSlope10y3mBps, -70);
    assert.ok(stage.valuationPack.stressShocks.some((s) => s.id === YIELD_CURVE_INVERSION_RECESSION_SHOCK.id));

    // selectNotableMacroSignals prioritizes fresh alerts ahead of persisting criticals so cron top-2 never starves fresh alerts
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
      // Daily series: inside 3m, older than 3m, and future date
      { series_id: "macro_us_curve_10y_2y", obs_date: "2025-05-01", value: 25 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2026-09-15", value: -15 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2026-10-10", value: -35 },
      { series_id: "macro_us_curve_10y_2y", obs_date: "2099-01-01", value: 999 },
      // Quarterly series: older than 3m (still within 3y)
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
