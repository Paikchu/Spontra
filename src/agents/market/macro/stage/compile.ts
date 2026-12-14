import type { PublicResearchDraft } from "../../shared/contract.ts";
import { macroSeriesById } from "../catalog.ts";
import {
  MACRO_PILLARS,
  type MacroLiquidityRegime,
  type MacroPillar,
  type MacroRegime,
  type MacroSeriesRow,
} from "../contract.ts";
import { evaluateMacroSignalMonitors } from "../monitors.ts";
import { hydrateMacroValuationPack, type MacroFrozenLedger } from "../snapshot.ts";
import { defaultMacroHarnessConfig } from "../store.ts";
import type {
  MacroChartSeriesData,
  MacroStageBlock,
  MacroStageMetricCard,
  MacroStageResponse,
  MacroStageSpec,
} from "./contract.ts";
import { defaultMacroStageSpec } from "./policy.ts";

const REGIME_LABELS: Record<MacroRegime, { zh: string; en: string }> = {
  goldilocks: { zh: "温和增长低通胀 (Goldilocks)", en: "Goldilocks Expansion" },
  reflation: { zh: "再通胀扩张 (Reflation)", en: "Reflationary Growth" },
  stagflation: { zh: "滞胀压力 (Stagflation)", en: "Stagflation Pressure" },
  recession_risk: { zh: "衰退防御 (Recession Risk)", en: "Recession Risk" },
  neutral_transition: { zh: "中性换挡期 (Transition)", en: "Neutral Transition" },
};

const LIQUIDITY_REGIME_LABELS: Record<MacroLiquidityRegime, { zh: string; en: string }> = {
  risk_on_easing: { zh: "流动性净释放 · 风险偏好扩张", en: "Net Liquidity Expansion · Risk-On" },
  neutral_mixed: { zh: "流动性分化 · 结构性轮动", en: "Mixed Liquidity · Structural Rotation" },
  tightening_fragile: { zh: "流动性边际收敛 · 高杠杆脆弱", en: "Tightening Margin · Fragile Leverage" },
  deleveraging_stress: { zh: "去杠杆压力 · 流动性紧张", en: "Deleveraging Stress · Funding Strain" },
  unavailable: { zh: "流动性数据待同步", en: "Liquidity Telemetry Pending" },
};

const PILLAR_LABELS: Record<MacroPillar, { zh: string; en: string }> = {
  growth: { zh: "经济增长", en: "Growth" },
  inflation: { zh: "通胀预期", en: "Inflation" },
  rates: { zh: "利率曲线", en: "Rates & Curve" },
  credit: { zh: "信用利差", en: "Credit & ERP" },
  fx_commodities: { zh: "汇率大宗", en: "FX & Commodities" },
  policy: { zh: "货币财政", en: "Policy" },
  liquidity: { zh: "流动性管道", en: "Liquidity Plumbing" },
  positioning: { zh: "杠杆与资金流", en: "Leverage & Flows" },
};

const CHART_COLORS: Array<MacroChartSeriesData["colorToken"]> = ["blue", "teal", "amber", "coral", "purple"];

function pillarStanceMap(ledger: MacroFrozenLedger): Record<MacroPillar, "supportive" | "neutral" | "headwind"> {
  const scores = ledger.summary.pillarScores as Partial<MacroFrozenLedger["summary"]["pillarScores"]>;
  return {
    growth: scores.growth?.stance ?? "neutral",
    inflation: scores.inflation?.stance ?? "neutral",
    rates: scores.rates?.stance ?? "neutral",
    credit: scores.credit?.stance ?? "neutral",
    fx_commodities: scores.fx_commodities?.stance ?? "neutral",
    policy: scores.policy?.stance ?? "neutral",
    liquidity: scores.liquidity?.stance ?? "neutral",
    positioning: scores.positioning?.stance ?? "neutral",
  };
}

function buildKeyMetrics(rows: MacroSeriesRow[], lang: "zh" | "en", ledger: MacroFrozenLedger): MacroStageMetricCard[] {
  const stances = pillarStanceMap(ledger);
  const featured = [
    "macro_us_ust_10y",
    "macro_us_curve_10y_2y",
    "macro_us_curve_10y_3m",
    "macro_us_implied_erp",
    "macro_us_hy_oas",
    "macro_us_tips_10y_real",
    "macro_us_core_pce_yoy",
    "macro_us_real_gdp_qoq",
    "macro_liq_net_liquidity",
    "macro_liq_sofr_iorb_spread",
  ];
  const byId = new Map(rows.map(r => [r.seriesId, r]));
  return featured
    .map(id => byId.get(id))
    .filter((row): row is MacroSeriesRow => Boolean(row))
    .map(row => ({
      seriesId: row.seriesId,
      title: lang === "zh" ? row.titleZh : row.titleEn,
      pillar: row.pillar,
      unit: row.unit,
      latestValue: row.latestValue,
      deltaAbs: row.deltaAbs,
      zScore3y: row.zScore3y,
      latestDate: row.latestDate,
      stance: stances[row.pillar],
    }));
}

