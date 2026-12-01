export type TechnicalTimeframe = "1h" | "4h" | "1d" | "1w";

export type TechnicalLevel = {
  kind: "support" | "resistance" | "pivot" | "vwap" | "ma";
  label: string;
  price: number;
  strength: "primary" | "secondary";
  timeframe: TechnicalTimeframe;
};

export type SwingSetup = {
  bias: "long" | "short" | "neutral";
  entryZone: [number, number];
  stopLoss: number;
  targets: number[];
  riskRewardRatio: number | null;
  rationale: string;
  invalidation: string;
};

export type TechnicalAnalysisSnapshot = {
  schemaVersion: "company-technicals.v1";
  ticker: string;
  asOf: string;
  status: "ready" | "unavailable" | "planned";
  trendRegime: "uptrend" | "downtrend" | "range" | "transition";
  levels: TechnicalLevel[];
  momentumSignals: string[];
  swingSetup: SwingSetup | null;
};
