export const MACRO_PILLARS = [
  "growth",
  "inflation",
  "rates",
  "credit",
  "fx_commodities",
  "policy",
  "liquidity",
  "positioning",
] as const;

export type MacroPillar = (typeof MACRO_PILLARS)[number];

export const MACRO_LIQUIDITY_REGIMES = [
  "risk_on_easing",
  "neutral_mixed",
  "tightening_fragile",
  "deleveraging_stress",
  "unavailable",
] as const;

export type MacroLiquidityRegime = (typeof MACRO_LIQUIDITY_REGIMES)[number];

export const MACRO_REGIMES = [
  "goldilocks",
  "reflation",
  "stagflation",
  "recession_risk",
  "neutral_transition",
] as const;

export type MacroRegime = (typeof MACRO_REGIMES)[number];

export const MACRO_SERIES_TIERS = ["core", "derived", "market_proxy"] as const;
export type MacroSeriesTier = (typeof MACRO_SERIES_TIERS)[number];

export const MACRO_CANONICAL_CLAIM_IDS = [
  "macro_growth_trend",
  "macro_inflation_trend",
  "macro_rates_curve",
  "macro_yield_curve_signal",
  "macro_credit_spreads",
  "macro_fx_commodities",
  "macro_policy_stance",
  "macro_liquidity_plumbing",
  "macro_leverage_positioning",
  "macro_valuation_discount_anchor",
  "macro_valuation_terminal_anchor",
  "macro_valuation_scenario_bridge",
] as const;

export const MACRO_SIGNAL_CATEGORIES = [
  "yield_curve",
  "credit_stress",
  "real_rates",
  "liquidity",
  "inflation",
  "growth_labor",
  "volatility_positioning",
] as const;

export type MacroSignalCategory = (typeof MACRO_SIGNAL_CATEGORIES)[number];

export const MACRO_SIGNAL_SEVERITIES = ["normal", "watch", "alert", "critical"] as const;
export type MacroSignalSeverity = (typeof MACRO_SIGNAL_SEVERITIES)[number];

export type MacroSignalTransition =
  | "new"
  | "escalated"
  | "persisting"
  | "uninverted"
  | "eased"
  | "steady";

export type MacroValuationChannel =
  | "risk_free"
  | "erp"
  | "cost_of_debt"
  | "terminal_growth"
  | "earnings_cyclicality"
  | "multiple_duration";

export const MACRO_YIELD_CURVE_STATUSES = [
  "normal",
  "flat",
  "inverted_partial",
  "inverted_broad",
  "deeply_inverted",
  "bull_steepening_uninvert",
] as const;

export type MacroYieldCurveStatus = (typeof MACRO_YIELD_CURVE_STATUSES)[number];

export type MacroYieldCurveDynamics =
  | "bear_flattening"
  | "bull_flattening"
  | "bear_steepening"
  | "bull_steepening"
  | "parallel_shift"
  | "stable";

export type MacroYieldCurveSpreadPoint = {
  pair: "10Y-2Y" | "10Y-3M" | "30Y-2Y" | "2Y-3M";
  seriesId: string;
  spreadBps: number | null;
  prevSpreadBps: number | null;
  delta5dBps: number | null;
  isInverted: boolean;
  consecutiveInvertedDays: number;
  min90dBps: number | null;
};

export type MacroYieldCurveAnalysis = {
  status: MacroYieldCurveStatus;
  isInverted: boolean;
  justInverted: boolean;
  justUninverted: boolean;
  inversionDepthBps: number | null;
  inversionDurationDays: number;
  curveDynamics: MacroYieldCurveDynamics;
  spreads: MacroYieldCurveSpreadPoint[];
  headlineZh: string;
  headlineEn: string;
  whatItMeansZh: string;
  whatItMeansEn: string;
  portfolioImpactZh: string;
  portfolioImpactEn: string;
  valuationImpactZh: string;
  valuationImpactEn: string;
};

export type MacroSignalMetric = {
  labelZh: string;
  labelEn: string;
  value: string;
  seriesId?: string | null;
};

export type MacroSignal = {
  signalId: string;
  monitorKey: string;
  category: MacroSignalCategory;
  pillar: MacroPillar;
  severity: MacroSignalSeverity;
  active: boolean;
  transition: MacroSignalTransition;
  asOf: string;
  /** Signed five-day change in the nominal 10Y Treasury yield, in basis points. */
  nominal10yChangeBps?: number | null;
  /** Direction only when the five-day change reaches the configured threshold. */
  nominal10yShock?: "up" | "down" | null;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  whatItMeansZh: string;
  whatItMeansEn: string;
  portfolioImpactZh: string;
  portfolioImpactEn: string;
  valuationImpactZh: string;
  valuationImpactEn: string;
  invalidationConditionZh: string;
  invalidationConditionEn: string;
  metrics: MacroSignalMetric[];
  relatedSeriesIds: string[];
  valuationChannels: MacroValuationChannel[];
  portfolioStance: "defensive" | "cautious" | "neutral" | "opportunistic";
};

