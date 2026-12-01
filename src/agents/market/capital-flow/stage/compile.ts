import type { PublicResearchDraft } from "../../shared/contract.ts";
import { CAPITAL_FLOW_PILLAR_META } from "../catalog.ts";
import { formatFlowDelta, formatFlowValue } from "../compute.ts";
import type {
  CapitalFlowHarnessConfig,
  CapitalFlowPillar,
  CapitalFlowSeriesRange,
  FrozenFlowLedger,
  FrozenFlowSeriesEntry,
} from "../contract.ts";
import type {
  CompiledCapitalFlowBlock,
  CompiledCapitalFlowStageResponse,
  CompiledFlowAxis,
  CompiledFlowChartBlock,
  CompiledFlowChartSeries,
  CompiledFlowSignal,
  StageCompileDiagnostic,
  StageCompileResult,
} from "./contract.ts";
import { capitalFlowStageSpecSchema } from "./schema.ts";

const ALLOWED_SERIES_NAME_NUMBERS = /\b(?:S&P\s*500|Russell\s*2000|Nasdaq[\s-]*100|VIX3M|Form\s*4|8-K|6-K|S-3|424B\d?|10-K|10-Q|13F|10Y|2Y|5Y|30Y|20Y|1Y|3Y|5Y|1M|3M|6M|1W|4W|13W|7D|20D|30D|50D|60D|200D|10b5-1|H\.4\.1)\b/gi;
const RANGE_DAYS: Record<CapitalFlowSeriesRange, number> = {
  "1m": 32,
  "3m": 95,
  "6m": 185,
  "1y": 368,
  "3y": 1098,
  "5y": 1830,
};

const COLOR_DEFAULTS: Array<CompiledFlowChartSeries["colorToken"]> = [
  "primary",
  "secondary",
  "amber",
  "violet",
  "up",
  "loss",
];

function stripAllowedTitleTokens(text: string): string {
  return text
    .replace(/\{(?:value|delta_1w|delta_4w|pct_3y|obs_date)\}/g, "")
    .replace(ALLOWED_SERIES_NAME_NUMBERS, "")
    .replace(/(?:标普|罗素|纳斯达克|道指)\s*\d+/g, "")
    .replace(/\d+\s*(?:年期|日|周|月|年)/g, "");
}

function containsDisallowedLiteralNumber(text: string): boolean {
  const cleaned = stripAllowedTitleTokens(text);
  return /\d/.test(cleaned);
}

function expandTemplate(template: string, entry: FrozenFlowSeriesEntry | undefined): string {
  if (!entry) return template;
  const { latest, unit } = entry;
  return template
    .replaceAll("{value}", formatFlowValue(latest.value, unit))
    .replaceAll("{delta_1w}", formatFlowDelta(latest.delta1w, unit) ?? "—")
    .replaceAll("{delta_4w}", formatFlowDelta(latest.delta4w, unit) ?? "—")
    .replaceAll("{pct_3y}", latest.pctRank3y !== null ? `${Math.round(latest.pctRank3y)}%` : "—")
    .replaceAll("{obs_date}", latest.obsDate ?? "—");
}

function buildAxis(unit: string, currency: string | null, values: Array<number | null>): CompiledFlowAxis | null {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!finite.length) return null;
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (min === max) {
    const pad = Math.abs(min) > 1 ? Math.abs(min) * 0.1 : 1;
    min -= pad;
    max += pad;
  } else {
    const span = max - min;
    min -= span * 0.08;
    max += span * 0.08;
  }
  const ticks = [0, 0.5, 1].map((frac) => {
    const val = min + (max - min) * frac;
    return { value: Number(val.toFixed(4)), label: formatFlowValue(val, unit) };
  });
  return { unit, currency, min: Number(min.toFixed(4)), max: Number(max.toFixed(4)), ticks };
}

function resolveTransformValue(
  pt: FrozenFlowSeriesEntry["history"][number],
  transform: CompiledFlowChartSeries["transform"],
): number | null {
  switch (transform) {
    case "delta_1w": return pt.delta1w;
    case "delta_4w": return pt.delta4w;
    case "pct_rank_3y": return pt.pctRank3y;
    case "zscore_1y": return pt.zscore1y;
    default: return pt.value;
  }
}

function resolveTransformUnit(baseUnit: string, transform: CompiledFlowChartSeries["transform"]): string {
  if (transform === "pct_rank_3y") return "%";
  if (transform === "zscore_1y") return "σ";
  return baseUnit;
}

