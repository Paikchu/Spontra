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