export type MacroSignalSummary = Pick<
  MacroSignal,
  | "signalId"
  | "monitorKey"
  | "category"
  | "pillar"
  | "severity"
  | "transition"
  | "nominal10yChangeBps"
  | "nominal10yShock"
  | "titleZh"
  | "titleEn"
  | "summaryZh"
  | "summaryEn"
  | "whatItMeansZh"
  | "whatItMeansEn"
  | "portfolioImpactZh"
  | "portfolioImpactEn"
  | "valuationImpactZh"
  | "valuationImpactEn"
  | "valuationChannels"
  | "portfolioStance"
>;
export type MacroYieldCurvePoint = {
  tenor: "3m" | "6m" | "1y" | "2y" | "5y" | "10y" | "20y" | "30y";
  label: string;
  yieldPct: number;
  decimal: number;
};

export type MacroValuationScenarioBridgeItem = {
  id: "upside" | "base" | "downside";
  labelEn: string;
  labelZh: string;
  probability: number;
  rfDeltaBps: number;
  erpDeltaBps: number;
  growthDeltaBps: number;
  waccShiftBps: number;
  summaryEn: string;
  summaryZh: string;
};

export type MacroStressShockSpec = {
  id: string;
  labelEn: string;
  labelZh: string;
  rfDeltaBps: number;
  erpDeltaBps: number;
  hyOasDeltaBps: number;
  growthDeltaBps: number;
};

export type MacroValuationPack = {
  schemaVersion: "macro-valuation-pack.v1";
  snapshotId: string;
  asOf: string;
  regime: MacroRegime;
  regimeConfidence: number;
  materialAnchorHash: string;
  discountAnchors: {
    riskFree10y: number | null;
    realRate10y: number | null;
    breakeven10y: number | null;
    inflation5y5y: number | null;
    curveSlope10y2yBps: number | null;
    curveSlope10y3mBps: number | null;
    curveSlope30y2yBps?: number | null;
    curveSlope2y3mBps?: number | null;
    impliedErp: number;
    erpSource: "deterministic_macro" | "researched_override" | "fallback";
    igOasBps: number | null;
    bbbOasBps: number | null;
    hyOasBps: number | null;
    policyRateBps: number | null;
    effectiveCostOfDebtAnchor: number | null;
    waccSpreadSignal: "tightening" | "neutral" | "widening";
    yieldCurve: MacroYieldCurvePoint[];
    yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  };
  growthAnchors: {
    longRunRealGdp: number | null;
    longRunInflation: number | null;
    longRunNominalGrowth: number;
    terminalGrowthCeiling: number;
    corporateProfitShareRegime: "expanding" | "stable" | "compressing";
  };
  scenarioBridge: {
    upside: MacroValuationScenarioBridgeItem;
    base: MacroValuationScenarioBridgeItem;
    downside: MacroValuationScenarioBridgeItem;
  };
  stressShocks: MacroStressShockSpec[];
  activeSignals?: MacroSignalSummary[];
  provenance: {
    claimIds: string[];
    ledgerHash: string;
    sourceReportId: string | null;
    sourceVersion: string | null;
  };
};

export type MacroMaterialityDiff = {
  isMaterial: boolean;
  reasons: string[];
  rf10yDeltaBps: number | null;
  erpDeltaBps: number | null;
  hyOasDeltaBps: number | null;
  nominalGrowthDeltaBps: number | null;
  curveSlope10y2yDeltaBps?: number | null;
  curveInversionFlipped?: boolean;
  regimeFlipped: boolean;
  invalidateClaimIds: string[];
};

export type MacroAnomalySignal = {
  seriesId: string;
  pillar: MacroPillar;
  reason: string;
  severity: "watch" | "trigger";
  value: number;
  threshold: number;
  deltaAbs: number | null;
  zScore3y: number | null;
};

export type MacroSeriesDefinition = {
  seriesId: string;
  pillar: MacroPillar;
  tier: MacroSeriesTier;
  titleEn: string;
  titleZh: string;
  unit: string;
  frequency: "daily" | "weekly" | "monthly" | "quarterly";
  sourceName: string;
  sourceSeriesCode: string;
  sourceUrl: string;
  isDerived?: boolean;
  provider: "treasury_curve" | "treasury_fiscal" | "nyfed" | "fred" | "ofr" | "cftc" | "defillama" | "yahoo_fallback" | "derived";
  providerRef: string;
  displayScale?: number;
};