export function compileFlowChartBlock(
  chartSpec: Extract<CompiledFlowChartBlock, { kind: "chart" }> extends never
    ? never
    : import("./contract.ts").CapitalFlowChartSpec,
  ledger: FrozenFlowLedger,
  diagnostics: StageCompileDiagnostic[],
  forbidLiteralNumbers: boolean,
  maxSeriesPerChart: number,
  maxAnnotationsPerChart: number,
): CompiledFlowChartBlock | null {
  if (forbidLiteralNumbers) {
    if (containsDisallowedLiteralNumber(chartSpec.title)) {
      diagnostics.push({ code: "LITERAL_NUMBER_IN_TITLE", path: `blocks.${chartSpec.id}.title`, message: `Chart title must not contain literal figures: ${chartSpec.title}` });
    }
    if (chartSpec.subtitle && containsDisallowedLiteralNumber(chartSpec.subtitle)) {
      diagnostics.push({ code: "LITERAL_NUMBER_IN_SUBTITLE", path: `blocks.${chartSpec.id}.subtitle`, message: `Chart subtitle must not contain literal figures: ${chartSpec.subtitle}` });
    }
  }
  if (chartSpec.series.length > maxSeriesPerChart) {
    diagnostics.push({ code: "TOO_MANY_SERIES", path: `blocks.${chartSpec.id}.series`, message: `Chart ${chartSpec.id} exceeds maxSeriesPerChart (${maxSeriesPerChart})` });
  }
  if ((chartSpec.annotations?.length ?? 0) > maxAnnotationsPerChart) {
    diagnostics.push({ code: "TOO_MANY_ANNOTATIONS", path: `blocks.${chartSpec.id}.annotations`, message: `Chart ${chartSpec.id} exceeds maxAnnotationsPerChart (${maxAnnotationsPerChart})` });
  }

  const cutoff = new Date(Date.parse(ledger.asOf) - (RANGE_DAYS[chartSpec.range] ?? 95) * 86_400_000).toISOString().slice(0, 10);
  const dateSet = new Set<string>();
  const resolvedEntries: Array<{ spec: (typeof chartSpec.series)[number]; entry: FrozenFlowSeriesEntry }> = [];

  for (const s of chartSpec.series) {
    const entry = ledger.series[s.seriesId];
    if (!entry) {
      diagnostics.push({ code: "UNKNOWN_SERIES", path: `blocks.${chartSpec.id}.series.${s.seriesId}`, message: `Unknown seriesId ${s.seriesId}` });
      continue;
    }
    resolvedEntries.push({ spec: s, entry });
    const windowed = entry.history.filter((p) => p.obsDate >= cutoff);
    const pts = windowed.length >= 2 ? windowed : entry.history.slice(-24);
    for (const p of pts) dateSet.add(p.obsDate);
  }

  const dates = [...dateSet].sort();
  if (!resolvedEntries.length) return null;

  const leftValues: Array<number | null> = [];
  const rightValues: Array<number | null> = [];

  const compiledSeries: CompiledFlowChartSeries[] = resolvedEntries.map(({ spec, entry }, idx) => {
    const axis = spec.axis ?? (chartSpec.chartType === "dual_axis" && idx > 0 ? "right" : "left");
    const transform = spec.transform ?? "value";
    const unit = resolveTransformUnit(entry.unit, transform);
    const byDate = new Map(entry.history.map((p) => [p.obsDate, resolveTransformValue(p, transform)]));

    // Carry forward across sparse dates inside the chart window for smooth multi-series alignment
    let lastSeen: number | null = null;
    const values = dates.map((d) => {
      const exact = byDate.get(d);
      if (exact !== undefined) lastSeen = exact;
      return exact !== undefined ? exact : lastSeen;
    });

    if (axis === "right") rightValues.push(...values);
    else leftValues.push(...values);

    const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
    const sMin = finite.length ? Math.min(...finite) : 0;
    const sMax = finite.length ? Math.max(...finite) : 1;
    const span = sMax - sMin;
    const normalizedValues = values.map((v) => {
      if (v === null || !Number.isFinite(v)) return null;
      return span > 1e-9 ? Number(((v - sMin) / span).toFixed(4)) : 0.5;
    });

    return {
      seriesId: entry.seriesId,
      label: spec.label ?? entry.labelZh,
      unit,
      currency: entry.currency,
      basis: entry.basis,
      axis,
      colorToken: spec.colorToken ?? COLOR_DEFAULTS[idx % COLOR_DEFAULTS.length]!,
      transform,
      latestValue: entry.latest.value,
      formattedLatest: entry.latest.formattedValue,
      obsDate: entry.latest.obsDate,
      lagDays: entry.lagDays,
      sourceUrl: entry.sourceUrl,
      values,
      normalizedValues,
      formattedValues: values.map((v) => (v !== null ? formatFlowValue(v, unit) : null)),
    };
  });

  const leftAxis = compiledSeries.some((s) => s.axis === "left")
    ? buildAxis(compiledSeries.find((s) => s.axis === "left")!.unit, compiledSeries.find((s) => s.axis === "left")!.currency, leftValues)
    : null;
  const rightAxis = compiledSeries.some((s) => s.axis === "right")
    ? buildAxis(compiledSeries.find((s) => s.axis === "right")!.unit, compiledSeries.find((s) => s.axis === "right")!.currency, rightValues)
    : null;

  const bands = (chartSpec.bands ?? []).flatMap((b) => {
    const fromIndex = dates.findIndex((d) => d >= b.fromDate);
    let toIndex = -1;
    for (let i = dates.length - 1; i >= 0; i--) {
      if (dates[i]! <= b.toDate) {
        toIndex = i;
        break;
      }
    }
    if (fromIndex < 0 || toIndex < fromIndex) return [];
    return [{ fromIndex, toIndex, fromDate: b.fromDate, toDate: b.toDate, label: b.label }];
  });

  const annotations = (chartSpec.annotations ?? []).flatMap((a) => {
    if (forbidLiteralNumbers && containsDisallowedLiteralNumber(a.textTemplate)) {
      diagnostics.push({ code: "LITERAL_NUMBER_IN_ANNOTATION", path: `blocks.${chartSpec.id}.annotations`, message: `Annotation template must use placeholders, not literal numbers: ${a.textTemplate}` });
    }
    const targetSeries = compiledSeries.find((s) => s.seriesId === a.seriesId);
    const entry = ledger.series[a.seriesId];
    if (!targetSeries || !targetSeries.values.length) return [];
    let pointIndex = targetSeries.values.length - 1;
    if (a.point === "min" || a.point === "max") {
      let bestIdx = -1;
      let bestVal = a.point === "min" ? Infinity : -Infinity;
      targetSeries.values.forEach((v, idx) => {
        if (v === null) return;
        if ((a.point === "min" && v < bestVal) || (a.point === "max" && v > bestVal)) {
          bestVal = v;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) pointIndex = bestIdx;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(a.point)) {
      const idx = dates.findIndex((d) => d >= a.point);
      if (idx >= 0) pointIndex = idx;
    }
    return [{
      seriesId: a.seriesId,
      pointIndex,
      obsDate: dates[pointIndex] ?? entry?.latest.obsDate ?? ledger.asOf.slice(0, 10),
      text: expandTemplate(a.textTemplate, entry),
    }];
  });

  const primary = resolvedEntries[0]!.entry;
  return {
    kind: "chart",
    id: chartSpec.id,
    pillar: chartSpec.pillar,
    title: expandTemplate(chartSpec.title, primary),
    subtitle: chartSpec.subtitle ? expandTemplate(chartSpec.subtitle, primary) : null,
    chartType: chartSpec.chartType,
    range: chartSpec.range,
    span: chartSpec.span,
    dates,
    series: compiledSeries,
    axes: { left: leftAxis, right: rightAxis },
    bands,
    annotations,
    basis: primary.basis,
    obsDate: primary.latest.obsDate,
    lagDays: primary.lagDays,
    sourceUrl: primary.sourceUrl,
    footerNote: chartSpec.footerNote ?? null,
  };
}

export function compileCapitalFlowStage(
  rawSpec: unknown,
  ledger: FrozenFlowLedger,
  draft: Pick<PublicResearchDraft, "claims" | "sources"> | null,
  config: CapitalFlowHarnessConfig,
): StageCompileResult {
  const diagnostics: StageCompileDiagnostic[] = [];
  const parsed = capitalFlowStageSpecSchema.safeParse(rawSpec);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      diagnostics.push({
        code: "SCHEMA_INVALID",
        path: issue.path.join(".") || "stageSpec",
        message: issue.message,
      });
    }
    return { ok: false, diagnostics };
  }

  const spec = parsed.data;
  const stylePreset = spec.stylePreset ?? config.stylePreset;

  if (spec.blocks.length < config.layout.minBlocks || spec.blocks.length > config.layout.maxBlocks) {
    diagnostics.push({
      code: "LAYOUT_BLOCKS_OUT_OF_RANGE",
      path: "blocks",
      message: `blocks count ${spec.blocks.length} outside harness budget [${config.layout.minBlocks}, ${config.layout.maxBlocks}]`,
    });
  }

  const chartBlocks = spec.blocks.filter((b) => b.kind === "chart");
  if (chartBlocks.length < config.layout.minCharts || chartBlocks.length > config.layout.maxCharts) {
    diagnostics.push({
      code: "LAYOUT_CHARTS_OUT_OF_RANGE",
      path: "blocks",
      message: `chart blocks count ${chartBlocks.length} outside harness budget [${config.layout.minCharts}, ${config.layout.maxCharts}]`,
    });
  }

  if (spec.signals.length > config.layout.maxSignals) {
    diagnostics.push({
      code: "LAYOUT_SIGNALS_EXCEEDED",
      path: "signals",
      message: `signals count ${spec.signals.length} exceeds maxSignals (${config.layout.maxSignals})`,
    });
  }

  const webCardCount = spec.blocks
    .filter((b): b is Extract<typeof b, { kind: "web_intel_brief" }> => b.kind === "web_intel_brief")
    .reduce((sum, b) => sum + b.cards.length, 0);
  if (webCardCount > config.layout.maxWebIntelCards) {
    diagnostics.push({
      code: "LAYOUT_WEB_INTEL_EXCEEDED",
      path: "blocks",
      message: `web_intel_brief cards (${webCardCount}) exceed maxWebIntelCards (${config.layout.maxWebIntelCards})`,
    });
  }

  const coveredPillars = new Set<CapitalFlowPillar>();
  for (const s of spec.signals) coveredPillars.add(s.pillar);
  for (const b of spec.blocks) if (b.pillar) coveredPillars.add(b.pillar);

  for (const reqPillar of config.requiredPillars) {
    if (!coveredPillars.has(reqPillar)) {
      diagnostics.push({
        code: "REQUIRED_PILLAR_MISSING",
        path: "blocks",
        message: `Required pillar ${reqPillar} is missing from signals and blocks`,
      });
    }
  }
  if (config.requireCrossAssetLinkage && coveredPillars.size < 2) {
    diagnostics.push({
      code: "CROSS_ASSET_LINKAGE_REQUIRED",
      path: "blocks",
      message: "Cross-asset linkage requires at least 2 distinct capital-flow pillars",
    });
  }

  const sourcesById = new Map((draft?.sources ?? []).map((s) => [s.id, s]));
  const claimsById = new Map((draft?.claims ?? []).map((c) => [c.id, c]));

  const compiledSignals: CompiledFlowSignal[] = spec.signals.map((sig) => {
    const entry = ledger.series[sig.seriesId];
    if (!entry) {
      diagnostics.push({
        code: "UNKNOWN_SIGNAL_SERIES",
        path: `signals.${sig.id}.seriesId`,
        message: `Signal ${sig.id} references unknown seriesId ${sig.seriesId}`,
      });
    }
    return {
      id: sig.id,
      pillar: sig.pillar,
      seriesId: sig.seriesId,
      label: sig.label,
      direction: sig.direction,
      value: entry?.latest.value ?? null,
      formattedValue: entry ? formatFlowValue(entry.latest.value, entry.unit) : "—",
      unit: entry?.unit ?? "",
      delta1w: entry?.latest.delta1w ?? null,
      formattedDelta1w: entry ? formatFlowDelta(entry.latest.delta1w, entry.unit) : null,
      pctRank3y: entry?.latest.pctRank3y ?? null,
      obsDate: entry?.latest.obsDate ?? null,
      basis: entry?.basis ?? "market_proxy",
      lagDays: entry?.lagDays ?? 0,
      status: entry?.latest.status ?? "missing",
      interpretation: sig.interpretation,
      sourceUrl: entry?.sourceUrl ?? "",
    };
  });

  const compiledBlocks: CompiledCapitalFlowBlock[] = [];
  const allowedChartTypes = new Set(config.charts.allowedTypes);

  for (const block of spec.blocks) {
    if (block.kind === "chart") {
      if (!allowedChartTypes.has(block.chartType)) {
        diagnostics.push({
          code: "DISALLOWED_CHART_TYPE",
          path: `blocks.${block.id}.chartType`,
          message: `Chart type ${block.chartType} is not allowed by active harness config`,
        });
      }
      const compiledChart = compileFlowChartBlock(
        block,
        ledger,
        diagnostics,
        config.charts.forbidLiteralNumbersInTitles,
        config.layout.maxSeriesPerChart,
        config.layout.maxAnnotationsPerChart,
      );
      if (compiledChart) compiledBlocks.push(compiledChart);
      continue;
    }

    if (block.kind === "leverage_scorecard") {
      compiledBlocks.push({
        kind: "leverage_scorecard",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        subtitle: block.subtitle ?? null,
        items: block.items.map((item) => {
          const entry = item.seriesId ? ledger.series[item.seriesId] : undefined;
          const src = item.sourceId ? sourcesById.get(item.sourceId) : undefined;
          if (item.seriesId && !entry) {
            diagnostics.push({ code: "UNKNOWN_SERIES", path: `blocks.${block.id}`, message: `Unknown seriesId ${item.seriesId}` });
          }
          if (item.sourceId && draft && !src) {
            diagnostics.push({ code: "UNKNOWN_SOURCE", path: `blocks.${block.id}`, message: `Unknown sourceId ${item.sourceId}` });
          }
          const formattedValue = entry
            ? formatFlowValue(entry.latest.value, entry.unit)
            : (item.valueTemplate ?? "—");
          return {
            seriesId: item.seriesId ?? null,
            label: item.label,
            formattedValue,
            deltaText: entry ? formatFlowDelta(entry.latest.delta4w ?? entry.latest.delta1w, entry.unit) : null,
            pctRank3y: entry?.latest.pctRank3y ?? null,
            status: entry && entry.latest.status === "missing" ? "missing" : item.status,
            basis: entry?.basis ?? item.basis,
            obsDate: entry?.latest.obsDate ?? src?.publishedAt.slice(0, 10) ?? null,
            lagDays: entry?.lagDays ?? 0,
            note: item.note,
            sourceUrl: entry?.sourceUrl ?? src?.uri ?? null,
          };
        }),
      });
      continue;
    }

    if (block.kind === "web_intel_brief") {
      compiledBlocks.push({
        kind: "web_intel_brief",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        subtitle: block.subtitle ?? null,
        cards: block.cards.map((card) => {
          const src = sourcesById.get(card.sourceId);
          if (draft && !src) {
            diagnostics.push({
              code: "UNVERIFIED_WEB_INTEL_SOURCE",
              path: `blocks.${block.id}.${card.id}.sourceId`,
              message: `Web intel card ${card.id} references unregistered sourceId ${card.sourceId}`,
            });
          }
          return {
            id: card.id,
            institution: card.institution,
            publishedAt: card.publishedAt,
            topic: card.topic,
            metricLabel: card.metricLabel,
            metricValueText: card.metricValueText,
            takeaway: card.takeaway,
            basis: "web_intel",
            sourceId: card.sourceId,
            sourceTitle: src?.title ?? card.institution,
            sourceUrl: src?.uri ?? "",
          };
        }),
      });
      continue;
    }

    if (block.kind === "flow_matrix") {
      compiledBlocks.push({
        kind: "flow_matrix",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        subtitle: block.subtitle ?? null,
        rows: block.rows.map((row) => {
          const entry = ledger.series[row.seriesId];
          if (!entry) {
            diagnostics.push({ code: "UNKNOWN_SERIES", path: `blocks.${block.id}.${row.id}`, message: `Unknown seriesId ${row.seriesId}` });
          }
          return {
            id: row.id,
            seriesId: row.seriesId,
            label: row.label ?? entry?.labelZh ?? row.seriesId,
            group: row.group ?? null,
            unit: entry?.unit ?? "",
            value: entry?.latest.value ?? null,
            formattedValue: entry ? formatFlowValue(entry.latest.value, entry.unit) : "—",
            delta1w: entry?.latest.delta1w ?? null,
            delta4w: entry?.latest.delta4w ?? null,
            delta13w: entry?.latest.delta13w ?? null,
            pctRank3y: entry?.latest.pctRank3y ?? null,
            zscore1y: entry?.latest.zscore1y ?? null,
            obsDate: entry?.latest.obsDate ?? null,
            basis: entry?.basis ?? "market_proxy",
            lagDays: entry?.lagDays ?? 0,
            status: entry?.latest.status ?? "missing",
            sourceUrl: entry?.sourceUrl ?? "",
          };
        }),
      });
      continue;
    }

    if (block.kind === "positioning_gauge") {
      compiledBlocks.push({
        kind: "positioning_gauge",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        subtitle: block.subtitle ?? null,
        items: block.items.map((item) => {
          const entry = ledger.series[item.seriesId];
          if (!entry) {
            diagnostics.push({ code: "UNKNOWN_SERIES", path: `blocks.${block.id}.${item.seriesId}`, message: `Unknown seriesId ${item.seriesId}` });
          }
          return {
            seriesId: item.seriesId,
            label: item.label ?? entry?.labelZh ?? item.seriesId,
            unit: entry?.unit ?? "",
            value: entry?.latest.value ?? null,
            formattedValue: entry ? formatFlowValue(entry.latest.value, entry.unit) : "—",
            delta1w: entry?.latest.delta1w ?? null,
            delta4w: entry?.latest.delta4w ?? null,
            pctRank3y: entry?.latest.pctRank3y ?? null,
            zscore1y: entry?.latest.zscore1y ?? null,
            extremeHighLabel: item.extremeHighLabel ?? null,
            extremeLowLabel: item.extremeLowLabel ?? null,
            obsDate: entry?.latest.obsDate ?? null,
            basis: entry?.basis ?? "positioning",
            lagDays: entry?.lagDays ?? 0,
            status: entry?.latest.status ?? "missing",
            sourceUrl: entry?.sourceUrl ?? "",
          };
        }),
      });
      continue;
    }

    if (block.kind === "corporate_tape") {
      compiledBlocks.push({
        kind: "corporate_tape",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        subtitle: block.subtitle ?? null,
        items: block.items.map((item) => {
          const src = item.sourceId ? sourcesById.get(item.sourceId) : undefined;
          const pulseMatch = ledger.corporatePulse.find((p) => p.ticker === item.ticker && p.eventDate === item.eventDate);
          if (item.sourceId && draft && !src) {
            diagnostics.push({ code: "UNKNOWN_SOURCE", path: `blocks.${block.id}.${item.ticker}`, message: `Unknown sourceId ${item.sourceId}` });
          }
          return {
            ticker: item.ticker,
            companyName: item.companyName ?? null,
            eventKind: item.eventKind,
            headline: item.headline,
            metricText: item.metricText,
            eventDate: item.eventDate,
            basis: "corporate_flow",
            sourceUrl: src?.uri ?? pulseMatch?.sourceUrl ?? null,
          };
        }),
      });
      continue;
    }

    if (block.kind === "claim_brief") {
      const claims = block.claimIds.flatMap((cid) => {
        const claim = claimsById.get(cid);
        if (!claim) {
          if (draft) {
            diagnostics.push({ code: "UNKNOWN_CLAIM_ID", path: `blocks.${block.id}`, message: `Unknown claimId ${cid}` });
          }
          return [];
        }
        return [{
          id: claim.id,
          kind: claim.kind,
          title: claim.title,
          statement: claim.statement,
          impactChannels: claim.impactChannels,
          counterEvidence: claim.counterEvidence,
          verification: claim.verification,
          sources: claim.sourceIds.flatMap((sid) => {
            const src = sourcesById.get(sid);
            return src ? [{ id: src.id, title: src.title, uri: src.uri, locator: src.locator }] : [];
          }),
        }];
      });
      compiledBlocks.push({
        kind: "claim_brief",
        id: block.id,
        pillar: block.pillar,
        title: block.title,
        claims,
      });
      continue;
    }

    if (block.kind === "scenario_watch") {
      compiledBlocks.push({
        kind: "scenario_watch",
        id: block.id,
        pillar: block.pillar ?? null,
        title: block.title,
        scenarios: block.scenarios.map((s) => {
          const entry = s.triggerSeriesId ? ledger.series[s.triggerSeriesId] : undefined;
          return {
            name: s.name,
            triggerSeriesId: s.triggerSeriesId ?? null,
            currentReading: entry ? formatFlowValue(entry.latest.value, entry.unit) : null,
            triggerCondition: s.triggerCondition,
            probabilityText: s.probabilityText ?? null,
            transmission: s.transmission,
            assetsAffected: s.assetsAffected,
          };
        }),
      });
    }
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    compiled: {
      stylePreset,
      harnessConfigVersion: 1,
      regime: spec.regime,
      signals: compiledSignals,
      blocks: compiledBlocks,
    },
    diagnostics,
  };
}

