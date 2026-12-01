import { z } from "zod";
import {
  capitalFlowChartTypeSchema,
  capitalFlowPillarSchema,
  capitalFlowRegimeStatusSchema,
  capitalFlowSeriesRangeSchema,
  capitalFlowStylePresetSchema,
  flowBasisSchema,
} from "../schema.ts";

const text = z.string().trim().min(1);
const id = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const capitalFlowChartSeriesSpecSchema = z.object({
  seriesId: id,
  label: text.max(60).optional(),
  axis: z.enum(["left", "right"]).optional(),
  colorToken: z.enum(["primary", "secondary", "up", "loss", "muted", "amber", "violet"]).optional(),
  transform: z.enum(["value", "delta_1w", "delta_4w", "pct_rank_3y", "zscore_1y"]).optional(),
});

export const capitalFlowChartSpecSchema = z.object({
  kind: z.literal("chart"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  chartType: capitalFlowChartTypeSchema,
  range: capitalFlowSeriesRangeSchema,
  span: z.enum(["full", "half"]).default("full"),
  series: z.array(capitalFlowChartSeriesSpecSchema).min(1).max(6),
  bands: z.array(z.object({ fromDate: date, toDate: date, label: text.max(60) })).max(4).optional(),
  annotations: z.array(z.object({ seriesId: id, point: text.max(32), textTemplate: text.max(120) })).max(8).optional(),
  footerNote: text.max(180).optional(),
});

export const leverageScorecardBlockSpecSchema = z.object({
  kind: z.literal("leverage_scorecard"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  items: z.array(z.object({
    seriesId: id.optional(),
    label: text.max(80),
    valueTemplate: text.max(80).optional(),
    status: z.enum(["elevated", "normal", "compressed", "missing"]),
    basis: flowBasisSchema,
    note: text.max(240),
    sourceId: id.optional(),
  })).min(1).max(12),
});

export const webIntelBriefBlockSpecSchema = z.object({
  kind: z.literal("web_intel_brief"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  cards: z.array(z.object({
    id,
    institution: text.max(80),
    publishedAt: text.max(40),
    topic: text.max(80),
    metricLabel: text.max(80),
    metricValueText: text.max(80),
    takeaway: text.max(360),
    sourceId: id,
  })).min(1).max(12),
});

export const flowMatrixBlockSpecSchema = z.object({
  kind: z.literal("flow_matrix"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  rows: z.array(z.object({
    id,
    seriesId: id,
    label: text.max(80).optional(),
    group: text.max(40).optional(),
  })).min(1).max(24),
});

export const positioningGaugeBlockSpecSchema = z.object({
  kind: z.literal("positioning_gauge"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  items: z.array(z.object({
    seriesId: id,
    label: text.max(80).optional(),
    extremeHighLabel: text.max(40).optional(),
    extremeLowLabel: text.max(40).optional(),
  })).min(1).max(16),
});

export const corporateTapeBlockSpecSchema = z.object({
  kind: z.literal("corporate_tape"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  subtitle: text.max(180).optional(),
  items: z.array(z.object({
    ticker: z.string().trim().regex(/^[A-Z0-9.-]{1,12}$/),
    companyName: text.max(80).optional(),
    eventKind: z.enum(["insider_buy", "insider_sell", "buyback", "offering", "cross_border"]),
    headline: text.max(160),
    metricText: text.max(80),
    eventDate: date,
    seriesId: id.optional(),
    sourceId: id.optional(),
  })).min(1).max(20),
});

export const claimBriefBlockSpecSchema = z.object({
  kind: z.literal("claim_brief"),
  id,
  pillar: capitalFlowPillarSchema,
  title: text.max(120),
  claimIds: z.array(id).min(1).max(12),
});

export const scenarioWatchBlockSpecSchema = z.object({
  kind: z.literal("scenario_watch"),
  id,
  pillar: capitalFlowPillarSchema.optional(),
  title: text.max(120),
  scenarios: z.array(z.object({
    name: z.enum(["downside", "base", "upside"]),
    triggerSeriesId: id.optional(),
    triggerCondition: text.max(240),
    probabilityText: text.max(40).optional(),
    transmission: text.max(360),
    assetsAffected: z.array(text.max(40)).min(1).max(10),
  })).min(1).max(3),
});

export const capitalFlowStageBlockSpecSchema = z.discriminatedUnion("kind", [
  capitalFlowChartSpecSchema,
  leverageScorecardBlockSpecSchema,
  webIntelBriefBlockSpecSchema,
  flowMatrixBlockSpecSchema,
  positioningGaugeBlockSpecSchema,
  corporateTapeBlockSpecSchema,
  claimBriefBlockSpecSchema,
  scenarioWatchBlockSpecSchema,
]);

export const capitalFlowSignalSpecSchema = z.object({
  id,
  pillar: capitalFlowPillarSchema,
  seriesId: id,
  label: text.max(80),
  direction: z.enum(["up", "down", "flat", "stress"]),
  interpretation: text.max(200),
});

export const capitalFlowStageSpecSchema = z.object({
  stylePreset: capitalFlowStylePresetSchema.optional(),
  regime: z.object({
    status: capitalFlowRegimeStatusSchema,
    label: text.max(80),
    headline: text.max(180),
    summary: text.max(900),
    marketImpliedView: text.max(500),
    variantPerception: text.max(500),
    whatChanged: z.array(text.max(240)).min(1).max(6),
    keyTension: text.max(320),
  }),
  signals: z.array(capitalFlowSignalSpecSchema).min(1).max(12),
  blocks: z.array(capitalFlowStageBlockSpecSchema).min(1).max(20),
});
