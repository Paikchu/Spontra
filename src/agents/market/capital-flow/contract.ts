import type { ResearchFreshness, PublicReportSummary } from "../shared/contract.ts";

export type CapitalFlowHorizon = "daily" | "weekly" | "monthly" | "quarterly";

export type MarketLiquidityIndicator = {
  indicatorId: string;
  label: string;
  value: number | null;
  unit: string;
  asOf: string;
  signal: "tightening" | "neutral" | "easing" | "unknown";
  sourceUri: string;
};

export type SectorFlowMetric = {
  sectorId: string;
  horizon: CapitalFlowHorizon;
  netFlowAmount: number | null;
  currency: string;
  positioningPercentile: number | null;
  asOf: string;
};

export type CapitalFlowReport = {
  schemaVersion: "market-capital-flow.v1";
  reportId: string;
  asOf: string;
  status: "ready" | "unavailable" | "planned";
  liquidityIndicators: MarketLiquidityIndicator[];
  sectorFlows: SectorFlowMetric[];
  summary: string;
};

export const CAPITAL_FLOW_PILLARS = [
  "liquidity_plumbing",
  "hedge_fund_leverage",
  "equity_sector_rotation",
  "commodities",
  "crypto_liquidity",
  "corporate_cross_border",
] as const;

export type CapitalFlowPillar = (typeof CAPITAL_FLOW_PILLARS)[number];

export const FLOW_BASES = [
  "liquidity",
  "hf_leverage",
  "official_flow",
  "positioning",
  "market_proxy",
  "corporate_flow",
  "web_intel",
] as const;

export type FlowBasis = (typeof FLOW_BASES)[number];

export type CapitalFlowFrequency = "daily" | "weekly" | "monthly" | "quarterly" | "event";

export const CAPITAL_FLOW_SERIES_RANGES = ["1m", "3m", "6m", "1y", "3y", "5y"] as const;
export type CapitalFlowSeriesRange = (typeof CAPITAL_FLOW_SERIES_RANGES)[number];

export const CAPITAL_FLOW_STYLE_PRESETS = [
  "institutional_minimal",
  "macro_desk_dense",
  "executive_brief",
] as const;
export type CapitalFlowStylePreset = (typeof CAPITAL_FLOW_STYLE_PRESETS)[number];

export const CAPITAL_FLOW_REGIME_STATUSES = [
  "risk_on_easing",
  "neutral_mixed",
  "tightening_fragile",
  "deleveraging_stress",
  "unavailable",
] as const;
export type CapitalFlowRegimeStatus = (typeof CAPITAL_FLOW_REGIME_STATUSES)[number];

export const CAPITAL_FLOW_CHART_TYPES = [
  "line",
  "area",
  "stacked_area",
  "bar",
  "dual_axis",
  "waterfall",
  "percentile_gauge",
  "spread_band",
] as const;
export type CapitalFlowChartType = (typeof CAPITAL_FLOW_CHART_TYPES)[number];

export type CapitalFlowSeriesDefinition = {
  seriesId: string;
  pillar: CapitalFlowPillar;
  basis: FlowBasis;
  provider: string;
  labelZh: string;
  labelEn: string;
  unit: string;
  currency: string | null;
  frequency: CapitalFlowFrequency;
  lagDays: number;
  sourceUrl: string;
  definition: string;
  isPaidOptional?: boolean;
  componentSeriesIds?: string[];
};

export type CapitalFlowPoint = {
  seriesId: string;
  obsDate: string;
  value: number | null;
  status: "observed" | "missing";
  delta1w: number | null;
  delta4w: number | null;
  delta13w: number | null;
  pctRank3y: number | null;
  zscore1y: number | null;
  r2RawKey: string | null;
  contentHash: string | null;
  availableAt: string;
  collectedAt: string;
};

export type CapitalFlowSeriesLatest = {
  obsDate: string | null;
  value: number | null;
  formattedValue: string | null;
  status: "observed" | "missing";
  delta1w: number | null;
  delta4w: number | null;
  delta13w: number | null;
  pctRank3y: number | null;
  zscore1y: number | null;
};

export type CapitalFlowCorporatePulseItem = {
  id: string;
  ticker: string;
  eventKind: "insider_buy" | "insider_sell" | "buyback" | "offering" | "cross_border";
  headline: string;
  metricText: string;
  valueUsd: number | null;
  eventDate: string;
  sourceUrl: string | null;
};

export type FrozenFlowSeriesEntry = CapitalFlowSeriesDefinition & {
  enabled: boolean;
  latest: CapitalFlowSeriesLatest;
  history: Array<{
    obsDate: string;
    value: number | null;
    status: "observed" | "missing";
    delta1w: number | null;
    delta4w: number | null;
    delta13w: number | null;
    pctRank3y: number | null;
    zscore1y: number | null;
  }>;
  lastFetchedAt: string | null;
  lastError: string | null;
};

export type FrozenFlowLedger = {
  schemaVersion: "capital-flow-ledger.v1";
  snapshotId: string;
  asOf: string;
  versionHash: string;
  regime: CapitalFlowRegimeStatus;
  regimeLabelZh: string;
  regimeLabelEn: string;
  series: Record<string, FrozenFlowSeriesEntry>;
  corporatePulse: CapitalFlowCorporatePulseItem[];
  anomalyTriggersHit: string[];
  missingSeries: Array<{
    seriesId: string;
    pillar: CapitalFlowPillar;
    provider: string;
    labelZh: string;
    labelEn: string;
    reason: string;
  }>;
};

