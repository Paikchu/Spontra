import type { ResearchFreshness } from "../../shared/contract.ts";
import type {
  CapitalFlowChartType,
  CapitalFlowPillar,
  CapitalFlowRegimeStatus,
  CapitalFlowSeriesRange,
  CapitalFlowStylePreset,
  FlowBasis,
} from "../contract.ts";

export type CapitalFlowSeriesTransform = "value" | "delta_1w" | "delta_4w" | "pct_rank_3y" | "zscore_1y";

export type CapitalFlowChartSeriesSpec = {
  seriesId: string;
  label?: string;
  axis?: "left" | "right";
  colorToken?: "primary" | "secondary" | "up" | "loss" | "muted" | "amber" | "violet";
  transform?: CapitalFlowSeriesTransform;
};

export type CapitalFlowChartBandSpec = {
  fromDate: string;
  toDate: string;
  label: string;
};

export type CapitalFlowChartAnnotationSpec = {
  seriesId: string;
  point: "latest" | "min" | "max" | string;
  textTemplate: string;
};

export type CapitalFlowChartSpec = {
  kind: "chart";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  chartType: CapitalFlowChartType;
  range: CapitalFlowSeriesRange;
  span: "full" | "half";
  series: CapitalFlowChartSeriesSpec[];
  bands?: CapitalFlowChartBandSpec[];
  annotations?: CapitalFlowChartAnnotationSpec[];
  footerNote?: string;
};

export type LeverageScorecardBlockSpec = {
  kind: "leverage_scorecard";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  items: Array<{
    seriesId?: string;
    label: string;
    valueTemplate?: string;
    status: "elevated" | "normal" | "compressed" | "missing";
    basis: FlowBasis;
    note: string;
    sourceId?: string;
  }>;
};

export type WebIntelBriefBlockSpec = {
  kind: "web_intel_brief";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  cards: Array<{
    id: string;
    institution: string;
    publishedAt: string;
    topic: string;
    metricLabel: string;
    metricValueText: string;
    takeaway: string;
    sourceId: string;
  }>;
};

export type FlowMatrixBlockSpec = {
  kind: "flow_matrix";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  rows: Array<{
    id: string;
    seriesId: string;
    label?: string;
    group?: string;
  }>;
};

export type PositioningGaugeBlockSpec = {
  kind: "positioning_gauge";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  items: Array<{
    seriesId: string;
    label?: string;
    extremeHighLabel?: string;
    extremeLowLabel?: string;
  }>;
};

export type CorporateTapeBlockSpec = {
  kind: "corporate_tape";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle?: string;
  items: Array<{
    ticker: string;
    companyName?: string;
    eventKind: "insider_buy" | "insider_sell" | "buyback" | "offering" | "cross_border";
    headline: string;
    metricText: string;
    eventDate: string;
    seriesId?: string;
    sourceId?: string;
  }>;
};

export type ClaimBriefBlockSpec = {
  kind: "claim_brief";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  claimIds: string[];
};

export type ScenarioWatchBlockSpec = {
  kind: "scenario_watch";
  id: string;
  pillar?: CapitalFlowPillar;
  title: string;
  scenarios: Array<{
    name: "downside" | "base" | "upside";
    triggerSeriesId?: string;
    triggerCondition: string;
    probabilityText?: string;
    transmission: string;
    assetsAffected: string[];
  }>;
};

export type CapitalFlowStageBlockSpec =
  | CapitalFlowChartSpec
  | LeverageScorecardBlockSpec
  | WebIntelBriefBlockSpec
  | FlowMatrixBlockSpec
  | PositioningGaugeBlockSpec
  | CorporateTapeBlockSpec
  | ClaimBriefBlockSpec
  | ScenarioWatchBlockSpec;

export type CapitalFlowSignalSpec = {
  id: string;
  pillar: CapitalFlowPillar;
  seriesId: string;
  label: string;
  direction: "up" | "down" | "flat" | "stress";
  interpretation: string;
};

