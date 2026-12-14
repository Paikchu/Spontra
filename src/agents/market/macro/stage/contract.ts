import type {
  MacroLiquidityRegime,
  MacroPillar,
  MacroRegime,
  MacroSignal,
  MacroSignalCategory,
  MacroStressShockSpec,
  MacroValuationPack,
  MacroValuationScenarioBridgeItem,
  MacroYieldCurveAnalysis,
} from "../contract.ts";

export type MacroChartSeriesData = {
  seriesId: string;
  label: string;
  unit: string;
  colorToken: "blue" | "teal" | "amber" | "coral" | "purple";
  points: Array<{ date: string; value: number }>;
};

export type MacroStageBlock =
  | {
    type: "macro_signals";
    id: string;
    title: string;
    subtitle?: string;
    signals: MacroSignal[];
  }
  | {
    type: "valuation_anchors";
    id: string;
    title: string;
    subtitle?: string;
    valuationPack: MacroValuationPack;
  }
  | {
    type: "yield_curve";
    id: string;
    title: string;
    subtitle?: string;
    tenors: Array<{ tenor: string; label: string; yieldPct: number; decimal: number }>;
    slope10y2yBps: number | null;
    slope10y3mBps: number | null;
    slope30y2yBps?: number | null;
    slope2y3mBps?: number | null;
    yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
    note: string;
  }
  | {
    type: "chart";
    id: string;
    title: string;
    subtitle?: string;
    chartKind: "line" | "bar";
    primarySeriesId: string;
    series: MacroChartSeriesData[];
  }
  | {
    type: "macro_matrix";
    id: string;
    title: string;
    subtitle?: string;
    rows: Array<{
      pillar: MacroPillar;
      pillarLabel: string;
      seriesId: string;
      title: string;
      unit: string;
      latestValue: number | null;
      deltaAbs: number | null;
      zScore3y: number | null;
      stance: "supportive" | "neutral" | "headwind";
    }>;
  }
  | {
    type: "scenario_watch";
    id: string;
    title: string;
    subtitle?: string;
    scenarios: MacroValuationScenarioBridgeItem[];
    stressShocks: MacroStressShockSpec[];
  }
  | {
    type: "transmission_map";
    id: string;
    title: string;
    subtitle?: string;
    links: Array<{
      macroDriver: string;
      transmissionChannel: string;
      valuationParameter: string;
      direction: "tightening" | "easing" | "mixed";
      magnitudeNote: string;
    }>;
  }
  | {
    type: "web_intel_brief";
    id: string;
    title: string;
    subtitle?: string;
    items: Array<{
      title: string;
      source: string;
      url: string;
      publishedAt?: string;
      takeaway: string;
      impact: string;
    }>;
  }
  | {
    type: "claim_brief";
    id: string;
    title: string;
    subtitle?: string;
    claims: Array<{
      claimId: string;
      headline: string;
      statement: string;
      invalidationCondition: string;
      confidence: number;
    }>;
  };

export type MacroStageTab = {
  id: string;
  title: string;
  subtitle: string;
  blocks: MacroStageBlock[];
};

export type MacroStageMetricCard = {
  seriesId: string;
  title: string;
  pillar: MacroPillar;
  unit: string;
  latestValue: number | null;
  deltaAbs: number | null;
  zScore3y: number | null;
  latestDate: string | null;
  stance: "supportive" | "neutral" | "headwind";
};

export type MacroStageResponse = {
  schemaVersion: "macro-stage.v1";
  mode: "compiled_report" | "telemetry_only";
  lang: "zh" | "en";
  asOf: string;
  updatedAt: string;
  regime: {
    id: MacroRegime;
    label: string;
    confidence: number;
    summary: string;
  };
  liquidityRegime?: {
    id: MacroLiquidityRegime;
    label: string;
    summary: string;
  } | null;
  reportMeta: {
    reportId: string;
    version: string;
    publishedAt: string;
    headline: string;
    summary: string;
    approvedBy: string;
    revisionNote: string;
  } | null;
  snapshotId: string | null;
  materialAnchorHash: string | null;
  valuationPack: MacroValuationPack | null;
  yieldCurveAnalysis?: MacroYieldCurveAnalysis | null;
  signals?: MacroSignal[];
  keyMetrics: MacroStageMetricCard[];
  tabs: MacroStageTab[];
  claims: Array<{
    id: string;
    pillar: string;
    stance: string;
    statement: string;
    invalidationCondition: string;
    confidence: number;
    sourceUrls: string[];
  }>;
};

export type MacroStageSpecBlock =
  | {
    type: "macro_signals";
    id: string;
    titleZh: string;
    titleEn: string;
    subtitleZh?: string;
    subtitleEn?: string;
    categories?: MacroSignalCategory[];
    activeOnly?: boolean;
  }
  | {
    type: "valuation_anchors";
    id: string;
    titleZh: string;
    titleEn: string;
    subtitleZh?: string;
    subtitleEn?: string;
  }
  | {
    type: "yield_curve";
    id: string;
    titleZh: string;
    titleEn: string;
    noteZh: string;
    noteEn: string;
  }
  | {
    type: "chart";
    id: string;
    titleZh: string;
    titleEn: string;
    chartKind: "line" | "bar";
    seriesIds: string[];
  }
  | {
    type: "macro_matrix";
    id: string;
    titleZh: string;
    titleEn: string;
    pillars?: MacroPillar[];
  }
  | {
    type: "scenario_watch";
    id: string;
    titleZh: string;
    titleEn: string;
  }
  | {
    type: "transmission_map";
    id: string;
    titleZh: string;
    titleEn: string;
    links: Array<{
      macroDriverZh: string;
      macroDriverEn: string;
      transmissionChannelZh: string;
      transmissionChannelEn: string;
      valuationParameterZh: string;
      valuationParameterEn: string;
      direction: "tightening" | "easing" | "mixed";
      magnitudeNoteZh: string;
      magnitudeNoteEn: string;
    }>;
  }
  | {
    type: "web_intel_brief";
    id: string;
    titleZh: string;
    titleEn: string;
    items: Array<{
      title: string;
      source: string;
      url: string;
      publishedAt?: string;
      takeawayZh: string;
      takeawayEn: string;
      impactZh: string;
      impactEn: string;
    }>;
  }
  | {
    type: "claim_brief";
    id: string;
    titleZh: string;
    titleEn: string;
    claimIds: string[];
  };

export type MacroStageSpec = {
  schemaVersion: "macro-stage-spec.v1";
  snapshotId: string;
  tabs: Array<{
    id: string;
    titleZh: string;
    titleEn: string;
    subtitleZh: string;
    subtitleEn: string;
    blocks: MacroStageSpecBlock[];
  }>;
};