export function compileMacroStage(params: {
  lang: "zh" | "en";
  mode: "compiled_report" | "telemetry_only";
  ledger: MacroFrozenLedger;
  spec?: MacroStageSpec | null;
  draft?: PublicResearchDraft | null;
  reportMeta?: MacroStageResponse["reportMeta"];
}): MacroStageResponse {
  const { lang, mode, ledger } = params;
  const spec = params.spec ?? defaultMacroStageSpec(ledger.snapshotId);
  const todayIso = new Date().toISOString().slice(0, 10);
  const safeAsOf = ledger.asOf <= todayIso
    ? ledger.asOf
    : (ledger.series
        .map(s => s.latestDate)
        .filter((d): d is string => Boolean(d))
        .filter(d => d <= todayIso)
        .sort()
        .at(-1) ?? todayIso);
  const baseValuationPack = ledger.valuationPack.asOf <= todayIso
    ? ledger.valuationPack
    : { ...ledger.valuationPack, asOf: safeAsOf };
  const rowById = new Map(ledger.series.map(s => [s.seriesId, s]));
  const stances = pillarStanceMap(ledger);
  const claimsById = new Map((params.draft?.claims ?? []).map(c => [c.id, c]));
  const sourceUrlById = new Map((params.draft?.sources ?? []).map(s => [s.id, s.uri]));

  let resolvedYieldCurveAnalysis = ledger.summary.yieldCurveAnalysis
    ?? baseValuationPack.discountAnchors.yieldCurveAnalysis
    ?? null;
  let resolvedSignals = ledger.summary.signals ?? [];

  if (!resolvedYieldCurveAnalysis || !resolvedSignals.length) {
    const pointsMap = new Map(Object.entries(ledger.recentPoints ?? {}));
    const fallbackEval = evaluateMacroSignalMonitors({
      asOf: safeAsOf,
      rows: ledger.series,
      byId: rowById,
      pointsBySeriesId: pointsMap,
      harness: defaultMacroHarnessConfig(),
    });
    if (!resolvedYieldCurveAnalysis) resolvedYieldCurveAnalysis = fallbackEval.yieldCurveAnalysis;
    if (!resolvedSignals.length) resolvedSignals = fallbackEval.signals;
  }

  const safeValuationPack = hydrateMacroValuationPack({
    pack: baseValuationPack,
    summary: {
      ...ledger.summary,
      yieldCurveAnalysis: resolvedYieldCurveAnalysis,
      signals: resolvedSignals,
    },
    asOf: safeAsOf,
  });

  const compiledTabs = spec.tabs.map(tab => {
    const blocks: MacroStageBlock[] = [];
    for (const block of tab.blocks) {
      const title = lang === "zh" ? block.titleZh : block.titleEn;
      if (block.type === "macro_signals") {
        let filtered = resolvedSignals;
        if (block.categories?.length) {
          const allowed = new Set(block.categories);
          filtered = filtered.filter(s => allowed.has(s.category));
        }
        if (block.activeOnly) {
          filtered = filtered.filter(s => s.active || s.severity !== "normal");
        }
        if (filtered.length) {
          blocks.push({
            type: "macro_signals",
            id: block.id,
            title,
            subtitle: lang === "zh" ? block.subtitleZh : block.subtitleEn,
            signals: filtered,
          });
        }
      } else if (block.type === "valuation_anchors") {
        blocks.push({
          type: "valuation_anchors",
          id: block.id,
          title,
          subtitle: lang === "zh" ? block.subtitleZh : block.subtitleEn,
          valuationPack: safeValuationPack,
        });
      } else if (block.type === "yield_curve") {
        blocks.push({
          type: "yield_curve",
          id: block.id,
          title,
          tenors: safeValuationPack.discountAnchors.yieldCurve.map(p => ({
            tenor: p.tenor,
            label: p.label,
            yieldPct: p.yieldPct,
            decimal: p.decimal,
          })),
          slope10y2yBps: safeValuationPack.discountAnchors.curveSlope10y2yBps,
          slope10y3mBps: safeValuationPack.discountAnchors.curveSlope10y3mBps,
          slope30y2yBps: safeValuationPack.discountAnchors.curveSlope30y2yBps ?? null,
          slope2y3mBps: safeValuationPack.discountAnchors.curveSlope2y3mBps ?? null,
          yieldCurveAnalysis: resolvedYieldCurveAnalysis,
          note: lang === "zh" ? block.noteZh : block.noteEn,
        });
      } else if (block.type === "chart") {
        const series: MacroChartSeriesData[] = block.seriesIds
          .map((sid, idx): MacroChartSeriesData | null => {
            const def = macroSeriesById(sid);
            const row = rowById.get(sid);
            const points = ledger.recentPoints[sid] ?? [];
            if (!def && !row) return null;
            return {
              seriesId: sid,
              label: lang === "zh" ? (row?.titleZh ?? def?.titleZh ?? sid) : (row?.titleEn ?? def?.titleEn ?? sid),
              unit: row?.unit ?? def?.unit ?? "",
              colorToken: CHART_COLORS[idx % CHART_COLORS.length]!,
              points: points.slice(-120),
            };
          })
          .filter((item): item is MacroChartSeriesData => item !== null && item.points.length > 0);
        if (series.length) {
          blocks.push({
            type: "chart",
            id: block.id,
            title,
            chartKind: block.chartKind,
            primarySeriesId: series[0]!.seriesId,
            series,
          });
        }
      } else if (block.type === "macro_matrix") {
        const allowedPillars = block.pillars?.length ? new Set(block.pillars) : null;
        const selectedSeries = allowedPillars
          ? ledger.series.filter(s => s.enabled && allowedPillars.has(s.pillar)).slice(0, 30)
          : MACRO_PILLARS.flatMap(p =>
            ledger.series.filter(s => s.enabled && s.pillar === p).slice(0, 4),
          ).slice(0, 32);
        const matrixRows = selectedSeries.map(s => {
          const labelMeta = PILLAR_LABELS[s.pillar] ?? { zh: s.pillar, en: s.pillar };
          return {
            pillar: s.pillar,
            pillarLabel: lang === "zh" ? labelMeta.zh : labelMeta.en,
            seriesId: s.seriesId,
            title: lang === "zh" ? s.titleZh : s.titleEn,
            unit: s.unit,
            latestValue: s.latestValue,
            deltaAbs: s.deltaAbs,
            zScore3y: s.zScore3y,
            stance: stances[s.pillar] ?? "neutral",
          };
        });
        blocks.push({
          type: "macro_matrix",
          id: block.id,
          title,
          rows: matrixRows,
        });
      } else if (block.type === "scenario_watch") {
        blocks.push({
          type: "scenario_watch",
          id: block.id,
          title,
          scenarios: [
            safeValuationPack.scenarioBridge.upside,
            safeValuationPack.scenarioBridge.base,
            safeValuationPack.scenarioBridge.downside,
          ],
          stressShocks: safeValuationPack.stressShocks,
        });
      } else if (block.type === "transmission_map") {
        blocks.push({
          type: "transmission_map",
          id: block.id,
          title,
          links: block.links.map(l => ({
            macroDriver: lang === "zh" ? l.macroDriverZh : l.macroDriverEn,
            transmissionChannel: lang === "zh" ? l.transmissionChannelZh : l.transmissionChannelEn,
            valuationParameter: lang === "zh" ? l.valuationParameterZh : l.valuationParameterEn,
            direction: l.direction,
            magnitudeNote: lang === "zh" ? l.magnitudeNoteZh : l.magnitudeNoteEn,
          })),
        });
      } else if (block.type === "web_intel_brief") {
        blocks.push({
          type: "web_intel_brief",
          id: block.id,
          title,
          items: block.items.map(item => ({
            title: item.title,
            source: item.source,
            url: item.url,
            publishedAt: item.publishedAt,
            takeaway: lang === "zh" ? item.takeawayZh : item.takeawayEn,
            impact: lang === "zh" ? item.impactZh : item.impactEn,
          })),
        });
      } else if (block.type === "claim_brief") {
        const mapped = block.claimIds
          .map(cid => claimsById.get(cid))
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .map(c => ({
            claimId: c.id,
            headline: c.title,
            statement: c.statement,
            invalidationCondition: c.counterEvidence.join("；") || c.verification,
            confidence: ledger.summary.regimeConfidence,
          }));
        if (mapped.length) {
          blocks.push({
            type: "claim_brief",
            id: block.id,
            title,
            claims: mapped,
          });
        }
      }
    }

    return {
      id: tab.id,
      title: lang === "zh" ? tab.titleZh : tab.titleEn,
      subtitle: lang === "zh" ? tab.subtitleZh : tab.subtitleEn,
      blocks,
    };
  });

  const hasSignalsBlock = compiledTabs.some(tab => tab.blocks.some(b => b.type === "macro_signals"));
  if (!hasSignalsBlock && resolvedSignals.length > 0 && compiledTabs[0]) {
    compiledTabs[0].blocks.unshift({
      type: "macro_signals",
      id: "signals_radar_auto",
      title: lang === "zh" ? "多宏观风险雷达与异动监测" : "Multi-Macro Signal & Risk Radar",
      subtitle: lang === "zh"
        ? "自动监测美债收益率倒挂、信用利差、实际利率、美元流动性、通胀与就业拐点"
        : "Live monitors across yield curve inversion, credit spreads, real rates, USD liquidity, inflation & labor",
      signals: resolvedSignals,
    });
  }

  const regimeLabel = lang === "zh"
    ? REGIME_LABELS[ledger.summary.regime].zh
    : REGIME_LABELS[ledger.summary.regime].en;

  const regimeSummary = lang === "zh"
    ? `10Y 美债 ${safeValuationPack.discountAnchors.riskFree10y !== null ? (safeValuationPack.discountAnchors.riskFree10y * 100).toFixed(2) : "--"}% · 隐含 ERP ${(safeValuationPack.discountAnchors.impliedErp * 100).toFixed(2)}% · 名义增长锚 ${(safeValuationPack.growthAnchors.longRunNominalGrowth * 100).toFixed(2)}%`
    : `10Y UST ${safeValuationPack.discountAnchors.riskFree10y !== null ? (safeValuationPack.discountAnchors.riskFree10y * 100).toFixed(2) : "--"}% · Implied ERP ${(safeValuationPack.discountAnchors.impliedErp * 100).toFixed(2)}% · Nominal Growth ${(safeValuationPack.growthAnchors.longRunNominalGrowth * 100).toFixed(2)}%`;

  const liqId = ledger.summary.liquidityRegime;
  const liqSummary = ledger.summary.liquiditySummary;
  const liquidityRegime = liqId
    ? {
      id: liqId,
      label: lang === "zh" ? LIQUIDITY_REGIME_LABELS[liqId].zh : LIQUIDITY_REGIME_LABELS[liqId].en,
      summary: lang === "zh"
        ? `净流动性 ${liqSummary?.netLiquidityUsdBn != null ? `$${(liqSummary.netLiquidityUsdBn / 1000).toFixed(2)}T` : "--"} · 4W 变动 ${liqSummary?.netLiquidityDelta4wBn != null ? `${liqSummary.netLiquidityDelta4wBn >= 0 ? "+" : ""}${liqSummary.netLiquidityDelta4wBn.toFixed(1)}B` : "--"} · SOFR-IORB ${liqSummary?.sofrIorbSpreadBps != null ? `${liqSummary.sofrIorbSpreadBps.toFixed(1)}bps` : "--"}`
        : `Net Liq ${liqSummary?.netLiquidityUsdBn != null ? `$${(liqSummary.netLiquidityUsdBn / 1000).toFixed(2)}T` : "--"} · 4W ${liqSummary?.netLiquidityDelta4wBn != null ? `${liqSummary.netLiquidityDelta4wBn >= 0 ? "+" : ""}${liqSummary.netLiquidityDelta4wBn.toFixed(1)}B` : "--"} · SOFR-IORB ${liqSummary?.sofrIorbSpreadBps != null ? `${liqSummary.sofrIorbSpreadBps.toFixed(1)}bps` : "--"}`,
    }
    : null;

  return {
    schemaVersion: "macro-stage.v1",
    mode,
    lang,
    asOf: safeAsOf,
    updatedAt: ledger.summary.createdAt,
    regime: {
      id: ledger.summary.regime,
      label: regimeLabel,
      confidence: ledger.summary.regimeConfidence,
      summary: regimeSummary,
    },
    ...(liquidityRegime ? { liquidityRegime } : {}),
    reportMeta: params.reportMeta ?? null,
    snapshotId: ledger.snapshotId,
    materialAnchorHash: ledger.materialAnchorHash,
    valuationPack: safeValuationPack,
    yieldCurveAnalysis: resolvedYieldCurveAnalysis,
    signals: resolvedSignals,
    keyMetrics: buildKeyMetrics(ledger.series, lang, ledger),
    tabs: compiledTabs,
    claims: (params.draft?.claims ?? []).map(c => ({
      id: c.id,
      pillar: c.financialVariable || c.kind,
      stance: c.kind,
      statement: c.statement,
      invalidationCondition: c.counterEvidence.join("；") || c.verification,
      confidence: ledger.summary.regimeConfidence,
      sourceUrls: c.sourceIds.map(id => sourceUrlById.get(id)).filter((u): u is string => Boolean(u)),
    })),
  };
}