/** Agent-authored stage specification: declarative structure & template strings only, zero literal chart points. */
export type CapitalFlowStageSpec = {
  stylePreset?: CapitalFlowStylePreset;
  regime: {
    status: CapitalFlowRegimeStatus;
    label: string;
    headline: string;
    summary: string;
    marketImpliedView: string;
    variantPerception: string;
    whatChanged: string[];
    keyTension: string;
  };
  signals: CapitalFlowSignalSpec[];
  blocks: CapitalFlowStageBlockSpec[];
};

export type CompiledFlowSignal = {
  id: string;
  pillar: CapitalFlowPillar;
  seriesId: string;
  label: string;
  direction: "up" | "down" | "flat" | "stress";
  value: number | null;
  formattedValue: string;
  unit: string;
  delta1w: number | null;
  formattedDelta1w: string | null;
  pctRank3y: number | null;
  obsDate: string | null;
  basis: FlowBasis;
  lagDays: number;
  status: "observed" | "missing";
  interpretation: string;
  sourceUrl: string;
};

export type CompiledFlowAxis = {
  unit: string;
  currency: string | null;
  min: number;
  max: number;
  ticks: Array<{ value: number; label: string }>;
};

export type CompiledFlowChartSeries = {
  seriesId: string;
  label: string;
  unit: string;
  currency: string | null;
  basis: FlowBasis;
  axis: "left" | "right";
  colorToken: "primary" | "secondary" | "up" | "loss" | "muted" | "amber" | "violet";
  transform: CapitalFlowSeriesTransform;
  latestValue: number | null;
  formattedLatest: string | null;
  obsDate: string | null;
  lagDays: number;
  sourceUrl: string;
  values: Array<number | null>;
  normalizedValues: Array<number | null>;
  formattedValues: Array<string | null>;
};

export type CompiledFlowChartBlock = {
  kind: "chart";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  chartType: CapitalFlowChartType;
  range: CapitalFlowSeriesRange;
  span: "full" | "half";
  dates: string[];
  series: CompiledFlowChartSeries[];
  axes: {
    left: CompiledFlowAxis | null;
    right: CompiledFlowAxis | null;
  };
  bands: Array<{ fromIndex: number; toIndex: number; fromDate: string; toDate: string; label: string }>;
  annotations: Array<{ seriesId: string; pointIndex: number; obsDate: string; text: string }>;
  basis: FlowBasis;
  obsDate: string | null;
  lagDays: number;
  sourceUrl: string;
  footerNote: string | null;
};

export type CompiledLeverageScorecardBlock = {
  kind: "leverage_scorecard";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  items: Array<{
    seriesId: string | null;
    label: string;
    formattedValue: string;
    deltaText: string | null;
    pctRank3y: number | null;
    status: "elevated" | "normal" | "compressed" | "missing";
    basis: FlowBasis;
    obsDate: string | null;
    lagDays: number;
    note: string;
    sourceUrl: string | null;
  }>;
};

export type CompiledWebIntelBriefBlock = {
  kind: "web_intel_brief";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  cards: Array<{
    id: string;
    institution: string;
    publishedAt: string;
    topic: string;
    metricLabel: string;
    metricValueText: string;
    takeaway: string;
    basis: "web_intel";
    sourceId: string;
    sourceTitle: string;
    sourceUrl: string;
  }>;
};

export type CompiledFlowMatrixBlock = {
  kind: "flow_matrix";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  rows: Array<{
    id: string;
    seriesId: string;
    label: string;
    group: string | null;
    unit: string;
    value: number | null;
    formattedValue: string;
    delta1w: number | null;
    delta4w: number | null;
    delta13w: number | null;
    pctRank3y: number | null;
    zscore1y: number | null;
    obsDate: string | null;
    basis: FlowBasis;
    lagDays: number;
    status: "observed" | "missing";
    sourceUrl: string;
  }>;
};