/** Deterministic telemetry-only stage projection used before an AI research report is published. */
export function buildTelemetryOnlyStageResponse(
  ledger: FrozenFlowLedger,
  config: CapitalFlowHarnessConfig,
  harnessConfigVersion: number,
  lang: "zh-CN" | "en",
): CompiledCapitalFlowStageResponse {
  const zh = lang === "zh-CN";
  const diagnostics: StageCompileDiagnostic[] = [];
  const hasNetLiq = ledger.series.us_net_liquidity?.latest.status === "observed";
  const primaryLiqId = hasNetLiq ? "us_net_liquidity" : "us_tga_plus_rrp_drain";

  const chartSpecs = [
    {
      kind: "chart" as const,
      id: "chart_liquidity_plumbing",
      pillar: "liquidity_plumbing" as const,
      title: zh
        ? (hasNetLiq ? "美联储净流动性与财政部账户" : "财政部 TGA 与逆回购流动性回笼")
        : (hasNetLiq ? "Fed Net Liquidity & Treasury Cash" : "TGA & ON RRP Liquidity Drain"),
      subtitle: zh ? "硬账本自动汇总 · 单位十亿美元" : "Automated ledger · USD Bn",
      chartType: "dual_axis" as const,
      range: "3m" as const,
      span: "full" as const,
      series: hasNetLiq
        ? [
            { seriesId: "us_net_liquidity", label: zh ? "美联储净流动性" : "Fed Net Liquidity", axis: "left" as const },
            { seriesId: "us_tga_balance", label: "TGA", axis: "right" as const },
          ]
        : [
            { seriesId: "us_tga_plus_rrp_drain", label: zh ? "TGA+RRP 回笼" : "TGA+RRP Drain", axis: "left" as const },
            { seriesId: "nyfed_on_rrp", label: "ON RRP", axis: "right" as const },
          ],
    },
    {
      kind: "chart" as const,
      id: "chart_hf_repo_leverage",
      pillar: "hedge_fund_leverage" as const,
      title: zh ? "FICC 担保回购规模与融资利差" : "FICC Sponsored Repo & Funding Spread",
      subtitle: zh ? "OFR 交易商对冲基金杠杆脉搏" : "OFR dealer & HF leverage pulse",
      chartType: "dual_axis" as const,
      range: "3m" as const,
      span: "full" as const,
      series: [
        { seriesId: "ofr_ficc_sponsored_repo", label: zh ? "FICC 担保回购" : "FICC Repo", axis: "left" as const },
        { seriesId: "sofr_iorb_spread_bps", label: "SOFR-IORB (bps)", axis: "right" as const },
      ],
    },
    {
      kind: "chart" as const,
      id: "chart_crypto_liquidity",
      pillar: "crypto_liquidity" as const,
      title: zh ? "美元稳定币总市值与比特币联动" : "USD Stablecoin Supply vs BTC",
      subtitle: zh ? "链上美元增量流动性" : "On-chain USD liquidity expansion",
      chartType: "dual_axis" as const,
      range: "3m" as const,
      span: "full" as const,
      series: [
        { seriesId: "crypto_stablecoin_mcap", label: zh ? "稳定币总市值" : "Stablecoin MCap", axis: "left" as const },
        { seriesId: "proxy_btc_usd", label: "BTC-USD", axis: "right" as const },
      ],
    },
  ];

  const blocks: CompiledCapitalFlowBlock[] = [];
  for (const c of chartSpecs) {
    const compiled = compileFlowChartBlock(c, ledger, diagnostics, false, 4, 4);
    if (compiled && compiled.series.some((s) => s.values.some((v) => v !== null))) {
      blocks.push(compiled);
    }
  }

  const sectorIds = [
    "etf_spy", "etf_qqq", "etf_iwm", "ratio_rsp_spy",
    "etf_xlk", "etf_smh", "etf_xlf", "etf_xle", "etf_xlu", "etf_tlt", "etf_hyg",
  ];
  blocks.push({
    kind: "flow_matrix",
    id: "matrix_sector_rotation",
    pillar: "equity_sector_rotation",
    title: zh ? "美股板块轮动与风险偏好矩阵" : "Equity Sector Rotation & Credit Proxy Matrix",
    subtitle: zh ? "1W / 4W / 13W 边际变化与 3 年分位" : "1W / 4W / 13W changes & 3Y percentile",
    rows: sectorIds.map((id) => {
      const entry = ledger.series[id];
      return {
        id,
        seriesId: id,
        label: zh ? (entry?.labelZh ?? id) : (entry?.labelEn ?? id),
        group: id === "etf_tlt" || id === "etf_hyg" ? (zh ? "利率与信用" : "Rates & Credit") : (zh ? "权益板块" : "Equity"),
        unit: entry?.unit ?? "USD",
        value: entry?.latest.value ?? null,
        formattedValue: entry ? formatFlowValue(entry.latest.value, entry.unit) : "—",
        delta1w: entry?.latest.delta1w ?? null,
        delta4w: entry?.latest.delta4w ?? null,
        delta13w: entry?.latest.delta13w ?? null,
        pctRank3y: entry?.latest.pctRank3y ?? null,
        zscore1y: entry?.latest.zscore1y ?? null,
        obsDate: entry?.latest.obsDate ?? null,
        basis: entry?.basis ?? "market_proxy",
        lagDays: entry?.lagDays ?? 0,
        status: entry?.latest.status ?? "missing",
        sourceUrl: entry?.sourceUrl ?? "",
      };
    }),
  });

  const cftcIds = ["cftc_es_lev_net", "cftc_nq_lev_net", "cftc_2y_lev_net", "cftc_10y_lev_net", "cftc_gold_mm_net", "cftc_copper_mm_net"];
  blocks.push({
    kind: "positioning_gauge",
    id: "gauge_cftc_positioning",
    pillar: "hedge_fund_leverage",
    title: zh ? "CFTC 杠杆基金与管理基金期货拥挤度" : "CFTC Leveraged & Managed Money Positioning",
    subtitle: zh ? "基于 3 年历史分位与 1 年 Z-Score" : "3Y percentile rank & 1Y Z-score",
    items: cftcIds.map((id) => {
      const entry = ledger.series[id];
      return {
        seriesId: id,
        label: zh ? (entry?.labelZh ?? id) : (entry?.labelEn ?? id),
        unit: entry?.unit ?? "contracts",
        value: entry?.latest.value ?? null,
        formattedValue: entry ? formatFlowValue(entry.latest.value, entry.unit) : "—",
        delta1w: entry?.latest.delta1w ?? null,
        delta4w: entry?.latest.delta4w ?? null,
        pctRank3y: entry?.latest.pctRank3y ?? null,
        zscore1y: entry?.latest.zscore1y ?? null,
        extremeHighLabel: zh ? "多头拥挤" : "Crowded Long",
        extremeLowLabel: zh ? "空头极端" : "Extreme Short",
        obsDate: entry?.latest.obsDate ?? null,
        basis: entry?.basis ?? "positioning",
        lagDays: entry?.lagDays ?? 3,
        status: entry?.latest.status ?? "missing",
        sourceUrl: entry?.sourceUrl ?? "",
      };
    }),
  });

  if (ledger.corporatePulse.length) {
    blocks.push({
      kind: "corporate_tape",
      id: "tape_internal_sec",
      pillar: "corporate_cross_border",
      title: zh ? "企业内部人非计划交易与资本返还脉搏" : "Corporate Insider & Capital Return Tape",
      subtitle: zh ? "来自本地 SEC Form 4 / 8-K 归档" : "From internal SEC Form 4 / 8-K archive",
      items: ledger.corporatePulse.slice(0, 8).map((p) => ({
        ticker: p.ticker,
        companyName: null,
        eventKind: p.eventKind,
        headline: p.headline,
        metricText: p.metricText,
        eventDate: p.eventDate,
        basis: "corporate_flow",
        sourceUrl: p.sourceUrl,
      })),
    });
  }

  const signalIds = [primaryLiqId, "sofr_iorb_spread_bps", "ofr_ficc_sponsored_repo", "ratio_vix_term", "crypto_stablecoin_mint_7d", "proxy_usdjpy"];
  const signals: CompiledFlowSignal[] = signalIds
    .map((id) => ledger.series[id])
    .filter((entry): entry is FrozenFlowSeriesEntry => Boolean(entry))
    .map((entry) => ({
      id: `sig_${entry.seriesId}`,
      pillar: entry.pillar,
      seriesId: entry.seriesId,
      label: zh ? entry.labelZh : entry.labelEn,
      direction: entry.latest.delta1w == null ? "flat" : entry.latest.delta1w > 0 ? "up" : entry.latest.delta1w < 0 ? "down" : "flat",
      value: entry.latest.value,
      formattedValue: formatFlowValue(entry.latest.value, entry.unit),
      unit: entry.unit,
      delta1w: entry.latest.delta1w,
      formattedDelta1w: formatFlowDelta(entry.latest.delta1w, entry.unit),
      pctRank3y: entry.latest.pctRank3y,
      obsDate: entry.latest.obsDate,
      basis: entry.basis,
      lagDays: entry.lagDays,
      status: entry.latest.status,
      interpretation: zh
        ? `最新观测 ${entry.latest.obsDate ?? "待更新"}，3 年分位 ${entry.latest.pctRank3y !== null ? `${Math.round(entry.latest.pctRank3y)}%` : "—"}`
        : `Latest obs ${entry.latest.obsDate ?? "pending"}, 3Y pct ${entry.latest.pctRank3y !== null ? `${Math.round(entry.latest.pctRank3y)}%` : "—"}`,
      sourceUrl: entry.sourceUrl,
    }));

  const allSeries = Object.values(ledger.series);
  const pillars = (Object.keys(CAPITAL_FLOW_PILLAR_META) as CapitalFlowPillar[]).map((pillar) => {
    const group = allSeries.filter((s) => s.pillar === pillar);
    return {
      pillar,
      label: zh ? CAPITAL_FLOW_PILLAR_META[pillar].labelZh : CAPITAL_FLOW_PILLAR_META[pillar].labelEn,
      observedCount: group.filter((s) => s.latest.status === "observed").length,
      totalCount: group.length,
    };
  });

  const observedSeriesCount = allSeries.filter((s) => s.latest.status === "observed").length;
  return {
    schemaVersion: "capital-flow-stage.v1",
    status: "telemetry_only",
    reportId: null,
    version: null,
    snapshotId: ledger.snapshotId,
    asOf: ledger.asOf,
    publishedAt: null,
    freshnessStatus: "valid",
    stylePreset: config.stylePreset,
    harnessConfigVersion,
    language: lang,
    regime: {
      status: ledger.regime,
      label: zh ? ledger.regimeLabelZh : ledger.regimeLabelEn,
      headline: zh
        ? `${ledger.regimeLabelZh}（实时硬账本遥测视图）`
        : `${ledger.regimeLabelEn} (Live Telemetry View)`,
      summary: zh
        ? `当前展示六维资金面硬账本实时观测（已采集 ${observedSeriesCount} 项指标，缺口 ${ledger.missingSeries.length} 项）。AI 深度研判尚未发布或正在队列中，已自动降级为确定性遥测舞台。`
        : `Displaying live six-pillar capital-flow telemetry (${observedSeriesCount} observed, ${ledger.missingSeries.length} missing). AI narrative synthesis is pending; showing deterministic telemetry stage.`,
      marketImpliedView: zh ? "等待 AI 研判分支联网检索机构共识与 Prime Book 仓位。" : "Pending AI synthesis of institutional consensus and Prime Book positioning.",
      variantPerception: zh ? "以下指标均来自公开官方与市场代理硬账本，未经过大模型插值。" : "All series below come directly from official and market-proxy ledgers without model interpolation.",
      whatChanged: ledger.anomalyTriggersHit.length
        ? ledger.anomalyTriggersHit.map((t) => (zh ? `触发异动阈值：${t}` : `Anomaly trigger hit: ${t}`))
        : [zh ? "已完成最新一轮六维数据源采集与分位重算。" : "Completed latest six-pillar telemetry ingestion and percentile computation."],
      keyTension: zh ? "关注 SOFR−IORB 利差、TGA 变动与杠杆基金期货头寸的共振。" : "Monitor SOFR-IORB spread, TGA cash shifts, and leveraged fund positioning.",
    },
    signals,
    blocks,
    coverage: {
      mode: "telemetry_only",
      observedSeriesCount,
      missingSeriesCount: ledger.missingSeries.length,
      missingSeries: ledger.missingSeries.map((m) => ({
        seriesId: m.seriesId,
        label: zh ? m.labelZh : m.labelEn,
        pillar: m.pillar,
        provider: m.provider,
        reason: m.reason,
      })),
      pillars,
    },
    provenance: {
      ledgerVersionHash: ledger.versionHash,
      sources: [],
    },
  };
}
