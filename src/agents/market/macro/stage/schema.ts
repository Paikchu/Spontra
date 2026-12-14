import { z } from "zod";
import { MACRO_PILLARS, MACRO_SIGNAL_CATEGORIES } from "../contract.ts";

const chartBlockSchema = z.object({
  type: z.literal("chart"),
  id: z.string().min(1),
  titleZh: z.string().min(1),
  titleEn: z.string().min(1),
  chartKind: z.enum(["line", "bar"]),
  seriesIds: z.array(z.string().min(1)).min(1).max(3),
});

const stageBlockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("macro_signals"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    subtitleZh: z.string().optional(),
    subtitleEn: z.string().optional(),
    categories: z.array(z.enum(MACRO_SIGNAL_CATEGORIES)).optional(),
    activeOnly: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("valuation_anchors"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    subtitleZh: z.string().optional(),
    subtitleEn: z.string().optional(),
  }),
  z.object({
    type: z.literal("yield_curve"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    noteZh: z.string().min(1),
    noteEn: z.string().min(1),
  }),
  chartBlockSchema,
  z.object({
    type: z.literal("macro_matrix"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    pillars: z.array(z.enum(MACRO_PILLARS)).optional(),
  }),
  z.object({
    type: z.literal("scenario_watch"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
  }),
  z.object({
    type: z.literal("transmission_map"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    links: z.array(z.object({
      macroDriverZh: z.string().min(1),
      macroDriverEn: z.string().min(1),
      transmissionChannelZh: z.string().min(1),
      transmissionChannelEn: z.string().min(1),
      valuationParameterZh: z.string().min(1),
      valuationParameterEn: z.string().min(1),
      direction: z.enum(["tightening", "easing", "mixed"]),
      magnitudeNoteZh: z.string().min(1),
      magnitudeNoteEn: z.string().min(1),
    })).min(1).max(8),
  }),
  z.object({
    type: z.literal("web_intel_brief"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    items: z.array(z.object({
      title: z.string().min(1),
      source: z.string().min(1),
      url: z.string().url(),
      publishedAt: z.string().optional(),
      takeawayZh: z.string().min(1),
      takeawayEn: z.string().min(1),
      impactZh: z.string().min(1),
      impactEn: z.string().min(1),
    })).min(1).max(8),
  }),
  z.object({
    type: z.literal("claim_brief"),
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    claimIds: z.array(z.string().min(1)).min(1).max(12),
  }),
]);

export const macroStageSpecSchema = z.object({
  schemaVersion: z.literal("macro-stage-spec.v1"),
  snapshotId: z.string().min(1),
  tabs: z.array(z.object({
    id: z.string().min(1),
    titleZh: z.string().min(1),
    titleEn: z.string().min(1),
    subtitleZh: z.string().min(1),
    subtitleEn: z.string().min(1),
    blocks: z.array(stageBlockSchema).min(1).max(8),
  })).min(2).max(5),
});