export type MacroSeriesRow = {
  seriesId: string;
  pillar: MacroPillar;
  tier: MacroSeriesTier;
  titleEn: string;
  titleZh: string;
  unit: string;
  frequency: string;
  sourceName: string;
  sourceSeriesCode: string;
  sourceUrl: string;
  isDerived: boolean;
  enabled: boolean;
  latestDate: string | null;
  latestValue: number | null;
  prevValue: number | null;
  deltaAbs: number | null;
  deltaPct: number | null;
  zScore3y: number | null;
  pctRank3y: number | null;
  status: "ok" | "pending" | "stale" | "error";
  lastError: string | null;
  updatedAt: string;
};

export type MacroSnapshotSummary = {
  snapshotId: string;
  ledgerHash: string;
  materialAnchorHash: string;
  asOf: string;
  regime: MacroRegime;
  regimeConfidence: number;
  liquidityRegime?: MacroLiquidityRegime;
  liquiditySummary?: {
    netLiquidityUsdBn: number | null;
    netLiquidityDelta4wBn: number | null;
    tgaPlusRrpDrainUsdBn: number | null;
    sofrIorbSpreadBps: number | null;
    vixTermRatio: number | null;
    stablecoinMcapUsdBn: number | null;
    stablecoinMint7dUsdBn: number | null;
  };
  pillarScores: Record<MacroPillar, {
    score: number;
    stance: "supportive" | "neutral" | "headwind";
    headlineEn: string;
    headlineZh: string;
  }>;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  signals?: MacroSignal[];
  anomalies: MacroAnomalySignal[];
  highlights: Array<{
    seriesId: string;
    pillar: MacroPillar;
    titleEn: string;
    titleZh: string;
    unit: string;
    latestDate: string | null;
    latestValue: number | null;
    deltaAbs: number | null;
    zScore3y: number | null;
  }>;
  stageReportId: string | null;
  stageVersion: string | null;
  createdAt: string;
};

export type MacroHarnessConfig = {
  enabled: boolean;
  telemetrySyncIntervalMinutes: number;
  researchCadenceHours: number;
  researchCooldownHours: number;
  anomalyTrigger: {
    enabled: boolean;
    ust10y5dChangeBpsThreshold: number;
    hyOas5dChangeBpsThreshold: number;
    vixThreshold: number;
    zScoreThreshold: number;
    minCorroboratingPillars: number;
    netLiquidity4wChangeBnThreshold: number;
    sofrIorbSpreadBpsThreshold: number;
    vixTermRatioThreshold: number;
    curve10y2yInversionBpsThreshold: number;
    curve10y3mInversionBpsThreshold: number;
    curveDeepInversionBpsThreshold: number;
    sahmRuleThresholdPp: number;
    realRate10yThresholdPct: number;
    corePceAlertPct: number;
  };
  materialityGate: {
    enabled: boolean;
    riskFree10yBps: number;
    impliedErpBps: number;
    hyOasBps: number;
    longRunNominalGrowthBps: number;
    curveSlopeBps: number;
    invalidateOnRegimeFlip: boolean;
    invalidateOnCurveInversionFlip: boolean;
    invalidateClaimIds: string[];
  };
  providers: {
    treasuryCurveEnabled: boolean;
    treasuryFiscalEnabled: boolean;
    nyfedEnabled: boolean;
    fredEnabled: boolean;
    ofrEnabled: boolean;
    cftcEnabled: boolean;
    defillamaEnabled: boolean;
    yahooFallbackEnabled: boolean;
  };
  webResearch: {
    maxSearches: number;
    maxWebReads: number;
    allowedDomains: string[];
  };
  valuationOverrides: {
    researchedErp: {
      value: number;
      asOf: string;
      source: string;
      rationale: string;
    } | null;
  };
};

export type MacroSyncRunRecord = {
  runId: string;
  triggerType: string;
  status: string;
  seriesSynced: number;
  pointsUpserted: number;
  anomalies: MacroAnomalySignal[];
  snapshotId: string | null;
  scheduledReportId: string | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
};

export type MacroSeriesDetailResponse = {
  series: MacroSeriesRow;
  points: Array<{ date: string; value: number }>;
  stats: {
    min: number | null;
    max: number | null;
    mean: number | null;
    zScore3y: number | null;
    pctRank3y: number | null;
  };
};

export type MacroSeriesPointsRange = "1m" | "3m" | "1y" | "3y";

export type MacroAdminSeriesPointsResponse = {
  range: MacroSeriesPointsRange;
  generatedAt: string;
  effectiveRangeBySeries: Record<string, MacroSeriesPointsRange>;
  pointsBySeries: Record<string, Array<{ date: string; value: number }>>;
};

export type MacroAdminStatusResponse = {
  config: MacroHarnessConfig;
  latestSnapshot: MacroSnapshotSummary | null;
  valuationPack: MacroValuationPack | null;
  series: MacroSeriesRow[];
  recentRuns: MacroSyncRunRecord[];
  latestReport: {
    reportId: string;
    currentVersion: string | null;
    latestVersion: string | null;
    latestState: string | null;
    updatedAt: string;
  } | null;
};