export type CapitalFlowHarnessConfig = {
  stylePreset: CapitalFlowStylePreset;
  layout: {
    minBlocks: number;
    maxBlocks: number;
    minCharts: number;
    maxCharts: number;
    maxSignals: number;
    maxWebIntelCards: number;
    maxSeriesPerChart: number;
    maxAnnotationsPerChart: number;
  };
  requiredPillars: CapitalFlowPillar[];
  requireCrossAssetLinkage: boolean;
  charts: {
    allowedTypes: CapitalFlowChartType[];
    forbidLiteralNumbersInTitles: boolean;
  };
  webResearch: {
    enabled: boolean;
    maxSearchesPerBranch: number;
    maxWebReadsPerBranch: number;
    allowedDomains: string[];
    mandatoryTopics: string[];
  };
  publishing: {
    autoPublishEnabled: boolean;
    scheduleCadence: "daily" | "twice_weekly" | "weekly";
    cooldownHours: number;
    anomalyTriggers: {
      netLiquidityDelta4wBnThreshold: number;
      sofrIorbSpreadBpsThreshold: number;
      hyOasDelta1wBpsThreshold: number;
      vixTermInversionThreshold: number;
      stablecoinMint7dPctThreshold: number;
    };
  };
};

export type CapitalFlowHarnessConfigRecord = {
  version: number;
  config: CapitalFlowHarnessConfig;
  updatedBy: string;
  updatedAt: string;
};

export type CapitalFlowSnapshotSummary = {
  snapshotId: string;
  asOf: string;
  versionHash: string;
  regime: CapitalFlowRegimeStatus;
  ledgerR2Key: string;
  stageReportId: string | null;
  stageVersion: string | null;
  stageR2Key: string | null;
  harnessConfigVersion: number;
  freshness: ResearchFreshness;
  summary: {
    observedCount: number;
    missingCount: number;
    anomalyTriggersHit: string[];
    netLiquidityUsdBn: number | null;
    sofrIorbBps: number | null;
    stablecoinMcapUsdBn: number | null;
  };
  publishedAt: string | null;
  createdAt: string;
};

export type CapitalFlowSyncRun = {
  syncId: string;
  triggerKind: string;
  status: "running" | "completed" | "partial" | "failed";
  seriesAttempted: number;
  seriesObserved: number;
  seriesMissing: number;
  errors: Array<{ seriesId?: string; provider: string; message: string }>;
  snapshotId: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type CapitalFlowSyncResult = {
  syncId: string;
  status: "completed" | "partial" | "failed";
  snapshotId: string | null;
  versionHash: string | null;
  seriesAttempted: number;
  seriesObserved: number;
  seriesMissing: number;
  errors: Array<{ seriesId?: string; provider: string; message: string }>;
  anomalyTriggered: string[];
};

export type CapitalFlowSeriesStatus = CapitalFlowSeriesDefinition & {
  enabled: boolean;
  isPaidOptional: boolean;
  providerConfigured: boolean;
  lastFetchedAt: string | null;
  lastObservationDate: string | null;
  lastError: string | null;
  updatedAt: string;
  latest: CapitalFlowSeriesLatest | null;
};

export type CapitalFlowAdminStatus = {
  pillars: Array<{
    pillar: CapitalFlowPillar;
    labelZh: string;
    labelEn: string;
    seriesCount: number;
    observedCount: number;
    missingCount: number;
  }>;
  series: CapitalFlowSeriesStatus[];
  latestSnapshot: CapitalFlowSnapshotSummary | null;
  snapshots: CapitalFlowSnapshotSummary[];
  syncRuns: CapitalFlowSyncRun[];
  researchRuns: Array<{
    runId: string;
    reportId: string;
    state: string;
    resultVersion: string | null;
    callsReserved: number;
    maxCalls: number;
    error: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  reports: PublicReportSummary[];
  harnessConfig: CapitalFlowHarnessConfigRecord;
  envProviders: {
    fredConfigured: boolean;
    cftcTokenConfigured: boolean;
    fmpConfigured: boolean;
    etfFlowConfigured: boolean;
    coinglassConfigured: boolean;
    optionsFlowConfigured: boolean;
    epfrConfigured: boolean;
  };
};

export type CapitalFlowSeriesDetailResponse = {
  schemaVersion: "capital-flow-series.v1";
  series: CapitalFlowSeriesStatus;
  range: CapitalFlowSeriesRange;
  latest: CapitalFlowSeriesLatest;
  points: Array<{
    obsDate: string;
    value: number | null;
    status: "observed" | "missing";
    delta1w: number | null;
    delta4w: number | null;
    delta13w: number | null;
    pctRank3y: number | null;
    zscore1y: number | null;
  }>;
  components: Array<{
    seriesId: string;
    labelZh: string;
    labelEn: string;
    unit: string;
    basis: FlowBasis;
    latestValue: number | null;
    points: Array<{ obsDate: string; value: number | null }>;
  }>;
};
