import { z } from "zod";
import { AI_EFFORTS } from "../../../ai/models.ts";
import {
  CAPITAL_FLOW_CHART_TYPES,
  CAPITAL_FLOW_PILLARS,
  CAPITAL_FLOW_REGIME_STATUSES,
  CAPITAL_FLOW_SERIES_RANGES,
  CAPITAL_FLOW_STYLE_PRESETS,
  FLOW_BASES,
} from "./contract.ts";

export const capitalFlowPillarSchema = z.enum(CAPITAL_FLOW_PILLARS);
export const flowBasisSchema = z.enum(FLOW_BASES);
export const capitalFlowFrequencySchema = z.enum(["daily", "weekly", "monthly", "quarterly", "event"]);
export const capitalFlowSeriesRangeSchema = z.enum(CAPITAL_FLOW_SERIES_RANGES);
export const capitalFlowStylePresetSchema = z.enum(CAPITAL_FLOW_STYLE_PRESETS);
export const capitalFlowRegimeStatusSchema = z.enum(CAPITAL_FLOW_REGIME_STATUSES);
export const capitalFlowChartTypeSchema = z.enum(CAPITAL_FLOW_CHART_TYPES);

export const capitalFlowHarnessConfigSchema = z.object({
  stylePreset: capitalFlowStylePresetSchema,
  layout: z.object({
    minBlocks: z.number().int().min(2).max(16),
    maxBlocks: z.number().int().min(3).max(20),
    minCharts: z.number().int().min(1).max(8),
    maxCharts: z.number().int().min(1).max(10),
    maxSignals: z.number().int().min(2).max(12),
    maxWebIntelCards: z.number().int().min(1).max(12),
    maxSeriesPerChart: z.number().int().min(1).max(6),
    maxAnnotationsPerChart: z.number().int().min(0).max(8),
  }).refine(layout => layout.minBlocks <= layout.maxBlocks && layout.minCharts <= layout.maxCharts, {
    message: "layout min values cannot exceed max values",
  }),
  requiredPillars: z.array(capitalFlowPillarSchema).min(1).max(6),
  requireCrossAssetLinkage: z.boolean(),
  charts: z.object({
    allowedTypes: z.array(capitalFlowChartTypeSchema).min(1),
    forbidLiteralNumbersInTitles: z.boolean(),
  }),
  webResearch: z.object({
    enabled: z.boolean(),
    maxSearchesPerBranch: z.number().int().min(0).max(20),
    maxWebReadsPerBranch: z.number().int().min(0).max(25),
    allowedDomains: z.array(z.string().trim().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).min(1).max(50),
    mandatoryTopics: z.array(z.string().trim().min(2).max(120)).min(1).max(20),
  }),
  publishing: z.object({
    autoPublishEnabled: z.boolean(),
    scheduleCadence: z.enum(["daily", "twice_weekly", "weekly"]),
    cooldownHours: z.number().int().min(1).max(336),
    anomalyTriggers: z.object({
      netLiquidityDelta4wBnThreshold: z.number().positive().max(2000),
      sofrIorbSpreadBpsThreshold: z.number().positive().max(200),
      hyOasDelta1wBpsThreshold: z.number().positive().max(500),
      vixTermInversionThreshold: z.number().positive().max(2),
      stablecoinMint7dPctThreshold: z.number().positive().max(50),
    }),
  }),
});

export const capitalFlowSyncRequestSchema = z.object({
  trigger: z.enum(["manual", "cron"]).default("manual"),
  pillars: z.array(capitalFlowPillarSchema).optional(),
});

export const capitalFlowSeriesToggleSchema = z.object({
  enabled: z.boolean(),
});

export const capitalFlowTriggerRunSchema = z.object({
  reportId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/).default("capital-flow-global"),
  asOf: z.string().datetime({ offset: true }).optional(),
  language: z.enum(["zh-CN", "en"]).default("zh-CN"),
  model: z.string().min(1).max(80).optional(),
  effort: z.enum(AI_EFFORTS).optional(),
  providerId: z.string().min(1).max(64).optional(),
  question: z.string().min(10).max(12000).optional(),
});
