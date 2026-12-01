export type ExpectedMoveBand = {
  horizonLabel: string;
  expiryDate: string;
  expectedMovePct: number;
  lowerPrice: number;
  upperPrice: number;
  impliedVolatility: number;
};

export type GammaStructure = {
  netGex: number | null;
  regime: "positive_gamma" | "negative_gamma" | "neutral";
  zeroGammaFlip: number | null;
  putWall: number | null;
  callWall: number | null;
};

export type OptionExpressionProposal = {
  strategyKind:
    | "equity_tranche"
    | "cash_secured_put"
    | "bull_call_spread"
    | "bear_put_spread"
    | "collar"
    | "straddle_avoid"
    | "other";
  summary: string;
  targetExpiry: string | null;
  strikes: number[];
  maxRiskNote: string;
  estimatedExecutionCostBps: number | null;
  rationale: string;
};

export type OptionsAnalysisSnapshot = {
  schemaVersion: "company-options.v1";
  ticker: string;
  asOf: string;
  status: "ready" | "unavailable" | "planned";
  spotPrice: number | null;
  ivRank: number | null;
  ivPercentile: number | null;
  skew25d: number | null;
  expectedMoves: ExpectedMoveBand[];
  gamma: GammaStructure | null;
  expressions: OptionExpressionProposal[];
};
