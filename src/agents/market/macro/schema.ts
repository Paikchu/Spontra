import { z } from "zod";

export const macroHarnessConfigSchema = z.object({
  enabled: z.boolean(),
  telemetrySyncIntervalMinutes: z.number().int().min(30).max(1440),
  researchCadenceHours: z.number().int().min(24).max(720),
  researchCooldownHours: z.number().int().min(24).max(720),
  anomalyTrigger: z.object({
    enabled: z.boolean(),
    ust10y5dChangeBpsThreshold: z.number().min(10).max(150),
    hyOas5dChangeBpsThreshold: z.number().min(20).max(400),
    vixThreshold: z.number().min(15).max(80),
    zScoreThreshold: z.number().min(1.5).max(5),
    minCorroboratingPillars: z.number().int().min(1).max(8),
    netLiquidity4wChangeBnThreshold: z.number().min(20).max(500),
    sofrIorbSpreadBpsThreshold: z.number().min(2).max(50),
    vixTermRatioThreshold: z.number().min(0.95).max(1.5),
    curve10y2yInversionBpsThreshold: z.number().min(-100).max(50),
    curve10y3mInversionBpsThreshold: z.number().min(-100).max(50),
    curveDeepInversionBpsThreshold: z.number().min(-200).max(0),
    sahmRuleThresholdPp: z.number().min(0.2).max(1.5),
    realRate10yThresholdPct: z.number().min(1.0).max(5.0),
    corePceAlertPct: z.number().min(2.0).max(6.0),
  }),
  materialityGate: z.object({
    enabled: z.boolean(),
    riskFree10yBps: z.number().min(10).max(200),
    impliedErpBps: z.number().min(10).max(200),
    hyOasBps: z.number().min(20).max(500),
    longRunNominalGrowthBps: z.number().min(10).max(200),
    curveSlopeBps: z.number().min(10).max(150),
    invalidateOnRegimeFlip: z.boolean(),
    invalidateOnCurveInversionFlip: z.boolean(),
    invalidateClaimIds: z.array(z.string().min(1)).max(20),
  }),
  providers: z.object({
    treasuryCurveEnabled: z.boolean(),
    treasuryFiscalEnabled: z.boolean(),
    nyfedEnabled: z.boolean(),
    fredEnabled: z.boolean(),
    ofrEnabled: z.boolean(),
    cftcEnabled: z.boolean(),
    defillamaEnabled: z.boolean(),
    yahooFallbackEnabled: z.boolean(),
  }),
  webResearch: z.object({
    maxSearches: z.number().int().min(2).max(25),
    maxWebReads: z.number().int().min(1).max(15),
    allowedDomains: z.array(z.string().min(3)).max(30),
  }),
  valuationOverrides: z.object({
    researchedErp: z.object({
      value: z.number().min(0.02).max(0.12),
      asOf: z.string().min(4),
      source: z.string().min(2),
      rationale: z.string().min(4),
    }).nullable(),
  }),
});

export const macroSyncRequestSchema = z.object({
  forceResearch: z.boolean().optional(),
});

export const macroTriggerResearchRequestSchema = z.object({
  reason: z.string().min(2).max(200).optional(),
  force: z.boolean().optional(),
});

export const macroSeriesToggleRequestSchema = z.object({
  enabled: z.boolean(),
});

export const macroHarnessPatchSchema = macroHarnessConfigSchema.partial().extend({
  anomalyTrigger: macroHarnessConfigSchema.shape.anomalyTrigger.partial().optional(),
  materialityGate: macroHarnessConfigSchema.shape.materialityGate.partial().optional(),
  providers: macroHarnessConfigSchema.shape.providers.partial().optional(),
  webResearch: macroHarnessConfigSchema.shape.webResearch.partial().optional(),
  valuationOverrides: macroHarnessConfigSchema.shape.valuationOverrides.partial().optional(),
});