export type CompiledPositioningGaugeBlock = {
  kind: "positioning_gauge";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  items: Array<{
    seriesId: string;
    label: string;
    unit: string;
    value: number | null;
    formattedValue: string;
    delta1w: number | null;
    delta4w: number | null;
    pctRank3y: number | null;
    zscore1y: number | null;
    extremeHighLabel: string | null;
    extremeLowLabel: string | null;
    obsDate: string | null;
    basis: FlowBasis;
    lagDays: number;
    status: "observed" | "missing";
    sourceUrl: string;
  }>;
};

export type CompiledCorporateTapeBlock = {
  kind: "corporate_tape";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  subtitle: string | null;
  items: Array<{
    ticker: string;
    companyName: string | null;
    eventKind: "insider_buy" | "insider_sell" | "buyback" | "offering" | "cross_border";
    headline: string;
    metricText: string;
    eventDate: string;
    basis: FlowBasis;
    sourceUrl: string | null;
  }>;
};

export type CompiledClaimBriefBlock = {
  kind: "claim_brief";
  id: string;
  pillar: CapitalFlowPillar;
  title: string;
  claims: Array<{
    id: string;
    kind: "fact" | "inference" | "scenario";
    title: string;
    statement: string;
    impactChannels: string[];
    counterEvidence: string[];
    verification: string;
    sources: Array<{ id: string; title: string; uri: string; locator: string }>;
  }>;
};

export type CompiledScenarioWatchBlock = {
  kind: "scenario_watch";
  id: string;
  pillar: CapitalFlowPillar | null;
  title: string;
  scenarios: Array<{
    name: "downside" | "base" | "upside";
    triggerSeriesId: string | null;
    currentReading: string | null;
    triggerCondition: string;
    probabilityText: string | null;
    transmission: string;
    assetsAffected: string[];
  }>;
};

export type CompiledCapitalFlowBlock =
  | CompiledFlowChartBlock
  | CompiledLeverageScorecardBlock
  | CompiledWebIntelBriefBlock
  | CompiledFlowMatrixBlock
  | CompiledPositioningGaugeBlock
  | CompiledCorporateTapeBlock
  | CompiledClaimBriefBlock
  | CompiledScenarioWatchBlock;

export type CompiledCapitalFlowStage = {
  stylePreset: CapitalFlowStylePreset;
  harnessConfigVersion: number;
  regime: CapitalFlowStageSpec["regime"];
  signals: CompiledFlowSignal[];
  blocks: CompiledCapitalFlowBlock[];
};

export type CompiledCapitalFlowStageResponse = {
  schemaVersion: "capital-flow-stage.v1";
  status: "available" | "telemetry_only" | "unavailable";
  reportId: string | null;
  version: string | null;
  snapshotId: string | null;
  asOf: string;
  publishedAt: string | null;
  freshnessStatus: ResearchFreshness;
  stylePreset: CapitalFlowStylePreset;
  harnessConfigVersion: number;
  language: "zh-CN" | "en";
  regime: CapitalFlowStageSpec["regime"];
  signals: CompiledFlowSignal[];
  blocks: CompiledCapitalFlowBlock[];
  coverage: {
    mode: "full" | "partial" | "telemetry_only";
    observedSeriesCount: number;
    missingSeriesCount: number;
    missingSeries: Array<{
      seriesId: string;
      label: string;
      pillar: CapitalFlowPillar;
      provider: string;
      reason: string;
    }>;
    pillars: Array<{
      pillar: CapitalFlowPillar;
      label: string;
      observedCount: number;
      totalCount: number;
    }>;
  };
  provenance: {
    ledgerVersionHash: string | null;
    sources: Array<{
      id: string;
      title: string;
      uri: string;
      publishedAt: string;
      usage: "public" | "licensed";
    }>;
  };
};

export type StageCompileDiagnostic = {
  code: string;
  path: string;
  message: string;
};

export type StageCompileResult =
  | { ok: true; compiled: CompiledCapitalFlowStage; diagnostics: StageCompileDiagnostic[] }
  | { ok: false; diagnostics: StageCompileDiagnostic[] };
